import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/main/messages/deliver', () => ({ deliverAgentMessage: vi.fn(), readAgentLedgerFor: vi.fn() }));
vi.mock('../../../src/main/messages/wake', () => ({ requestMailboxWake: vi.fn() }));
vi.mock('../../../src/main/metaAgent/messageStore', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/metaAgent/messageStore')>(),
  readAgentMessageBody: vi.fn()
}));

import { createExpertFriend, editExpertFriend, getExpertFriend, listExpertFriends, requireExpertScheduler,
  setExpertFriendState, takeOverExpertWorker } from '../../../src/main/expertFriends';
import { authorizeExpertTool } from '../../../src/main/expertFriendPolicy';
import { servicesHost } from '../../../src/main/capabilities/hosts/services';
import { sessionsHost } from '../../../src/main/capabilities/hosts/sessions';
import { expertsHost } from '../../../src/main/capabilities/hosts/experts';
import { EXPERT_FRIENDS_RUN_DOMAIN, EXPERT_TOOL_DEFS } from '../../../src/main/capabilities/catalog/experts';
import { ACTOR_SESSION_ID_ARG } from '../../../src/main/capabilities/hosts/actors';
import { runAsAgentSession, runAsAgentWorkspace, runAsSchedulerTool } from '../../../src/main/agent/agentScope';
import { deliverAgentMessage, readAgentLedgerFor } from '../../../src/main/messages/deliver';
import { requestMailboxWake } from '../../../src/main/messages/wake';
import { readAgentMessageBody } from '../../../src/main/metaAgent/messageStore';
import { observeSessions } from '../../../src/main/sessions/observe';
import type { AppContext } from '../../../src/main/context';
import type { SessionMeta } from '../../../src/shared/types';

const root = { rootId: 'ws-root', path: '/example/workspace', cwd: '/example/workspace' };

function fixture() {
  const rows: SessionMeta[] = [];
  const ctx = {
    resolveBubbleWorkspaceId: () => 'alpha',
    store: { loadSchedulerHarnesses: () => ({}), loadAgentModels: () => ({}) },
    runtimes: { get: () => ({ enabled: true }) },
    sessions: {
      peek: (id: string) => rows.find(row => row.id === id),
      get: (id: string) => rows.find(row => row.id === id),
      listExpertFriends: (workspaceId: string) => rows.filter(row => row.workspaceId === workspaceId && row.expertFriend),
      list: () => rows.filter(row => !row.expertFriend),
      listByWorkspace: (workspaceId: string) => rows.filter(row => row.workspaceId === workspaceId && !row.expertFriend),
      isChatRuntime: () => true,
      takeOverExpertWorker: vi.fn(),
      deleteExpertPermanently: vi.fn(async (id: string, _workspaceId: string, validate: () => void) => {
        validate();
        rows.splice(rows.findIndex(row => row.id === id), 1);
      }),
      createTerminal: async (options: Partial<SessionMeta>) => {
        const row = { ...options, id: String(rows.length + 1), name: options.name!, type: 'terminal', createdAt: Date.now(), sourceRoot: root } as SessionMeta;
        rows.push(row);
        return row;
      },
      updateExpertFriend: async (id: string, expected: SessionMeta['expertFriend'], next: SessionMeta['expertFriend'], name?: string) => {
        const current = rows.find(row => row.id === id)!;
        if (current.expertFriend !== expected) throw new Error('stale profile');
        current.expertFriend = next;
        if (name !== undefined) current.name = name;
        return current;
      }
    },
    tasks: {
      list: vi.fn(() => []), refreshExpertTasks: vi.fn(),
      get: vi.fn((id: string) => ({ id, workspaceId: 'alpha', expertSessionId: id === 'mine' ? '1' : '2' })),
      create: vi.fn(), delete: vi.fn(), runNowWithReceipt: vi.fn(async () => ({ run: { id: 'timer-run', sessionId: 'worker-for-this-run' } }))
    }
  } as unknown as AppContext;
  return { ctx, rows };
}

