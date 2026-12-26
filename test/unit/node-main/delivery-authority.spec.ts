import { describe, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../../../src/shared/types';
import type { GuiChatMessage } from '../../../src/shared/guiWorker';
import type { HostCore, SessionEntry } from '../../../src/main/agentSession/host/internal';
import { captureDeliveryAuthority, guiDeliveryAuthority, invalidateDeliveryAuthority, workerRequestAuthority } from '../../../src/main/tasks/deliveryAuthority';
import { desktopTurnGrants } from '../../../src/main/desktop/turnGrant';
import { handleApprovalRequest, handleUserQuestionRequest, requestSubagentApproval, respondApproval,
  respondUserQuestion, resolveAutomaticApprovals, approvalPolicy } from '../../../src/main/agentSession/host/approvals';
import { executeWorkerHostAsk } from '../../../src/main/agentSession/tools/workerHostAsk';
import { createGuiHostToolGateway } from '../../../src/main/agentSession/tools/gateway';
import { attachPlanCard } from '../../../src/main/agentSession/host/plan';

vi.mock('../../../src/main/agentSession/host/base', () => ({ applySignal: vi.fn(), persistEntry: vi.fn(), syncEntry: vi.fn() }));

function fixture(id = 'worker') {
  const delivery = { assignmentId: 'worker:' + id, origin: { inputId: 'mail1', wakeId: 'wake1', requestId: 'dispatch' },
    round: 1, revision: 2, deliveryRef: 'd2', requirementsRef: 'q1', review: 'working' as const };
  const row: SessionMeta = { id, type: 'terminal', name: id, createdAt: 1, workspaceId: 'ws',
    configurePermissions: true, meta: { workerCompletionNotice: 'enabled' }, workerDelivery: delivery };
  const assistant: GuiChatMessage = { id: 'assistant', role: 'assistant', parts: [], ts: 1 };
  const entry = { sessionId: id, runtimeId: 'pi', assistant, messages: [assistant], busy: true, mode: 'default',
    activeExecutionTurnId: 't1', planAllowedPrompts: [] } as unknown as SessionEntry;
  const entries = new Map([[id, entry]]);
  const host = { entries, subagentApprovals: new Map(), ctx: { agentSessions: { entries },
    sessions: { get: () => row, peek: () => row } } } as unknown as HostCore;
  const auth = guiDeliveryAuthority(host.ctx, id, 'wake1', false)!;
  entry.deliveryAuthority = auth;
  const reserve = () => {
    row.workerDelivery = { ...delivery, operation: { kind: 'amend', stage: 'reserved', id: 'x', expected: 'd2', fingerprint: 'hash' } };
    invalidateDeliveryAuthority(host.ctx, row);
  };
  const release = () => {
    row.workerDelivery = { ...delivery, origin: { ...delivery.origin, inputId: 'mail2', wakeId: undefined }, requirementsRef: 'q2' };
  };
  return { entry, row, host, assistant, reserve, release, auth };
}

const request = { toolName: 'write', toolCallId: 'call', input: {}, requireHumanApproval: true };
const native = { ...request, nativeChoices: [{ id: 'yes', name: 'Allow', kind: 'allow_once' }] };
const plan = { toolName: 'exit_plan_mode', toolCallId: 'plan', input: {
  plan: 'Plan:\n1. Reproduce the issue with a focused regression.\n2. Fix it at the boundary.\n3. Check the regression.',
  allowedPrompts: ['npm test'] } };

describe('Worker approval authority', () => {
  it('keeps evidence revisions and unrelated chats independent, including an already approved desktop grant', async () => {
    const { host, entry, assistant, row, auth, reserve } = fixture();
    const other = fixture('other');
    const approved = await desktopTurnGrants.authorize(row.id, () => true, async () => true, () => {});
    const pending = handleApprovalRequest(host, entry, request);
    row.workerDelivery = { ...row.workerDelivery!, revision: 3, deliveryRef: 'd3', review: 'pending' };
    expect(auth.isCurrent()).toBe(true);
    expect(approved()).toBe(true);
    expect(respondApproval(host, row.id, assistant.approval!.approvalId, true)).toBe(true);
    expect((await pending).approved).toBe(true);
    expect(guiDeliveryAuthority(host.ctx, row.id, 'direct-chat', false)).toBeUndefined();
    reserve();
    expect(approved()).toBe(false);
    expect(other.auth.isCurrent()).toBe(true);
    expect(captureDeliveryAuthority(host.ctx, row)!.isCurrent()).toBe(false);
    row.workerDelivery = undefined;
    expect(captureDeliveryAuthority(host.ctx, row)).toBeUndefined();
  });

  it('settles foreground, queued native and background cards and blocks a fresh request from the same old turn', async () => {
    const { host, entry, row, assistant, reserve, release } = fixture();
    const calls = [handleApprovalRequest(host, entry, native, undefined, () => true),
      handleApprovalRequest(host, entry, native, undefined, () => true), requestSubagentApproval(host, row.id, request)];
    await Promise.resolve();
    const id = assistant.approval!.approvalId;
    reserve();
    expect(respondApproval(host, row.id, id, true, undefined, 'yes')).toBe(false);
    expect(host.subagentApprovals.size).toBe(0);
    expect(entry.messages.map(m => m.approval?.status)).toEqual(['aborted', 'aborted']);
    row.configurePermissions = false;
    resolveAutomaticApprovals(host, entry);
    release();
    expect(workerRequestAuthority(host.ctx, row)?.isCurrent()).toBe(false);
    expect(approvalPolicy(entry)).toEqual({ mode: 'ask', planExecuting: false, allowedPrompts: [] });
    expect((await Promise.all(calls)).map(answer => answer.approved)).toEqual([false, false, false]);
    expect((await handleApprovalRequest(host, entry, request)).approved).toBe(false);
    entry.deliveryAuthority = guiDeliveryAuthority(host.ctx, row.id, 'mail2', false);
    expect(entry.deliveryAuthority?.isCurrent()).toBe(true);
    expect((await handleApprovalRequest(host, entry, request)).approved).toBe(true);
  });

  it('rejects even an approval that was answered immediately before the requirements changed', async () => {
    const { host, entry, row, assistant, reserve } = fixture();
    const pending = handleApprovalRequest(host, entry, request);
    expect(respondApproval(host, row.id, assistant.approval!.approvalId, true)).toBe(true);
    reserve();
    expect((await pending).approved).toBe(false);
  });

  it('retires pending plan approval, previously granted shell prompts and confirmation questions only', async () => {
    const { host, entry, row, assistant, reserve } = fixture();
    entry.modeController = { planSteps: [] } as unknown as SessionEntry['modeController'];
    attachPlanCard(host, entry, assistant, { steps: [], status: 'pending' });
    expect(assistant.planDeliveryInputId).toBe('mail1');
    row.configurePermissions = false;
    entry.planAllowedPrompts = ['git status'];
    expect((await handleApprovalRequest(host, entry, plan)).approved).toBe(true);
    expect(entry.planAllowedPrompts).toEqual(['git status', 'npm test']);
    row.configurePermissions = true;
    const pending = handleApprovalRequest(host, entry, plan);
    const id = assistant.userQuestion!.questionId;
    reserve();
    expect(respondUserQuestion(host, row.id, id, 'answer')).toBe(false);
    expect((await pending).approved).toBe(false);
    expect(entry.planAllowedPrompts).toEqual(['git status']);
    expect(entry.planApprovedFeedback).toBeNull();
    const ask = (args: unknown) => executeWorkerHostAsk(args, (req, signal) => handleUserQuestionRequest(host, entry, req, signal));
    expect(await ask({ kind: 'confirm', title: 'OK?' })).toEqual({ confirmed: false, cancelled: true });
    const clarification = ask({ kind: 'text', title: 'Which one?' });
    expect(respondUserQuestion(host, row.id, assistant.userQuestion!.questionId, 'answer',
      [{ id: 'host-text', selected: [], custom: 'A' }])).toBe(true);
    expect(await clarification).toMatchObject({ value: 'A' });
  });

  it('invalidates a prepared write without changing the connection or affecting direct chat execution', async () => {
    const { row, entry, reserve, release } = fixture();
    const execute = vi.fn(async () => 'ok');
    const gateway = createGuiHostToolGateway({ sessionId: row.id, cwd: process.cwd(),
      hostTools: [{ id: 'write', label: 'write', description: '', parameters: { type: 'object' }, permissionClass: 'edit', execute }],
      getTurnId: () => entry.activeExecutionTurnId, getPolicyState: () => ({ mode: 'auto', planExecuting: false }),
      requestApproval: async () => ({ approved: true }) }, { getDeliveryAuthority: () => entry.deliveryAuthority });
    const old = await gateway.prepare('write', {}, { id: 'before' });
    if (!old.ok) throw new Error(old.text);
    reserve(); release();
    expect(await old.execute()).toMatchObject({ ok: false, text: expect.stringContaining('stale_delivery') });
    expect(execute).not.toHaveBeenCalled();
    entry.activeExecutionTurnId = 'direct';
    entry.deliveryAuthority = undefined;
    expect((await gateway.invoke('write', {}, { id: 'direct' })).ok).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
  });
});
