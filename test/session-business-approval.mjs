import assert from 'node:assert/strict';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
const Gate = compileApprovalMethods('src/main/sessions.ts', 'SessionsService', [
  'deletePermanently', 'deleteSessions', 'integrateWorktree', 'assertArchiveAllowed', 'isExecuting'
], {
  sessionSubtreePostOrder: (rows, id) => rows.filter(row => row.id === id),
  integrateSessionWorktree: async () => { merged++; return { merged: true }; },
  assertTaskWorktreeOperationIdle() {}, assertSingleWorktreeGroup() {}, WorktreeIntegrationError: class extends Error {}
});
const gate = new Gate();
const row = { id: 's', name: 'Task', workspaceId: 'ws', archived: true, type: 'terminal', cwd: '/repo' };
let merged = 0, deleted = 0, revision = 1, release;
Object.assign(gate, { config: {}, sessions: [row], get: id => gate.sessions.find(item => item.id === id),
  peek: id => gate.sessions.find(item => item.id === id), resolveWorkspaceId: () => 'ws', integrateCtx: () => ({}), captureIntegrationRefs: async () => [],
  buildDeletePreview: () => ({ name: row.name, fingerprint: String(revision) }),
  close: () => { deleted++; }, nativeHistoryTarget: () => undefined,
  markArchived: target => { target.archived = true; }, broadcast() {}
});
gate.operationConfirmation = async () => new Promise(resolve => { release = resolve; });
const pending = gate.deletePermanently(['s']);
await new Promise(resolve => setImmediate(resolve));
assert.equal(deleted, 0, 'confirmation precedes destructive deletion');
release(false); await assert.rejects(pending, /未确认永久删除/); assert.equal(deleted, 0);
const controller = new AbortController();
gate.operationConfirmation = async (_title, _body, signal) => {
  assert.equal(signal, controller.signal);
  controller.abort();
  return true;
};
await assert.rejects(gate.deletePermanently(['s'], 'agent', undefined, controller.signal), { name: 'AbortError' });
assert.equal(deleted, 0, 'a confirmation delivered after caller cancellation does not delete');
gate.operationConfirmation = async () => { revision++; return true; };
await assert.rejects(gate.deletePermanently(['s']), /会话状态已变化/); assert.equal(deleted, 0);
gate.operationConfirmation = async () => false;
await assert.rejects(gate.integrateWorktree('s', { targetBranch: 'main' }), /未确认合入/); assert.equal(merged, 0);
gate.operationConfirmation = undefined;
await assert.rejects(gate.deletePermanently(['s']), /未确认永久删除/);
await assert.rejects(gate.integrateWorktree('s'), /未确认合入/);
gate.operationConfirmation = async () => true;
await gate.deletePermanently(['s']); assert.equal(deleted, 1);
await gate.integrateWorktree('s', { targetBranch: 'main' }); assert.equal(merged, 1);
gate.operationConfirmation = async () => { throw new Error('trusted human action unexpectedly confirmed twice'); };
await gate.deletePermanently(['s'], 'human'); assert.equal(deleted, 2);
await gate.integrateWorktree('s', { targetBranch: 'main' }, 'human'); assert.equal(merged, 2);
row.archived = false;
await assert.rejects(gate.deletePermanently(['s'], 'human'), /Only archived/);
console.log('ok session operation confirmation: refuse, missing channel, fingerprint drift and trusted human entry');
