import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

await using workspace = createTemporaryFixture('fixture-test-');
const options = { workspaceRoot: workspace.path };
const create = prefix => createTemporaryFixture(prefix, options);
const fixture = create('fixture-close-');
const database = new DatabaseSync(path.join(fixture.path, 'handle.sqlite'));
database.exec('PRAGMA journal_mode=WAL; CREATE TABLE sample (value TEXT)');
fixture.defer(() => database.close());
const watcher = fs.watch(fixture.path, () => {});
const watcherClosed = once(watcher, 'close');
fixture.defer(async () => {
  watcher.close();
  await watcherClosed;
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM sample').get().n, 0, 'watch stops before the dependent store closes');
});
await fixture[Symbol.asyncDispose]();
assert.equal(database.isOpen, false);
assert.equal(fs.existsSync(fixture.path), false);

if (process.platform === 'win32') {
  const retry = create('fixture-retry-');
  const held = new DatabaseSync(path.join(retry.path, 'locked.sqlite'));
  held.exec('CREATE TABLE sample (value TEXT)');
  const released = delay(100).then(() => held.close());
  try { await retry[Symbol.asyncDispose](); }
  finally { await released; }
  assert.equal(fs.existsSync(retry.path), false, 'asynchronous retry must let the temporary lock release');
}

const errors = create('fixture-errors-');
const permissionError = Object.assign(new Error('fixture still locked'), { code: 'EPERM' });
const assertionError = new Error('fixture assertion failed');
const realRemove = fs.promises.rm;
fs.promises.rm = async (directory, options) => {
  if (directory === errors.path) throw permissionError;
  return realRemove(directory, options);
};
try {
  await assert.rejects(async () => {
    await using scope = errors;
    throw assertionError;
  }, error => error instanceof SuppressedError && error.error === permissionError && error.suppressed === assertionError);
  assert.equal(fs.existsSync(errors.path), true, 'a persistent removal failure is not successful cleanup');
} finally { fs.promises.rm = realRemove; }

const replacement = create('fixture-replacement-');
fs.rmdirSync(replacement.path);
const outside = path.join(workspace.path, 'outside');
fs.mkdirSync(outside);
const sentinel = path.join(outside, 'preserve.txt');
fs.writeFileSync(sentinel, 'preserve');
fs.symlinkSync(outside, replacement.path, process.platform === 'win32' ? 'junction' : 'dir');
await assert.rejects(replacement[Symbol.asyncDispose](), /directory was replaced/);
assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve');
console.log('temporary-fixture: closes real resources, bounded removal, truthful errors and path containment passed');
