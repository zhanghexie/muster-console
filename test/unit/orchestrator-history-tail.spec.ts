import { describe, expect, it, vi } from 'vitest';
import { commitDisplayEdit, compactHistoryForRenderer, emit, publishHistoryRange } from '../../src/main/agent/orchestrator/eventBus';
import type { OrchestratorHost } from '../../src/main/agent/orchestrator/internal';
import type { ChatMessage } from '../../src/shared/types';

const message = (id: number): ChatMessage => ({
  id: `m-${id}`,
  role: 'assistant',
  content: `message ${id}`,
  createdAt: id
});

describe('调度历史渲染推送尾部窗口', () => {
  it('只复制最近 120 条并附带范围游标，原始事件保持完整', () => {
    const messages = Array.from({ length: 150 }, (_, index) => message(index));
    const payload = { workspaceId: 'ws', messages };

    const compacted = compactHistoryForRenderer(payload) as {
      workspaceId: string;
      messages: ChatMessage[];
      before: number;
      total: number;
      hasEarlier: boolean;
    };

    expect(compacted.workspaceId).toBe('ws');
    expect(compacted.messages).toHaveLength(120);
    expect(compacted.messages[0]?.id).toBe('m-30');
    expect(compacted.messages.at(-1)?.id).toBe('m-149');
    expect(compacted.before).toBe(30);
    expect(compacted.total).toBe(150);
    expect(compacted.hasEarlier).toBe(true);
    expect(payload.messages).toHaveLength(150);
  });

  it('已经是范围页的事件不二次裁剪', () => {
    const messages = Array.from({ length: 120 }, (_, index) => message(index + 30));
    const payload = {
      workspaceId: 'ws',
      messages,
      before: 30,
      total: 150,
      hasEarlier: true
    };

    expect(compactHistoryForRenderer(payload)).toBe(payload);
  });

  it('只在持久化删除和队列状态提交后推送被删除的 ID 与原位置', () => {
    const queued: ChatMessage = { ...message(130), role: 'user', queued: true };
    const recordEdit = vi.fn().mockImplementationOnce(() => { throw new Error('database busy'); });
    const send = vi.fn();
    const bucket = {
      display: [...Array.from({ length: 130 }, (_, index) => message(index)), queued, message(131)],
      queue: [{ id: queued.id, text: queued.content }],
      schedulerSession: { recordEdit, recordDisplayEvent: vi.fn() }
    };
    const host = {
      buckets: new Map([['ws', bucket]]),
      ensureBucket: () => bucket,
      eventListeners: new Set(),
      ctx: { config: { get: () => ({}) }, getWindow: () => ({ webContents: { send } }) }
    } as unknown as OrchestratorHost;
    host.emit = (channel, payload) => emit(host, channel, payload);
    const remove = () => commitDisplayEdit(host, 'ws', { removeIds: [queued.id] }, () => { bucket.queue = []; });

    expect(remove).toThrow('database busy');
    expect(bucket.queue).toHaveLength(1);
    expect(bucket.display).toContain(queued);
    expect(send).not.toHaveBeenCalled();

    send.mockImplementation(() => {
      expect(bucket.queue).toEqual([]);
      expect(bucket.display).not.toContain(queued);
    });
    remove();
    expect(send).toHaveBeenCalledWith('agent:history', expect.objectContaining({
      before: 11, total: 131, hasEarlier: true, removed: { ids: [queued.id], from: 130 }
    }));
  });

  it('可见消息事件按工作区分配 eventSeq，内部思考和工具事件不占用游标', () => {
    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
    const listener = vi.fn();
    const host = {
      eventListeners: new Set([listener]),
      ctx: { getWindow: () => ({ webContents: { send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }) } }) }
    } as unknown as OrchestratorHost;

    emit(host, 'agent:token', { workspaceId: 'ws-a', messageId: 'm', token: 'a' });
    emit(host, 'agent:thinking', { workspaceId: 'ws-a', messageId: 'm', token: 'b' });
    emit(host, 'agent:message', { workspaceId: 'ws-b', id: 'm-b', role: 'assistant', content: 'b' });
    emit(host, 'agent:tool', { workspaceId: 'ws-a', messageId: 'm', toolCall: {} });
    emit(host, 'agent:done', { workspaceId: 'ws-a', message: { id: 'm' } });
    emit(host, 'agent:history', { workspaceId: 'ws-a', messages: [] });

    expect(sent.map((item) => item.payload.eventSeq)).toEqual([1, 1, 2, 3]);
    expect(sent.map((item) => item.channel)).toEqual([
      'agent:token', 'agent:message', 'agent:done', 'agent:history'
    ]);
    expect(listener.mock.calls.map(([channel]) => channel)).toContain('agent:tool');
  });
  it('publishes a browsing page without recording a durable replacement even for a hot bucket',()=>{
    const recordDisplayEvent=vi.fn(()=>{throw new Error('a browsing page must never replace durable history');});
    const send=vi.fn(),listener=vi.fn();
    const host={buckets:new Map([['ws',{display:Array.from({length:1000},(_,index)=>message(index)),schedulerSession:{recordDisplayEvent}}]]),
      eventListeners:new Set([listener]),ctx:{getWindow:()=>({webContents:{send}})}} as unknown as OrchestratorHost;
    const page={messages:Array.from({length:12},(_,index)=>message(index+988)),before:988,total:1000,hasEarlier:true};
    publishHistoryRange(host,'ws',page);
    expect(recordDisplayEvent).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledWith('agent:history',{...page,workspaceId:'ws'});
    expect(send).toHaveBeenCalledWith('agent:history',expect.objectContaining({...page,workspaceId:'ws',eventSeq:1}));
  });

});

