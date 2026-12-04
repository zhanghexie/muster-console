import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { simpleGit } from 'simple-git';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-merge-policy-'));
const compile = createSharedCompiler(process.cwd(), path.join(directory, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
try {
  const { WorkspaceAutoMergeStore } = await load('main/git/autoMergeStore.ts');
  const { bindApprovedIntegration } = await load('main/git/approvedIntegration.ts');
  const { shouldSkipIntegrateConfirm } = await load('shared/integrateApproval.ts');
  const { mergeIsolateBranch, resolveDefaultBranch } = await load('main/git/mergeIsolate.ts');
  const { taskWorktreeOwnership } = await load('main/git/worktreeTaskOperation.ts');
  const { pathKey } = await load('main/pathKey.ts');
  const { t } = await load('shared/i18n/index.ts');
  const { errorMessage } = await load('shared/errors.ts');
  const { redactSecrets } = await load('main/redactSecrets.ts');

  const main = path.join(directory, 'main'), tree = path.join(directory, 'task'), branch = 'ao/fixture';
  fs.mkdirSync(main);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const head = cwd => git(cwd, 'rev-parse', 'HEAD');
  const change = (cwd, file, content) => {
    fs.writeFileSync(path.join(cwd, file), `${content}\n`);
    git(cwd, 'add', '--', file);
    git(cwd, 'commit', '-qm', content);
    return head(cwd);
  };
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.name', 'Fixture');
  git(main, 'config', 'user.email', 'fixture@example.invalid');
  git(main, 'config', 'core.hooksPath', path.join(directory, 'empty-hooks'));
  change(main, 'code.ts', 'export const result = 0;');
  git(main, 'worktree', 'add', '-qb', branch, tree);
  change(main, 'target-only.txt', 'target checkout advanced without the worker');
  change(tree, 'code.ts', 'export const result = 1;');

  const row = { id: 'session', name: 'Fixture', workspaceId: 'workspace', cwd: tree, type: 'terminal',
    worktreePath: tree, worktreeBranch: branch, worktreeBaseBranch: 'main', worktreeSource: { mainRepo: main, commonDir: path.join(main, '.git') } };
  let atWrite, callerWorkspace;
  const Gate = compileApprovalMethods('src/main/sessions.ts', 'SessionsService',
    ['integrateWorktree', 'captureIntegrationRefs', 'assertAutoMergeWorkspace'], {
      t, fs, path, pathKey, errorMessage, randomUUID, redactSecrets,
      taskWorktreeOwnership, resolveDefaultBranch, shouldSkipIntegrateConfirm, bindApprovedIntegration,
      currentAgentWorkspaceId: () => callerWorkspace,
      integrateSessionWorktree: async (_ctx, _id, options) => {
        const outcome = await mergeIsolateBranch({ ...options, mainRepo: main, worktreePath: tree, branch,
          baseBranch: 'main', beforeWrite: atWrite, skipNpmInstall: true, skipTypecheck: true });
        if (!outcome.ok) throw new Error(outcome.message);
        return { merged: true, approval: options.approval };
      },
      WorktreeIntegrationError: class extends Error {}
    });
  const Probe = compileApprovalMethods('src/main/git/service.ts', 'GitService', ['integrationRefs'], {});
  const probe = new Probe();
  probe.assertAllowed = async root => root;
  probe.client = simpleGit;
  probe.status = async root => {
    const status = await simpleGit(root).status();
    return { branch: status.current, files: status.files };
  };
  const gate = new Gate();
  const storeFile = path.join(directory, 'automatic-integration.json');
  const store = gate.autoMerge = new WorkspaceAutoMergeStore(storeFile);
  gate.sessions = [row];
  gate.get = () => structuredClone(row);
  gate.peek = () => row;
  gate.integrateCtx = () => ({});
  gate.config = { get: () => ({ workspaces: [{ id: row.workspaceId }] }) };
  gate.git = probe;
  let beforeConfirm, beforeCaptureReturns, humanCalls = 0, humanAccepts = true;
  gate.operationConfirmation = async (title, body, signal) => {
    humanCalls++;
    assert.equal(title, '合入隔离任务');
    assert.match(body, /Fixture/);
    assert.match(body, /main/);
    assert.equal(signal.aborted, false);
    await beforeConfirm?.();
    return humanAccepts;
  };
  const capture = gate.captureIntegrationRefs.bind(gate);
  gate.captureIntegrationRefs = async (...args) => {
    const refs = await capture(...args);
    await beforeCaptureReturns?.();
    return refs;
  };
  const request = () => gate.integrateWorktree(row.id, { approval: 'auto' });
  const latest = () => store.snapshot(row.workspaceId).recent[0];

  // Only consent is imported from the old location; retired review records stay untouched.
  const legacyFile = path.join(directory, 'legacy-settings.json');
  const migratedFile = path.join(directory, 'migrated-settings.json');
  const legacyText = JSON.stringify({ version: 1, workspaces: [{ workspaceId: row.workspaceId,
    changes: [{ enabled: false, revision: 7, changedAt: 1 }],
    recent: [{ id: 'old-review', status: 'reviewing', review: { verdict: 'allow' } }]
  }] });
  fs.writeFileSync(legacyFile, legacyText);
  const migrating = new WorkspaceAutoMergeStore(migratedFile, legacyFile);
  assert.deepEqual(migrating.snapshot(row.workspaceId), { workspaceId: row.workspaceId,
    policy: { enabled: false, revision: 7, changedAt: 1 }, recent: [] });
  assert.equal(fs.existsSync(migratedFile), false, 'reading legacy consent does not write or alter storage');
  migrating.setEnabled(row.workspaceId, true, 7);
  assert.equal(new WorkspaceAutoMergeStore(migratedFile).policy(row.workspaceId).revision, 8);
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyText, 'legacy review history is left untouched');
  fs.writeFileSync(migratedFile, '{invalid');
  assert.throws(() => new WorkspaceAutoMergeStore(migratedFile, legacyFile).policy(row.workspaceId), /无法读取/,
    'a corrupt current file cannot silently restore stale legacy consent');

  const initial = store.snapshot(row.workspaceId);
  assert.equal(fs.existsSync(storeFile), false, 'reading the default does not save a policy change');
  callerWorkspace = 'other-workspace';
  await assert.rejects(request, /caller’s workspace/);
  assert.equal(latest(), undefined, 'requests outside the caller scope cannot write another workspace audit');
  callerWorkspace = row.workspaceId;
  assert.equal((await request()).approval, 'auto', 'default enabled policy merges without model or human review');
  assert.deepEqual(initial.policy, { enabled: true, revision: 0 });
  assert.equal(humanCalls, 0);
  assert.equal(latest().status, 'merged');
  assert.equal(latest().policyRevision, 0);
  assert.equal(latest().repositories[0].commit, head(tree));
  assert.equal(fs.existsSync(path.join(main, 'target-only.txt')), true);
  assert.deepEqual(new WorkspaceAutoMergeStore(storeFile).snapshot(row.workspaceId).policy, initial.policy);

  change(tree, 'code.ts', 'export const result = 2;');
  const disabled = store.setEnabled(row.workspaceId, false, 0).policy;
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.revision, 1);
  assert.ok(Number.isFinite(disabled.changedAt));
  assert.deepEqual(new WorkspaceAutoMergeStore(storeFile).snapshot(row.workspaceId).policy, disabled);
  assert.throws(() => store.setEnabled(row.workspaceId, true, 0), /变化/);
  assert.deepEqual(store.snapshot('other-workspace').policy, initial.policy);
  assert.equal((await request()).approval, 'required');
  assert.equal(humanCalls, 1);
  assert.equal(latest().status, 'manual-merged');
  assert.equal(latest().policyRevision, 1);

  const candidate = change(tree, 'code.ts', 'export const result = 3;');
  store.setEnabled(row.workspaceId, true, 1);
  assert.equal(new WorkspaceAutoMergeStore(storeFile).policy(row.workspaceId).enabled, true);
  row.liveStatus = { summary: '测试通过' };
  assert.equal((await request()).approval, 'auto');
  assert.equal(humanCalls, 1, 're-enabled automatic integration does not ask for confirmation');
  assert.equal(latest().status, 'merged');
  assert.equal(latest().policyRevision, 2);
  assert.equal(latest().repositories[0].commit, candidate);
  console.log('PASS default on → automatic, off → human, re-enabled → automatic; persisted revisions and outcomes');

  change(tree, 'code.ts', 'export const result = 4;');
  const unmodifiedTarget = head(main);
  store.setEnabled(row.workspaceId, false, 2);
  humanAccepts = false;
  await assert.rejects(request, /未确认合入/);
  assert.equal(humanCalls, 2);
  assert.equal(head(main), unmodifiedTarget);
  assert.equal(latest().status, 'failed');

  humanAccepts = true;
  beforeConfirm = () => { change(tree, 'code.ts', 'export const result = 5;'); };
  await assert.rejects(request, /candidate or target changed/);
  beforeConfirm = undefined;
  assert.equal(head(main), unmodifiedTarget);

  store.setEnabled(row.workspaceId, true, 3);
  let driftedTarget;
  atWrite = stage => {
    if (stage === 'merge') driftedTarget = change(main, 'later-target.txt', 'target moved after preflight');
  };
  await assert.rejects(request, /candidate or target changed/);
  assert.equal(head(main), driftedTarget, 'only the simulated external target commit reached main');
  atWrite = undefined;

  beforeCaptureReturns = () => { store.setEnabled(row.workspaceId, false, 4); };
  await assert.rejects(request, /自动合入设置已变化/);
  assert.equal(head(main), driftedTarget);
  assert.equal(humanCalls, 3);
  assert.equal(latest().status, 'failed');
  assert.match(latest().reason, /设置已变化/);
  assert.equal(store.snapshot(row.workspaceId).recent.length, 7);
  console.log('PASS human refusal, candidate and late target drift, and policy revision changes prevent merge writes');

} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
