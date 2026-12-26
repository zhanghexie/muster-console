import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
await using fixture = createTemporaryFixture('muster-business-approval-');
const compile = createSharedCompiler(process.cwd(), fixture.path);
const { versionedDelivery } = await import(pathToFileURL(compile('shared/workerDelivery.ts')).href);
const Gate = compileApprovalMethods('src/main/sessions.ts', 'SessionsService', [
  'deletePermanently', 'deleteSessions', 'integrateWorktree', 'assertArchiveAllowed', 'isExecuting'
], {
  versionedDelivery,
  sessionSubtreePostOrder: (rows, id) => rows.filter(row => row.id === id),
  integrateSessionWorktree: async () => { merged++; return { merged: true }; },
  assertTaskWorktreeOperationIdle() {}, assertSingleWorktreeGroup() {}
});
const gate = new Gate();
const row = { id: 's', name: 'Task', workspaceId: 'ws', archived: true, type: 'terminal', cwd: '/repo' };
let merged = 0, deleted = 0, revision = 1, release;
Object.assign(gate, { config: { get: () => ({ workspaces: [{ id: 'ws', path: '/repo' }] }) }, sessions: [row], get: id => gate.sessions.find(item => item.id === id),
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
await gate.integrateWorktree('s', { targetBranch: 'main' }); assert.equal(merged, 1);
gate.operationConfirmation = undefined;
await assert.rejects(gate.deletePermanently(['s']), /未确认永久删除/);
await gate.integrateWorktree('s'); assert.equal(merged, 2);
gate.operationConfirmation = async () => true;
await gate.deletePermanently(['s']); assert.equal(deleted, 1);
gate.operationConfirmation = async () => { throw new Error('trusted human action unexpectedly confirmed twice'); };
await gate.deletePermanently(['s'], 'human'); assert.equal(deleted, 2);
await gate.integrateWorktree('s', { targetBranch: 'main' }, 'human'); assert.equal(merged, 3);
row.archived = false;
await assert.rejects(gate.deletePermanently(['s'], 'human'), /Only archived/);
row.meta = { workerCompletionNotice: 'enabled' };
row.workerDelivery = { assignmentId: 'worker:s', round: 1, revision: 1, deliveryRef: 'current', review: 'pending',
  origin: { requestId: 'original', inputId: 'worker-task-s' } };
await assert.rejects(gate.integrateWorktree('s', {}, 'human'), /delivery_ref_required/);
assert.equal(merged, 3, 'a versioned delivery cannot bypass its preview with the legacy integration call');
console.log('ok session operation confirmation: refuse, missing channel, fingerprint drift and trusted human entry');
