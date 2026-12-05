import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-confirmation-'));
try {
  const compile = createSharedCompiler(process.cwd(), temp);
  const load = file => import(pathToFileURL(compile(file)).href);
  const { sessionSubtreePostOrder } = await load('shared/sessionTree.ts');
  const { sessionWorktreeGroups } = await load('shared/sessionWorktrees.ts');
  const { taskWorktreeOwnership } = await load('main/git/worktreeTaskOperation.ts');
  const { pathKey } = await load('main/pathKey.ts');
  const { shouldSkipIntegrateConfirm } = await load('shared/integrateApproval.ts');
  let agentWorkspaceId = 'ws', merged = 0, deleted = 0, mergedOptions;
  const Gate = compileApprovalMethods('src/main/sessions.ts', 'SessionsService', [
    'captureIntegrationRefs', 'integrateWorktree', 'deletePermanently', 'deleteSessions', 'buildDeletePreview', 'assertArchiveAllowed', 'isExecuting'
  ], {
    path, pathKey, sessionSubtreePostOrder, sessionWorktreeGroups, taskWorktreeOwnership, shouldSkipIntegrateConfirm,
    currentAgentWorkspaceId: () => agentWorkspaceId,
    resolveDefaultBranch: async () => 'main',
    integrateSessionWorktree: async (_ctx, _id, options) => { options.approvedIntegration?.assertCurrent(); merged++; mergedOptions = options; return { merged: true }; },
    assertTaskWorktreeOperationIdle() {}, assertSingleWorktreeGroup() {},
    cleanupSessionWorktreeOnClose: async () => true, clearSessionWorktreeMetadata() {},
    WorktreeIntegrationError: class extends Error {}
  });
  const gate = new Gate();
  let row, opts, refs;
  const reset = () => {
    agentWorkspaceId = 'ws';
    row = { id: 'task', name: 'Task', type: 'terminal', workspaceId: 'ws', cwd: '/source', archived: true,
      worktreePath: '/task', worktreeSource: { mainRepo: '/source', commonDir: '/source/.git' },
      worktreeBranch: 'feature', worktreeBaseBranch: 'main' };
    opts = { targetBranch: 'main', stashMain: true };
    refs = [];
    Object.assign(gate, { sessions: [row], config: {}, get: id => gate.sessions.find(item => item.id === id),
      peek: id => gate.sessions.find(item => item.id === id), resolveWorkspaceId: () => 'ws', integrateCtx: () => ({}),
      close: () => { deleted++; }, markArchived: target => { target.archived = true; }, broadcast() {},
      releaseTaskWorktreeSession: async () => {}, worktreeReferencedByOtherSession: () => false, worktreeCtx: () => ({}),
      nativeHistoryTarget: target => target.externalSessionId ? { provider: 'fixture', ids: [target.externalSessionId], storageKey: 'fixture' } : undefined,
      operationConfirmation: async () => true,
      git: { integrationRefs: async (root, main, branch, target) => {
        const result = { root, sourceRef: `refs/heads/${branch}`, targetRef: `refs/heads/${target}`, source: 'candidate', target: 'target', head: 'candidate' };
        refs.push({ main, ...result }); return result;
      } }
    });
  };
  reset();
  gate.operationConfirmation = async () => { Object.assign(row, { phase: { value: 'done' }, summary: 'delivered', lastUsedAt: 3 }); return true; };
  await gate.integrateWorktree('task', opts);
  assert.equal(merged, 1, 'telemetry changes do not invalidate integration identity');
  reset(); agentWorkspaceId = 'other';
  await assert.rejects(gate.integrateWorktree('task', opts), /caller’s workspace/);
  await assert.rejects(gate.deletePermanently(['task']), /caller’s workspace/);

  reset();
  gate.operationConfirmation = async () => { opts.targetBranch = 'release'; opts.stashMain = false; return true; };
  await gate.integrateWorktree('task', opts);
  assert.equal(mergedOptions.targetBranch, 'main'); assert.equal(mergedOptions.stashMain, true);
  reset();
  gate.operationConfirmation = async () => { row.worktreeSource.mainRepo = '/other'; return true; };
  await assert.rejects(gate.integrateWorktree('task', opts), /合入任务已变化/);

  reset();
  row.worktreeGroups = { version: 1, primaryGroupId: 'g', groups: [{ id: 'g', path: '/other-task',
    source: { mainRepo: '/other-source', commonDir: '/other-source/.git' }, branch: 'other-feature', baseBranch: 'release',
    repos: [{ path: 'nested', branch: 'nested-feature', baseBranch: 'nested-main' }],
    integration: [{ repo: '', branch: 'other-feature', target: 'saved-target', status: 'merged' }]
  }] };
  await gate.captureIntegrationRefs(row);
  assert.equal(refs.find(item => item.root === '/other-task').targetRef, 'refs/heads/saved-target');
  assert.equal(refs.find(item => item.root === path.join('/other-task', 'nested')).sourceRef, 'refs/heads/nested-feature');
  refs.length = 0;
  await gate.captureIntegrationRefs(row, 'override');
  assert.ok(refs.every(item => item.targetRef === 'refs/heads/override'));

  for (const [label, mutate] of [
    ['unarchive', () => { row.archived = false; }],
    ['child added', () => { gate.sessions.push({ id: 'child', parentSessionId: 'task', name: 'Child', type: 'terminal', archived: true }); }],
    ['mapping changes', () => { row.worktreePath = '/another-task'; }],
    ['history identity changes', () => { row.externalSessionId = 'another-history'; }]
  ]) {
    reset(); const before = deleted;
    gate.operationConfirmation = async () => { mutate(); return true; };
    await assert.rejects(gate.deletePermanently(['task']), /会话状态已变化|会话尚未归档/, label);
    assert.equal(deleted, before);
  }
  reset();
  gate.operationConfirmation = async () => { row.summary = 'new telemetry'; return true; };
  await gate.deletePermanently(['task']); assert.equal(deleted, 1);
  console.log('ok session confirmation identity, caller scope, frozen options, saved targets and deletion fingerprints');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
