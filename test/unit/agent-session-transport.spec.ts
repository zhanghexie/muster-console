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
type Actions = Pick<WorkbenchApi['agentSession'], 'abort' | 'planAction' | 'recallAborted'>;
function check<K extends keyof Actions>(method: K, args: Parameters<Actions[K]>, expected: unknown) {
  const channel = `agentSession:${method}`;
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
