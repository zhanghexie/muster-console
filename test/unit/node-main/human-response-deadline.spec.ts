import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/main/agentSession/host/base', () => ({ applySignal: vi.fn(), persistEntry: vi.fn(), syncEntry: vi.fn() }));
vi.mock('../../../src/main/agentSession/tools/policy', () => ({ decideToolCallPermission: () => ({ decision: 'prompt' }) }));

import { handleApprovalRequest, handleUserQuestionRequest, requestSubagentApproval, respondApproval, respondUserQuestion } from '../../../src/main/agentSession/host/approvals';
import { requestUserQuestion, respondUserQuestion as respondScheduler } from '../../../src/main/agent/orchestrator/askQuestions';
import { executeWorkerHostAsk } from '../../../src/main/agentSession/tools/workerHostAsk';
import { PtyHostQuestions } from '../../../src/main/agentSession/ptyHostQuestions';
import { HUMAN_RESPONSE_MAX_MS, HUMAN_RESPONSE_TIMEOUT_MESSAGE } from '../../../src/shared/humanInteraction';
import { sanitizeRestoredMessages } from '../../../src/shared/guiWorker';
import type { GuiChatMessage } from '../../../src/shared/guiWorker';
import type { ChatMessage } from '../../../src/shared/types';
import type { HostCore, SessionEntry } from '../../../src/main/agentSession/host/internal';
import type { OrchestratorHost } from '../../../src/main/agent/orchestrator/internal';
import type { AppContext } from '../../../src/main/context';

const question = { id: 'project', question: '选哪个项目？', options: [{ label: '项目 A' }] };
const reply = [{ id: question.id, selected: ['项目 A'] }];

function worker() {
  const assistant: GuiChatMessage = { id: 'assistant', role: 'assistant', parts: [{ kind: 'text', text: '开始' }], ts: 1 };
  const entry = { sessionId: 'worker', runtimeId: 'pi', assistant, messages: [assistant], busy: true } as SessionEntry;
  const host = { entries: new Map([['worker', entry]]), subagentApprovals: new Map(),
    ctx: { sessions: { get: () => ({ configurePermissions: true }) } } } as unknown as HostCore;
  return { assistant, entry, host };
}

function scheduler(background: boolean) {
  const assistant: ChatMessage = { id: 'assistant', role: 'assistant', content: '', createdAt: 1,
    schedulerBackground: background || undefined };
  const bucket = { busy: true, display: [assistant], streamingAssistant: assistant };
  const setBubble = vi.fn();
  const host = { ctx: { ui: { setBubble } }, pendingAsks: new Map(), buckets: new Map([['ws', bucket]]),
    ensureBucket: () => bucket, emit: vi.fn(), persistBucket: vi.fn() } as unknown as OrchestratorHost;
  return { assistant, host, setBubble };
}

afterEach(() => vi.useRealTimers());

