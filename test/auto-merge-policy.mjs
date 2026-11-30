import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { simpleGit } from 'simple-git';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-merge-policy-'));
const compile = createSharedCompiler(process.cwd(), path.join(directory, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
let service;
try {
  const { WorkspaceAutoMergeStore } = await load('main/safety/autoMergeStore.ts');
  const { createSafetyService } = await load('main/safety/service.ts');
  const { createSafetyGitEvidenceCollector, createSafetyGitEvidenceView } = await load('main/safety/evidence.ts');
  const { bindApprovedIntegration } = await load('main/git/approvedIntegration.ts');
  const { shouldSkipIntegrateConfirm } = await load('shared/integrateApproval.ts');
  const { mergeIsolateBranch, resolveDefaultBranch } = await load('main/git/mergeIsolate.ts');
  const { taskWorktreeOwnership } = await load('main/git/worktreeTaskOperation.ts');
  const { pathKey } = await load('main/pathKey.ts');
  const { t } = await load('shared/i18n/index.ts');
  const { errorMessage } = await load('shared/errors.ts');
  const { redactSafetyText } = await load('main/safety/redact.ts');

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
    ['integrateWorktree', 'approvalSnapshot', 'approvalChanges', 'assertAutoMergeWorkspace'], {
      t, fs, path, pathKey, errorMessage, randomUUID, createSafetyGitEvidenceCollector, redactSafetyText,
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
  const Probe = compileApprovalMethods('src/main/git/service.ts', 'GitService', ['approvalEvidence'], { fs: fsp, path });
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
  gate.get = () => row;
  gate.integrateCtx = () => ({});
  gate.config = { get: () => ({ workspaces: [{ id: row.workspaceId }] }) };
  gate.git = probe;
  let beforeDecision, humanCalls = 0, reviews = 0, humanAccepts = true;
  const request = () => gate.integrateWorktree(row.id, { approval: 'auto' });
  const latest = () => store.snapshot(row.workspaceId).recent[0];
  service = createSafetyService({ userDataPath: directory, reviewer: async request => {
    reviews++;
    const view = createSafetyGitEvidenceView(request.gitEvidence);
    const task = request.gitEvidence.repositories.find(repo => repo.role === 'task');
    const page = view.query({ action: 'read', repositoryId: task.id, fileId: 0 });
    page.confirmRead();
    assert.ok(page.contentRead && view.allTaskDiffsRead());
    assert.match(page.result.text, /export const result/);
    assert.doesNotMatch(request.gitEvidence.contents[task.content.diff], /target-only\.txt/);
    await beforeDecision?.();
    return { requestId: request.requestId, fingerprint: request.fingerprint, generation: request.generation,
      verdict: 'allow', reason: 'Candidate patch inspected.' };
  }, humanConfirm: async () => { humanCalls++; return humanAccepts; } });
  gate.businessApproval = (workspaceId, action, args, _snapshot, gitEvidence, control) =>
    service.authorize({ workspaceId, action, args, gitEvidence, source: 'catalog', ...control });

  const initial = store.snapshot(row.workspaceId);
  assert.equal(fs.existsSync(storeFile), false, 'reading the default does not save a policy change');
  callerWorkspace = 'other-workspace';
  await assert.rejects(request, /caller’s workspace/);
  assert.equal(latest(), undefined, 'requests outside the caller scope cannot write another workspace audit');
  callerWorkspace = row.workspaceId;
  assert.equal((await request()).approval, 'auto', 'a passing review can merge without a saved policy');
  assert.deepEqual(initial.policy, { enabled: true, revision: 0 });
  assert.equal(humanCalls, 0);
  assert.equal(latest().status, 'merged');
  assert.equal(latest().policyRevision, 0);
  assert.equal(latest().review.verdict, 'allow');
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
  assert.equal(latest().review.verdict, 'allow');

  const candidate = change(tree, 'code.ts', 'export const result = 3;');
  store.setEnabled(row.workspaceId, true, 1);
  assert.equal(new WorkspaceAutoMergeStore(storeFile).policy(row.workspaceId).enabled, true);
  row.liveStatus = { summary: '测试通过' };
  assert.equal((await request()).approval, 'auto');
  assert.equal(humanCalls, 1, 'passing read-only review does not ask after re-enabling');
  assert.equal(latest().status, 'merged');
  assert.equal(latest().policyRevision, 2);
  assert.equal(latest().repositories[0].commit, candidate);
  console.log('PASS default on → review + auto, off → review + human, re-enabled → review + auto; persisted revisions and audit');

  change(tree, 'code.ts', 'export const result = 4;');
  const unmodifiedTarget = head(main);
  humanAccepts = false;
  row.liveStatus = { summary: 'npm run build failed with exit code 1' };
  await assert.rejects(request, /approval denied/);
  assert.equal(humanCalls, 2);
  assert.equal(head(main), unmodifiedTarget);
  assert.equal(latest().review.verdict, 'concern');
  assert.match(latest().review.reason, /交付报告明确说明/);

  row.liveStatus = undefined;
  beforeDecision = () => { change(tree, 'code.ts', 'export const result = 5;'); };
  await assert.rejects(request, /changed during approval/);
  beforeDecision = undefined;
  assert.equal(head(main), unmodifiedTarget);

  let driftedTarget;
  atWrite = stage => {
    if (stage === 'merge') driftedTarget = change(main, 'later-target.txt', 'target moved after preflight');
  };
  await assert.rejects(request, /target changed after review/);
  assert.equal(head(main), driftedTarget, 'only the simulated external target commit reached main');
  atWrite = undefined;

  beforeDecision = () => { store.setEnabled(row.workspaceId, false, 2); };
  await assert.rejects(request, /自动合入设置已变化/);
  assert.equal(head(main), driftedTarget);
  assert.equal(humanCalls, 2);
  assert.equal(reviews, 7);
  assert.equal(latest().status, 'failed');
  assert.match(latest().reason, /设置已变化/);
  assert.equal(store.snapshot(row.workspaceId).recent.length, 7);
  console.log('PASS clear failure hands off; candidate and late target drift revoke approval; disabling during review prevents writes');
} finally {
  service?.dispose();
  fs.rmSync(directory, { recursive: true, force: true });
}
