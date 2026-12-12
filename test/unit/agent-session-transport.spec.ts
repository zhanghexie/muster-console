import { expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/preload/index';
import { packInvokeArgs } from '../../src/shared/webApiPacking';

const bridge = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: bridge.expose },
  ipcRenderer: { invoke: bridge.invoke }
}));
import '../../src/preload/index';

const desktop: WorkbenchApi = bridge.expose.mock.calls.find(([name]) => name === 'api')![1];
type Actions = WorkbenchApi['agentSession'];
function check<K extends keyof Actions>(method: K, args: Parameters<Actions[K]>, expected: unknown) {
  const channel = method === 'listCodexModels' ? 'codex:listModels' : `agentSession:${method}`;
  Reflect.apply(desktop.agentSession[method], desktop.agentSession, args);
  expect(bridge.invoke).toHaveBeenLastCalledWith(channel, expected);
  expect(JSON.parse(JSON.stringify(packInvokeArgs(channel, args)))).toEqual([expected]);
}

it('keeps both the target card and revision feedback', () => {
  check('planAction', ['s', 'revise', 'old', 'change step 2'],
    { sessionId: 's', action: 'revise', messageId: 'old', feedback: 'change step 2' });
  check('planAction', ['s', 'execute'], { sessionId: 's', action: 'execute' });
});
it('holds the queue only for an explicit interrupt-and-resend', () => {
  check('abort', ['s', { holdQueue: true }], { sessionId: 's', holdQueue: true });
  check('abort', ['s', { holdQueue: false }], 's');
  check('abort', ['s'], 's');
});
it('recalls the specified message or the last aborted input', () => {
  check('recallAborted', ['s', 'm'], { sessionId: 's', messageId: 'm' });
  check('recallAborted', ['s'], { sessionId: 's' });
});

it('encodes session settings, queue updates and model discovery identically on desktop and Web', () => {
  const change = { identity: { runtimeId: 'demo', sourceKey: 'fixture' }, revision: 3, id: 'option', value: false };
  check('setNativeConfig', ['s', change], { sessionId: 's', change });
  check('setModelParameters', ['s', { a: null }], { sessionId: 's', changes: { a: null } });
  check('setMode', ['s', 'auto'], { sessionId: 's', mode: 'auto' });
  check('setPiMode', ['s', ''], { sessionId: 's', modeId: '' });
  check('setThinking', ['s', null], { sessionId: 's', level: null });
  check('cancelQueued', ['s', 'm'], { sessionId: 's', messageId: 'm' });
  check('editQueued', ['s', 'm', ''], { sessionId: 's', messageId: 'm', text: '' });
  check('reorderQueued', ['s', ['b', 'a']], { sessionId: 's', orderedIds: ['b', 'a'] });
  check('fork', ['s', 'm'], { sessionId: 's', uptoMessageId: 'm' });
  const source = { workspaceId: 'ws', rootId: 'r', rootsRevision: 2 };
  check('listCodexModels', [source, false], { source, refresh: false });
  check('listCodexModels', ['s', true], { sessionId: 's', refresh: true });
});

it('keeps the exact preload channel, arity and optional slots even for untyped callers', () => {
  const gui = desktop.agentSession;
  for (const [method, channel, count] of [
    [gui.listPiModes, 'agentSession:listPiModes', 0],
    [gui.clear, 'agentSession:clear', 1],
    [gui.retry, 'agentSession:retry', 2],
    [gui.engineInput, 'agentSession:engineInput', 3],
    [gui.historyRange, 'agentSession:getHistoryRange', 4]
  ] as const) {
    expect(method.length).toBe(count);
    const args = ['s', 12, false, 'm', 'extra'];
    Reflect.apply(method, gui, args);
    expect(bridge.invoke).toHaveBeenLastCalledWith(channel, ...args.slice(0, count));
  }
  gui.historyRange('s');
  expect(bridge.invoke).toHaveBeenLastCalledWith('agentSession:getHistoryRange', 's', undefined, undefined, undefined);
});