it('keeps background turns durable and private while publishing questions and foreground history positions', () => {
  const background = { ...message(1), schedulerBackground: true as const };
  const question: ChatMessage = { ...background, userQuestion: { questionId: 'q', questions: [], status: 'pending' } };
  const visible = message(3);
  const send = vi.fn(), recordDisplayEvent = vi.fn(), listener = vi.fn();
  const bucket = { display: [background, visible], streamingAssistant: background,
    schedulerSession: { hasMessage: () => true, recordDisplayEvent, recordEdit: vi.fn() } };
  const host = { eventListeners: new Set([listener]), buckets: new Map([['ws', bucket]]), ensureBucket: () => bucket,
    ctx: { config: { get: () => ({}) }, getWindow: () => ({ webContents: { send } }) } } as unknown as OrchestratorHost;
  host.emit = (channel, payload) => emit(host, channel, payload);
  emit(host, 'agent:message', { ...background, workspaceId: 'ws' });
  for (const channel of ['agent:token', 'agent:thinking', 'agent:tool']) {
    emit(host, channel, { workspaceId: 'ws', messageId: background.id, token: 'secret', toolCall: {} });
  }
  emit(host, 'agent:done', { workspaceId: 'ws', message: background });
  expect(recordDisplayEvent).toHaveBeenCalledTimes(3);
  expect(listener).toHaveBeenCalledTimes(5);
  expect(send).not.toHaveBeenCalled();
  commitDisplayEdit(host, 'ws', { upsert: [{ message: background }] });
  expect(send).not.toHaveBeenCalled();
  Object.assign(background, question);
  emit(host, 'agent:message', { ...question, workspaceId: 'ws' });
  expect(send).toHaveBeenLastCalledWith('agent:history', expect.objectContaining({ messages: [
    expect.objectContaining({ id: background.id, content: '', userQuestion: expect.objectContaining({ questionId: 'q' }) }),
    visible
  ], total: 2, eventSeq: 1 }));
  emit(host, 'agent:message', { ...background, content: 'still private', workspaceId: 'ws' });
  expect(send).toHaveBeenCalledTimes(1);
  commitDisplayEdit(host, 'ws', { removeIds: [visible.id] });
  expect(send).toHaveBeenLastCalledWith('agent:history', expect.objectContaining({ before: 0, total: 1, removed: { ids: [visible.id], from: 1 }, eventSeq: 2 }));
});
