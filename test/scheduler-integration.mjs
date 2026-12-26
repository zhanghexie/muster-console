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

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-integration-'));
const compile = createSharedCompiler(process.cwd(), path.join(directory, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
try {
  const { bindApprovedIntegration } = await load('main/git/approvedIntegration.ts');
  const { versionedDelivery } = await load('shared/workerDelivery.ts');
  const { mergeIsolateBranch, resolveDefaultBranch } = await load('main/git/mergeIsolate.ts');
  const { taskWorktreeOwnership } = await load('main/git/worktreeTaskOperation.ts');
  const { pathKey } = await load('main/pathKey.ts');
  const { t } = await load('shared/i18n/index.ts');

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
    ['integrateWorktree', 'integrationRepositories', 'captureIntegrationRefs'], {
      t, fs, path, pathKey, taskWorktreeOwnership, resolveDefaultBranch, bindApprovedIntegration, versionedDelivery,
      currentAgentWorkspaceId: () => callerWorkspace,
      integrateSessionWorktree: async (_ctx, _id, options) => {
        const outcome = await mergeIsolateBranch({ ...options, mainRepo: main, worktreePath: tree, branch,
          baseBranch: 'main', beforeWrite: atWrite, skipNpmInstall: true, skipTypecheck: true });
        if (!outcome.ok) throw new Error(outcome.message);
        return { merged: true };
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
  gate.sessions = [row];
  gate.get = () => structuredClone(row);
  gate.peek = () => row;
  gate.integrateCtx = () => ({});
  gate.config = { get: () => ({ workspaces: [{ id: row.workspaceId, path: main, rootsRevision: 0 }] }) };
  gate.git = probe;
  let beforeCaptureReturns;
  gate.operationConfirmation = async () => { throw new Error('scheduler integration must not ask for confirmation'); };
  const capture = gate.captureIntegrationRefs.bind(gate);
  gate.captureIntegrationRefs = async (...args) => {
    const refs = await capture(...args);
    await beforeCaptureReturns?.();
    return refs;
  };
  const request = signal => gate.integrateWorktree(row.id, { acceptanceNote: 'checked' }, 'scheduler', signal);
  callerWorkspace = 'other-workspace';
  await assert.rejects(() => request(), /caller’s workspace/);
  callerWorkspace = row.workspaceId;
  assert.equal((await request()).merged, true);
  assert.equal('approval' in await request(), false);
  assert.equal(fs.existsSync(path.join(main, 'target-only.txt')), true);
  git(main, 'merge-base', '--is-ancestor', head(tree), 'HEAD');

  change(tree, 'code.ts', 'export const result = 2;');
  const untouched = head(main);
  beforeCaptureReturns = () => { change(tree, 'code.ts', 'export const result = 3;'); };
  await assert.rejects(() => request(), /candidate or target changed/);
  assert.equal(head(main), untouched);
  beforeCaptureReturns = undefined;

  let driftedTarget;
  atWrite = stage => { if (stage === 'merge') driftedTarget = change(main, 'later-target.txt', 'target moved after preflight'); };
  await assert.rejects(() => request(), /candidate or target changed/);
  assert.equal(head(main), driftedTarget, 'only the external target commit reaches main');
  atWrite = undefined;

  const cancelled = new AbortController();
  beforeCaptureReturns = () => cancelled.abort();
  await assert.rejects(() => request(cancelled.signal), { name: 'AbortError' });
  assert.equal(head(main), driftedTarget);
  beforeCaptureReturns = () => { row.worktreeSource.mainRepo = '/changed'; };
  await assert.rejects(() => request(), /合入任务已变化/);
  assert.equal(head(main), driftedTarget);
  console.log('scheduler-integration: direct real Git merge, caller scope, candidate/target drift, cancellation and ownership');
} finally { fs.rmSync(directory, { recursive: true, force: true }); }