describe('Expert Friends host boundaries', () => {
  it('offers optional instructions on creation and uses the existing mailbox instead of assignment tools', () => {
    const parameters = EXPERT_FRIENDS_RUN_DOMAIN.actions.find(action => action.action === 'create')?.def.parameters;
    expect(parameters?.required).toEqual(['name']);
    expect(parameters?.properties.instructions).toMatchObject({ type: 'string' });
    expect(EXPERT_TOOL_DEFS.map(tool => tool.name)).not.toContain('experts.assign');
    expect(EXPERT_TOOL_DEFS.map(tool => tool.name)).not.toContain('experts.status');
  });
  it('serializes creation, caps each workspace at seven and assigns different persisted avatars', async () => {
    const { ctx } = fixture();
    const requests = Array.from({ length: 8 }, (_, index) => createExpertFriend(ctx, 'alpha', {
      name: 'Friend ' + index
    }));
    const results = await Promise.allSettled(requests);
    const created = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    expect(created).toHaveLength(7);
    expect(new Set(created.map(expert => expert.avatarId)).size).toBe(7);
    expect(results[7]).toMatchObject({ status: 'rejected' });
    await expect(createExpertFriend(ctx, 'beta', { name: 'Other workspace' })).resolves.toMatchObject({ workspaceId: 'beta' });
    await setExpertFriendState(ctx, getExpertFriend(ctx, 'alpha', created[0].id), 'archived');
    await expect(createExpertFriend(ctx, 'alpha', { name: 'Replacement' })).resolves.toMatchObject({ name: 'Replacement', state: 'active' });
  });

  it('validates explicitly selected avatars and edits the existing profile', async () => {
    const { ctx } = fixture();
    await expect(createExpertFriend(ctx, 'alpha', {
      name: 'Invalid', avatarId: 'not-an-avatar' as 'pixel'
    })).rejects.toThrow('built-in expert avatar');
    const initial = await createExpertFriend(ctx, 'alpha', {
      name: '架构专家', avatarId: 'joinery'
    });
    expect(initial.avatarId).toBe('joinery');
    const edited = await editExpertFriend(ctx, getExpertFriend(ctx, 'alpha', initial.id), { name: '工程专家', avatarId: 'rivet' });
    expect(edited).toMatchObject({
      id: initial.id, name: '工程专家', avatarId: 'rivet'
    });
  });

  it('preserves scheduler-provided instructions through rename, editing and clearing', async () => {
    const { ctx } = fixture();
    const params = { name: '巡检', instructions: '先检查记录。\n有异常时安排 Worker。' };
    const created = await runAsAgentWorkspace('alpha', () => runAsSchedulerTool(() => expertsHost['experts.create'](ctx, params)));
    expect(created.instructions).toBe(params.instructions);
    await expect(createExpertFriend(ctx, 'alpha', params)).resolves.toMatchObject({ id: created.id });
    await expect(createExpertFriend(ctx, 'alpha', { ...params, instructions: '其他设定' })).rejects.toThrow('name already exists');
    const target = getExpertFriend(ctx, 'alpha', created.id);
    await expect(editExpertFriend(ctx, target, { name: '定时巡检' })).resolves.toMatchObject({ instructions: params.instructions });
    await expect(editExpertFriend(ctx, target, { name: '定时巡检', instructions: ' 检查新版记录。 ' }))
      .resolves.toMatchObject({ id: created.id, instructions: '检查新版记录。' });
    const cleared = await editExpertFriend(ctx, target, { name: '定时巡检', instructions: '  ' });
    expect(cleared.instructions).toBeUndefined();
    expect(cleared.id).toBe(created.id);
  });

  it('only deletes the workspace scheduler’s expert and protects its existing Workers and timers', async () => {
    const { ctx, rows } = fixture();
    const target = await createExpertFriend(ctx, 'alpha', { name: '临时验收' });
    const params = { expertId: target.id };
    await expect(runAsAgentSession(target.id, async () => expertsHost['experts.delete'](ctx, params)))
      .rejects.toThrow('Only the workspace scheduler');
    await expect(runAsAgentWorkspace('beta', () => runAsSchedulerTool(async () => expertsHost['experts.delete'](ctx, params))))
      .rejects.toThrow('not found in this workspace');
    expect(ctx.sessions.deleteExpertPermanently).not.toHaveBeenCalled();
    const remove = () => runAsAgentWorkspace('alpha', () => runAsSchedulerTool(async () => expertsHost['experts.delete'](ctx, params)));
    rows.push({ id: 'settled-worker', name: 'Worker', type: 'terminal', createdAt: 0, workspaceId: 'alpha',
      parentSessionId: target.id, archived: true });
    await expect(remove()).rejects.toThrow('Take over');
    rows[1].parentSessionId = undefined;
    vi.mocked(ctx.tasks.list).mockReturnValueOnce([{
      id: 'old-timer', workspaceId: 'alpha', expertSessionId: target.id, enabled: false
    } as ReturnType<AppContext['tasks']['list']>[number]]);
    await expect(remove()).rejects.toThrow('Take over');
    await expect(remove()).resolves.toEqual({ expertId: target.id, deleted: true });
    expect(rows.map(row => row.id)).toEqual(['settled-worker']);
  });

  it('sends ordinary mail for independent requests and replies even if a legacy record is present', async () => {
    const { ctx } = fixture();
    const expert = await createExpertFriend(ctx, 'alpha', { name: '验收' });
    const session = getExpertFriend(ctx, 'alpha', expert.id);
    Object.assign(session.expertFriend, { specialty: '旧专长', assignment: { goal: '旧事项', phase: 'working' } });
    expect(listExpertFriends(ctx, 'alpha')).toEqual([{ ...expert, instructions: '旧专长' }]);
    vi.mocked(deliverAgentMessage).mockClear();
    vi.mocked(deliverAgentMessage).mockResolvedValue({ receipt: 'stored', messageId: 'mail-one',
      target: expert.id, mailboxWorkspaceId: 'alpha', read: false });
    await runAsAgentWorkspace('alpha', () => runAsSchedulerTool(async () => {
      await sessionsHost['sessions.message'](ctx, { to: expert.id, text: '检查工具栏' });
      await sessionsHost['sessions.message'](ctx, { to: expert.id, text: '也核对快捷键' });
    }));
    expect(vi.mocked(deliverAgentMessage).mock.calls.map(([, mail]) => [mail.from, mail.to, mail.text])).toEqual([
      ['orchestrator:alpha', expert.id, '检查工具栏'], ['orchestrator:alpha', expert.id, '也核对快捷键']
    ]);
    await sessionsHost['sessions.message'](ctx, { to: 'scheduler', text: '验证通过', kind: 'answer',
      replyTo: 'mail-one', [ACTOR_SESSION_ID_ARG]: expert.id });
    expect(vi.mocked(deliverAgentMessage).mock.lastCall?.[1]).toMatchObject({
      from: expert.id, to: 'scheduler', replyToHandle: 'mail-one', text: '验证通过'
    });
  });

  it('gives experts scoped dispatch and timers without scheduler identity or cross-owner operations', async () => {
    const { ctx } = fixture();
    const expert = await createExpertFriend(ctx, 'alpha', { name: '前端' });
    await runAsAgentWorkspace('alpha', () => runAsSchedulerTool(async () => expect(requireExpertScheduler()).toBe('alpha')));
    await runAsAgentSession(expert.id, async () => {
      expect(() => requireExpertScheduler()).toThrow('Only the workspace scheduler');
      expect(() => authorizeExpertTool(ctx, 'experts.create', {})).toThrow('outside');
      expect(() => authorizeExpertTool(ctx, 'sessions.integrate', {})).toThrow('outside');
      expect(() => authorizeExpertTool(ctx, 'sessions.create', { asSubagent: true, rootId: 'other-root' })).toThrow('authorized source');
      const args = { asSubagent: true, task: '检查工具栏' };
      authorizeExpertTool(ctx, 'sessions.create', args);
      expect(args).toMatchObject({ workspaceId: 'alpha', rootId: 'ws-root', select: false });
      await expect(servicesHost['automations.delete'](ctx, { automationId: 'theirs' })).rejects.toThrow('ownership');
      await servicesHost['automations.create'](ctx, { name: '复查', prompt: '检查', runtime: 'pi', delayMinutes: 30 });
      expect(ctx.tasks.create).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'alpha', rootId: 'ws-root' }), expert.id);
      await expect(servicesHost['automations.runNow'](ctx, { automationId: 'mine' })).resolves.toEqual({
        triggered: true, automationId: 'mine', runId: 'timer-run', workerSessionId: 'worker-for-this-run'
      });
      await servicesHost['automations.delete'](ctx, { automationId: 'mine' });
      expect(ctx.tasks.delete).toHaveBeenCalledOnce();
    });
  });

  it('finds an expert by name only from its workspace scheduler directory', async () => {
    const { ctx } = fixture();
    const expert = await createExpertFriend(ctx, 'alpha', { name: '名字过滤验收' });
    ctx.resolveBubbleWorkspaceId = () => 'beta';
    const args = { mode: 'directory', nameContains: '名字过滤' } as const;
    expect(observeSessions(ctx, args)).toMatchObject({ count: 0 });
    await runAsAgentWorkspace('alpha', () => runAsSchedulerTool(async () => {
      expect(observeSessions(ctx, args)).toMatchObject({
        count: 1, sessions: [{ sessionId: expert.id, expertFriend: { state: 'active' } }]
      });
    }));
    await runAsAgentWorkspace('beta', () => runAsSchedulerTool(async () => {
      expect(observeSessions(ctx, { ...args, workspaceId: 'alpha' })).toMatchObject({ count: 0 });
      expect(() => observeSessions(ctx, { sessionId: expert.id })).toThrow('outside');
    }));
  });

  it('forwards the full unread Worker report and routes mail racing a transfer to the scheduler', async () => {
    const { ctx, rows } = fixture();
    const expert = await createExpertFriend(ctx, 'alpha', { name: '交接验收' });
    const worker: SessionMeta = { id: 'worker', name: 'Worker', type: 'terminal', createdAt: 0, workspaceId: 'alpha', parentSessionId: expert.id };
    rows.push(worker);
    const fullText = '完整运行证据'.repeat(120);
    const report = { id: 'report', from: worker.id, to: expert.id, subject: '验收报告', text: fullText.slice(0, 240),
      kind: 'handoff', receipt: 'stored', bodyChars: fullText.length, read: false, ts: 1 } as const;
    vi.mocked(readAgentLedgerFor).mockReturnValue({ schemaVersion: 1, seq: 2,
      messages: [report, { ...report, id: 'already-read', read: true }] });
    vi.mocked(readAgentMessageBody).mockReturnValue(fullText);
    vi.mocked(deliverAgentMessage).mockClear();
    const receipt = { receipt: 'stored', messageId: 'forwarded',
      target: 'orchestrator:alpha', mailboxWorkspaceId: 'alpha', read: false } as const;
    let startForward!: () => void;
    let finishForward!: () => void;
    const forwardStarted = new Promise<void>(resolve => { startForward = resolve; });
    const forwardMayFinish = new Promise<void>(resolve => { finishForward = resolve; });
    vi.mocked(deliverAgentMessage).mockResolvedValue(receipt).mockImplementationOnce(async () => {
      startForward();
      await forwardMayFinish;
      return receipt;
    });
    vi.mocked(ctx.sessions.takeOverExpertWorker).mockImplementationOnce(async () => {
      worker.parentSessionId = undefined;
      worker.expertTakenOverFrom = expert.id;
      return worker;
    });
    const transition = takeOverExpertWorker(ctx, getExpertFriend(ctx, 'alpha', expert.id), worker.id);
    await forwardStarted;
    const lateReply = sessionsHost['sessions.message'](ctx, {
      to: expert.id, text: '接管期间的更新', [ACTOR_SESSION_ID_ARG]: worker.id
    });
    expect(deliverAgentMessage).toHaveBeenCalledTimes(1);
    finishForward();
    const [result, routedReply] = await Promise.all([transition, lateReply]);
    expect(result).toMatchObject({ workerId: worker.id, owner: 'scheduler', unreadCount: 1 });
    expect(deliverAgentMessage).toHaveBeenNthCalledWith(1, ctx, expect.objectContaining({
      to: 'orchestrator:alpha', subject: report.subject, text: fullText, idempotencyKey: 'expert-transfer:report'
    }));
    expect(deliverAgentMessage).toHaveBeenNthCalledWith(2, ctx, expect.objectContaining({
      from: worker.id, to: 'scheduler', text: '接管期间的更新'
    }));
    expect(routedReply.target).toBe('orchestrator:alpha');
    expect(ctx.sessions.takeOverExpertWorker).toHaveBeenCalledWith(expert.id, worker.id, 'alpha');
    expect(vi.mocked(deliverAgentMessage).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(ctx.sessions.takeOverExpertWorker).mock.invocationCallOrder[0]);
  });

  it('resumes a paused expert through the existing mailbox wake without creating extra mail', async () => {
    const { ctx } = fixture();
    const expert = await createExpertFriend(ctx, 'alpha', { name: '巡检' });
    const session = getExpertFriend(ctx, 'alpha', expert.id);
    Object.assign(session.expertFriend, { assignment: { id: 'old', goal: '旧巡检', phase: 'working' } });
    await setExpertFriendState(ctx, session, 'paused');
    vi.mocked(requestMailboxWake).mockClear();
    vi.mocked(deliverAgentMessage).mockClear();
    await expect(setExpertFriendState(ctx, session, 'active')).resolves.toMatchObject({ state: 'active' });
    expect(deliverAgentMessage).not.toHaveBeenCalled();
    expect(requestMailboxWake).toHaveBeenCalledWith(ctx, expert.id, 'alpha');
  });
});
