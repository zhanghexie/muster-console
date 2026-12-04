import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-snapshot-'));
try {
  const compile = createSharedCompiler(repo, path.join(temp, 'compiled'));
  const { captureExtensionPackage, captureExtensionPackageAsync, fingerprintExtensionSnapshot, fingerprintExtensionSnapshotAsync, writeExtensionPackageDirectory } = await import(pathToFileURL(compile('main/extensions/extensionPackageSnapshot.ts')));
  const dir = path.join(temp, 'source');
  fs.mkdirSync(path.join(dir, 'assets', 'empty'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'extension.json'), JSON.stringify({ id: 'demo', name: 'Demo', scope: 'global' }));
  fs.writeFileSync(path.join(dir, 'background.mjs'), 'throw new Error("capture must not execute code")');
  fs.writeFileSync(path.join(dir, 'assets', 'image.bin'), Buffer.from([0, 1, 2]));
  fs.writeFileSync(path.join(dir, 'data', 'old.txt'), 'preserve private data');
  const first = captureExtensionPackage(dir);
  assert.deepEqual(await captureExtensionPackageAsync(dir), first, 'async capture preserves the full package fingerprint and bytes');
  assert.match(first.fingerprint, /^package-extension:[a-f0-9]{64}$/);
  assert.deepEqual(first.excluded, ['data']);
  assert.ok(first.directories.includes('assets/empty'));
  assert.equal(first.files.some(file => file.path.startsWith('data/')), false);
  assert.equal(fingerprintExtensionSnapshot(first), first.fingerprint);
  assert.equal(await fingerprintExtensionSnapshotAsync(first), first.fingerprint);
  const large = { directories: ['nested'], files: [{ path: 'nested/large.bin', bytes: Buffer.alloc(16 * 1024 * 1024, 42), executable: false }] };
  let yielded = false;
  const hashing = fingerprintExtensionSnapshotAsync(large);
  setImmediate(() => { yielded = true; });
  assert.equal(await hashing, fingerprintExtensionSnapshot(large), 'chunked hashing preserves the exact fingerprint');
  assert.equal(yielded, true, 'large package hashing yields to other event-loop work');
  fs.writeFileSync(path.join(dir, 'data', 'old.txt'), 'private data changed');
  assert.equal(captureExtensionPackage(dir).fingerprint, first.fingerprint);
  fs.writeFileSync(path.join(dir, 'background.mjs'), 'export const changed = true;');
  assert.notEqual(captureExtensionPackage(dir).fingerprint, first.fingerprint);

  const altered = { ...first, files: first.files.map(file => ({ ...file, bytes: Buffer.from(file.bytes) })) };
  altered.files[0].bytes[0] ^= 1;
  assert.throws(() => writeExtensionPackageDirectory(path.join(temp, 'altered'), altered), /modified/);
  assert.throws(() => fingerprintExtensionSnapshot({ directories: [], files: [{ path: '../escape', bytes: Buffer.from('x'), executable: false }] }), /Invalid extension package path/);
  assert.throws(() => fingerprintExtensionSnapshot({ directories: ['A'], files: [{ path: 'a', bytes: Buffer.from('x'), executable: false }] }), /Duplicate extension package path/);

  const linked = path.join(dir, 'linked');
  try {
    fs.symlinkSync(path.join(dir, 'assets'), linked, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => captureExtensionPackage(dir), /symbolic link/);
    await assert.rejects(captureExtensionPackageAsync(dir), /symbolic link/);
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
    console.log('symlink test skipped: creating links is unavailable');
  }
  console.log('extensions-package-snapshot: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
