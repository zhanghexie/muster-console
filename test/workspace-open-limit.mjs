import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const fixture = createFixtureDirectory(repo, 'workspace-open-limit-');
const compile = createSharedCompiler(repo, fixture);
const { WorkspaceService } = await import(pathToFileURL(compile('main/workspaces.ts')).href);
const createDirectory = (name) => {
  const directory = path.join(fixture, name);
  fs.mkdirSync(directory);
  return directory;
};

const roots = Array.from({ length: 18 }, (_, index) => createDirectory(`workspace-${index + 1}`));
let state = { workspaces: [], closedWorkspaces: [], activeWorkspaceId: '', workspace: fixture };
const workspaces = new WorkspaceService({ get: () => state, update: (patch) => { state = { ...state, ...patch }; } });
for (const root of roots.slice(0, 15)) assert.equal((await workspaces.open(root)).ok, true);
const attempts = await Promise.all([workspaces.open(roots[15]), workspaces.open(roots[16])]);
assert.equal(attempts[0].ok, true);
assert.equal(attempts[1].ok, false);
const limitMessage = /16.*(关闭|[Cc]lose)/;
assert.match(attempts[1].message, limitMessage);
assert.equal(workspaces.list().length, 16);

const alreadyOpen = workspaces.list()[0];
assert.equal((await workspaces.open({ path: alreadyOpen.path, name: 'Already open' })).activeWorkspaceId, alreadyOpen.id);
assert.equal(workspaces.active().name, 'Already open');
const closed = { id: 'closed-workspace', name: 'Closed workspace', path: roots[17], openedAt: 1 };
state = { ...state, closedWorkspaces: [closed] };
assert.match((await workspaces.open(closed.path)).message, limitMessage);
assert.deepEqual(state.closedWorkspaces, [closed]);

const home = createDirectory('fixture-home');
const recommendedRoot = path.join(home, 'Muster');
const homedir = mock.method(os, 'homedir', () => home);
try {
  const before = state;
  const denied = await workspaces.open({ path: recommendedRoot, ensureRecommendedRoot: true });
  assert.equal(denied.ok, false);
  assert.match(denied.message, limitMessage);
  assert.equal(fs.existsSync(recommendedRoot), false);
  assert.equal(state, before);

  assert.equal(workspaces.close(alreadyOpen.id).ok, true);
  assert.equal((await workspaces.open(closed.path)).activeWorkspaceId, closed.id);
  assert.equal(workspaces.list().length, 16);
  assert.equal(workspaces.close(closed.id).ok, true);
  assert.equal((await workspaces.open({ path: recommendedRoot, ensureRecommendedRoot: true })).ok, true);
  assert.ok(fs.statSync(recommendedRoot).isDirectory());
} finally {
  homedir.mock.restore();
}

const grandfathered = { id: 'legacy-extra', name: 'Legacy extra', path: roots[16], openedAt: 1 };
state = { ...state, workspaces: [...state.workspaces, grandfathered] };
assert.equal(workspaces.switchTo(grandfathered.id).ok, true);
assert.match((await workspaces.open(closed.path)).message, limitMessage);
assert.equal(workspaces.list().length, 17);
assert.equal(workspaces.close(grandfathered.id).ok, true);
assert.match((await workspaces.open(closed.path)).message, limitMessage);
console.log('workspace open limit: OK');
