import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsAgentSession, runAsAgentWorkspace, runAsSchedulerTool } from '../../../src/main/agent/agentScope';
import type { AppContext } from '../../../src/main/context';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/main/messages/read', () => ({ readMailbox: mocks.read }));
import { mailboxHost } from '../../../src/main/capabilities/hosts/mailbox';

const letter = { id: 'one', from: 'child', fromName: 'Worker', read: true, text: '信件正文', offset: 0 };
const result = { messages: [letter], nextCursor: 'next' };

describe('宿主展示记录的读信来源', () => {
  beforeEach(() => { mocks.read.mockReset(); });

  it('Worker 按可信调用会话发布正文，工具返回值保持原样', async () => {
    const publish = vi.fn(() => true);
    const capture = vi.fn(() => publish);
    const ctx = { sessions: { get: () => ({ workspaceId: 'ws' }) }, agentSessions: { captureDisplayItemSink: capture } } as unknown as AppContext;
    mocks.read.mockResolvedValue(result);
    const args = { __actorSessionId: 'session' };
    const actual = await runAsAgentSession('session', () => mailboxHost['sessions.readMessages'](ctx, args));
    expect(actual).toBe(result);
    expect(capture).toHaveBeenCalledWith('session');
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 'mail', pages: [expect.objectContaining({ text: '信件正文' })] }));
  });

  it('调度读取正文时原样返回工具结果，不捕获或发布展示记录', async () => {
    const publish = vi.fn(() => true);
    const captureScheduler = vi.fn(() => publish);
    const captureWorker = vi.fn(() => publish);
    const ctx = { resolveBubbleWorkspaceId: () => 'ws', orchestrator: { captureDisplayItemSink: captureScheduler },
      agentSessions: { captureDisplayItemSink: captureWorker } } as unknown as AppContext;
    mocks.read.mockResolvedValue(result);
    const args = { includeBody: true };
    const actual = await runAsAgentWorkspace('ws', () => runAsSchedulerTool(() => mailboxHost['sessions.readMessages'](ctx, args)));
    expect(actual).toBe(result);
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(ctx, args, { id: 'host', hostView: true, workspaceId: 'ws' }, undefined);
    expect(publish).not.toHaveBeenCalled();
    expect(captureScheduler).not.toHaveBeenCalled();
    expect(captureWorker).not.toHaveBeenCalled();
  });

  it('Worker 摘要预览和读取失败时不发布展示记录', async () => {
    const publish = vi.fn(() => true);
    const ctx = { sessions: { get: () => ({ workspaceId: 'ws' }) },
      agentSessions: { captureDisplayItemSink: () => publish } } as unknown as AppContext;
    const preview = { messages: [{ ...letter, text: undefined, preview: '摘要' }] };
    mocks.read.mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('读取失败'));
    const args = { __actorSessionId: 'session' };
    const actual = await runAsAgentSession('session', () => mailboxHost['sessions.readMessages'](ctx, { ...args, includeBody: false }));
    expect(actual).toBe(preview);
    expect(publish).not.toHaveBeenCalled();
    await expect(runAsAgentSession('session', () => mailboxHost['sessions.readMessages'](ctx, args))).rejects.toThrow('读取失败');
    expect(publish).not.toHaveBeenCalled();
  });

  it('没有可信 Worker 会话时不发布展示记录', async () => {
    const publish = vi.fn(() => true);
    const ctx = { resolveBubbleWorkspaceId: () => 'ws', sessions: { get: () => ({ workspaceId: 'other' }) },
      agentSessions: { captureDisplayItemSink: () => publish } } as unknown as AppContext;
    mocks.read.mockResolvedValue(result);
    await mailboxHost['sessions.readMessages'](ctx, { __actorSessionId: 'session' });
    expect(mocks.read).toHaveBeenCalledWith(ctx, expect.anything(), { id: 'host', hostView: true, workspaceId: 'ws' }, undefined);
    expect(publish).not.toHaveBeenCalled();
  });

  it('结果返回前调用方取消时不创建展示记录', async () => {
    const publish = vi.fn(() => true);
    const ctx = { sessions: { get: () => ({ workspaceId: 'ws' }) },
      agentSessions: { captureDisplayItemSink: () => publish } } as unknown as AppContext;
    const controller = new AbortController();
    mocks.read.mockImplementation(async () => { controller.abort(); return result; });
    expect(await runAsAgentSession('session', () => mailboxHost['sessions.readMessages'](ctx, { __actorSessionId: 'session' }, { signal: controller.signal }))).toBe(result);
    expect(publish).not.toHaveBeenCalled();
  });
});