describe('human response deadlines', () => {
  it('caps Worker ask, preserves the actual first answer and rejects a late second answer', async () => {
    vi.useFakeTimers();
    const { host, entry, assistant } = worker();
    const start = Date.now();
    const first = handleUserQuestionRequest(host, entry, { questions: [question] });
    expect(respondUserQuestion(host, 'worker', assistant.userQuestion!.questionId, 'answer', reply)).toBe(true);
    expect(await first).toEqual({ kind: 'answered', answers: reply });
    const second = handleUserQuestionRequest(host, entry, { questions: [question], timeoutMs: HUMAN_RESPONSE_MAX_MS * 2 });
    const active = assistant.userQuestion!;
    expect(active.deadlineAt).toBe(start + HUMAN_RESPONSE_MAX_MS);
    expect(assistant.interactionHistory?.[0]).toMatchObject({ kind: 'question', card: { status: 'answered', answers: reply, anchorPartIndex: 1 } });
    vi.setSystemTime(active.deadlineAt!);
    expect(respondUserQuestion(host, 'worker', active.questionId, 'answer', reply)).toBe(false);
    expect(await second).toEqual({ kind: 'timedOut' });
    expect(sanitizeRestoredMessages([assistant])[0].userQuestion).toMatchObject({ status: 'timedOut', questions: [question], anchorPartIndex: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports timeout to each host.ask variant while preserving voluntary cancellation', async () => {
    vi.useFakeTimers();
    const { host, entry, assistant } = worker();
    for (const raw of [{ kind: 'choice', questions: [question] }, { kind: 'confirm', title: '确认？' }, { kind: 'text', title: '填写名称' }]) {
      const call = executeWorkerHostAsk(raw, (request, signal) => handleUserQuestionRequest(host, entry, { ...request, timeoutMs: 100 }, signal));
      const result = expect(call).rejects.toThrow(HUMAN_RESPONSE_TIMEOUT_MESSAGE);
      await vi.advanceTimersByTimeAsync(100);
      await result;
      expect(assistant.userQuestion?.status).toBe('timedOut');
    }
    const controller = new AbortController();
    const cancelled = handleUserQuestionRequest(host, entry, { questions: [question] }, controller.signal);
    controller.abort();
    expect(await cancelled).toEqual({ kind: 'aborted' });
    expect(assistant.userQuestion?.status).toBe('aborted');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('settles foreground and background approvals independently and keeps the approval decisions', async () => {
    vi.useFakeTimers();
    const { host, entry, assistant } = worker();
    const request = { toolCallId: 'test', toolName: 'Read', input: { path: 'notes.txt' }, timeoutMs: 100 };
    const foreground = handleApprovalRequest(host, entry, request);
    const background = requestSubagentApproval(host, 'worker', { ...request, timeoutMs: 200 });
    expect(respondApproval(host, 'worker', assistant.approval!.approvalId, true, '同意执行')).toBe(true);
    expect(await foreground).toMatchObject({ approved: true, reason: '同意执行' });
    await vi.advanceTimersByTimeAsync(200);
    expect(await background).toEqual({ approved: false, timedOut: true, reason: HUMAN_RESPONSE_TIMEOUT_MESSAGE });
    expect(sanitizeRestoredMessages(entry.messages).map(message => message.approval?.status)).toEqual(['approved', 'timedOut']);
    expect(host.subagentApprovals.size).toBe(0);
  });

  it.each([
    { background: true, expected: 'idle' },
    { background: false, expected: 'thinking' }
  ])('clears the question bubble immediately on answer (background=$background)', async ({ background, expected }) => {
    const { assistant, host, setBubble } = scheduler(background);
    const promise = requestUserQuestion(host, { questions: [question] }, 'ws');
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), 'confirm', 'ws');
    expect(respondScheduler(host, 'ws', assistant.userQuestion!.questionId, 'answer', reply)).toBe(true);
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), expected, 'ws');
    expect(await promise).toEqual({ kind: 'answered', answers: reply });
  });

  it('keeps a newer background question pending until it is cancelled', async () => {
    const { assistant, host, setBubble } = scheduler(true);
    const first = requestUserQuestion(host, { questions: [question] }, 'ws');
    const oldId = assistant.userQuestion!.questionId;
    const next = requestUserQuestion(host, { questions: [question] }, 'ws');
    expect(await first).toEqual({ kind: 'aborted' });
    expect(respondScheduler(host, 'ws', oldId, 'answer', reply)).toBe(false);
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), 'confirm', 'ws');
    expect(respondScheduler(host, 'ws', assistant.userQuestion!.questionId, 'abort')).toBe(true);
    expect(await next).toEqual({ kind: 'aborted' });
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), 'idle', 'ws');
  });

  it('expires a scheduler request and protects local approval from a remote answer', async () => {
    vi.useFakeTimers();
    const { assistant, host, setBubble } = scheduler(true);
    const promise = requestUserQuestion(host, { questions: [question], timeoutMs: 100, approval: true, localOnly: true }, 'ws');
    const id = assistant.userQuestion!.questionId;
    expect(respondScheduler(host, 'ws', id, 'answer', reply)).toBe(false);
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), 'confirm', 'ws');
    await vi.advanceTimersByTimeAsync(100);
    expect(await promise).toEqual({ kind: 'timedOut' });
    expect(setBubble).toHaveBeenLastCalledWith(expect.any(String), 'idle', 'ws');
    expect(assistant.userQuestion).toMatchObject({ status: 'timedOut', questions: [question] });
    expect(respondScheduler(host, 'ws', id, 'answer', reply, true)).toBe(false);
    expect(host.pendingAsks.size).toBe(0);
  });

  it('publishes and restores the PTY timeout while keeping answers bound to the issuing session', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const events: { seq: number; type: string; payload: unknown }[] = [];
    const context = { getWindow: () => ({ webContents: { send } }), sessionLogs: { openSync: () => ({
      appendSync: (event: Omit<typeof events[number], 'seq'>) => events.push({ ...event, seq: events.length + 1 }),
      readRangeSync: ({ fromSeq }: { fromSeq: number }) => events.filter(event => event.seq >= fromSeq)
    }) } } as unknown as AppContext;
    const pty = new PtyHostQuestions(context);
    const pending = pty.request('worker', { questions: [question], timeoutMs: 100 }, new AbortController().signal, () => true);
    const id = pty.list('worker')[0].userQuestion.questionId;
    expect(pty.respond('other-worker', id, 'answer', reply)).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual({ kind: 'timedOut' });
    expect(new PtyHostQuestions(context).list('worker')[0].userQuestion).toMatchObject({ status: 'timedOut', questions: [question] });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
