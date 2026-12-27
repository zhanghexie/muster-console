import { type BoardSummary, type MobileConversation } from '@muster/mobile-protocol';
import type { MobileDevice } from '../model';
import { notificationTarget, notificationToken, TaskObserver } from '../taskAlerts';

const host: MobileDevice = { id: 'work', name: '工作电脑', platform: 'darwin', state: 'online', notificationKey: 'first',
  agents: [], conversations: [] };
const row: MobileConversation = { title: '敏感任务标题', workspaceName: '工作区', workspaceId: 'team', target: { kind: 'worker', id: '1' },
  phase: 'working', updatedAt: 1 };
const current = { hostId: host.id, ...row.target };
const token = notificationToken('first', row.target);
const working: BoardSummary = { group: 'working', state: 'working', since: 1 };
const ask: BoardSummary = { group: 'needsYou', state: 'question', since: 2 };
const done: BoardSummary = { group: 'done', state: 'reply', since: 3 };

function model(board?: BoardSummary, device?: Partial<MobileDevice>, open = false) {
  return { devices: [{ ...host, conversations: board ? [{ ...row, board }] : [], ...device }], ready: true,
    thread: open ? { ref: current, hostName: host.name, loading: false } : undefined };
}

test('a cold transport does not announce historic events and only new events are eligible after a reconnect', () => {
  const observer = new TaskObserver();
  const notify = jest.fn();
  observer.observe(model(), true, notify);
  observer.observe(model(ask, { syncedAt: 1 }), true, notify);
  observer.observe(model(ask, { state: 'offline', syncedAt: 1 }), false, notify);
  observer.observe(model(ask, { syncedAt: 2 }), false, notify);
  expect(notify).not.toHaveBeenCalled();
  observer.observe(model(done, { syncedAt: 3 }), false, notify);
  observer.observe(model(done, { syncedAt: 4 }), true, notify);
  expect(notify.mock.calls).toEqual([[token, '任务有了新结果']]);
  observer.observe(model(ask, { notificationKey: 'new' }), true, notify);
  expect(notify).toHaveBeenCalledTimes(1);
});

test('only phone-actionable, fresh requests outside the foreground conversation can alert', () => {
  const observer = new TaskObserver();
  const notify = jest.fn();
  observer.observe(model(working), false, notify);
  observer.observe(model(ask, undefined, true), true, notify);
  observer.observe(model({ ...ask, since: 3, desktopOnly: true }), true, notify);
  observer.observe(model({ ...ask, since: 4, deadlineAt: Date.now() - 1 }), true, notify);
  observer.observe(model({ ...done, archived: true }), false, notify);
  observer.observe(model({ ...done, state: 'cancelled' }), true, notify);
  expect(notify).not.toHaveBeenCalled();
  observer.observe(model({ ...ask, state: 'approval' }), true, notify);
  observer.observe(model(ask, undefined, true), false, notify);
  observer.observe(model({ ...ask, pending: 2 }), true, notify);
  observer.observe(model({ ...ask, since: 5, pending: 1 }), true, notify);
  expect(notify.mock.calls).toEqual([[token, '有新的审批请求'], [token, '有问题等你答复'], [token, '有问题等你答复']]);
});

test('a tap is scoped to a current pairing and target kind, without a workspace title or conversation text in the token', () => {
  const device = model(working).devices[0];
  const sameId = { ...row, target: { kind: 'agent' as const, id: row.target.id } };
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(notificationTarget([{ ...device, agents: [sameId] }], token)).toEqual(current);
  expect(notificationTarget([{ ...device, agents: [sameId], conversations: [] }], token)).toBeUndefined();
  expect(notificationTarget([{ ...device, state: 'revoked' }], token)).toBeUndefined();
  expect(notificationTarget([{ ...device, notificationKey: 'replacement' }], token)).toBeUndefined();
});

test('opening a thread from the next task or returning to it clears its reminder even without a new snapshot', () => {
  const observer = new TaskObserver();
  const notify = jest.fn();
  const dismiss = jest.fn();
  const open = model(ask, {}, true);
  observer.observe(model(working), true, notify, dismiss);
  observer.observe(open, false, notify, dismiss);
  expect(notify).toHaveBeenCalledWith(token, '有问题等你答复');
  expect(dismiss).not.toHaveBeenCalled();
  observer.observe(open, true, notify, dismiss);
  observer.observe(open, true, notify, dismiss);
  observer.observe(model(done, {}, true), true, notify, dismiss);
  expect(dismiss.mock.calls).toEqual([[token]]);
  expect(notify).toHaveBeenCalledTimes(1);
  const cold = new TaskObserver();
  cold.observe(open, true, notify, dismiss);
  expect(dismiss.mock.calls).toEqual([[token], [token]]);
});

test('withdrawn requests and removed pairings clear only their own outstanding reminders', () => {
  const observer = new TaskObserver();
  const notify = jest.fn();
  const dismiss = jest.fn();
  observer.observe(model(working), true, notify, dismiss);
  observer.observe(model(ask), true, notify, dismiss);
  observer.observe(model(ask, { state: 'offline' }), true, notify, dismiss);
  expect(dismiss).not.toHaveBeenCalled();
  observer.observe(model({ ...ask, desktopOnly: true }), true, notify, dismiss);
  observer.observe(model(done), true, notify, dismiss);
  observer.observe(model(done, { state: 'revoked' }), true, notify, dismiss);
  observer.observe(model(undefined, { syncedAt: 4 }), true, notify, dismiss);
  expect(dismiss.mock.calls).toEqual([[token], [token]]);
});
