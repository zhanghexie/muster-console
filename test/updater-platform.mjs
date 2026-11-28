import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-updater-platform-'));
try {
  const compile = createSharedCompiler(process.cwd(), temp);
  const { selectUpdateTarget } = await import(pathToFileURL(compile('main/updater/target.ts')).href);
  const { replaceAppImage, readDebUpdateVersion, verifyDebInstalled } = await import(
    pathToFileURL(compile('main/updater/linuxInstall.ts')).href
  );
  const choose = (platform, options = {}) => selectUpdateTarget({ platform, packaged: true, dev: false, ...options });
  assert.equal(choose('win32'), 'nsis');
  assert.equal(choose('darwin'), 'mac');
  assert.equal(choose('darwin', { packaged: false }), null);
  assert.equal(choose('win32', { packaged: false, dev: true }), 'nsis');
  assert.equal(choose('linux', { packageType: 'deb\n' }), 'deb');
  assert.equal(choose('linux', { appImage: '/tmp/Current.AppImage', packageType: 'deb' }), 'appimage');
  assert.equal(choose('linux', { appImage: 'relative.AppImage' }), null);
  assert.equal(choose('linux', { packageType: 'rpm' }), null);
  assert.equal(choose('linux'), null, 'unpacked Linux launch must not try to install a package');

  if (process.platform !== 'win32') {
    const installed = path.join(temp, 'Muster.AppImage');
    const downloaded = path.join(temp, 'downloaded.AppImage');
    fs.writeFileSync(installed, 'working version', { mode: 0o755 });
    assert.throws(() => replaceAppImage(installed, downloaded), /ENOENT/);
    assert.equal(fs.readFileSync(installed, 'utf8'), 'working version');
    assert.ok(!fs.readdirSync(temp).some(name => name.startsWith('.muster-update-')));
    fs.writeFileSync(downloaded, 'new version');
    const replaced = replaceAppImage(installed, downloaded);
    assert.equal(replaced, fs.realpathSync(installed));
    assert.equal(fs.readFileSync(installed, 'utf8'), 'new version');
    assert.equal(fs.statSync(installed).mode & 0o777, 0o755);
    assert.equal(fs.readFileSync(downloaded, 'utf8'), 'new version', 'leave the verified cache entry usable');
  }

  const expected = readDebUpdateVersion('/tmp/new version.deb', '1.0.1', (command, args) => {
    assert.equal(command, '/usr/bin/dpkg-deb');
    assert.deepEqual(args, ['--field', '/tmp/new version.deb', 'Package', 'Version']);
    return 'Package: muster-console\nVersion: 1.0.1-1\n';
  });
  assert.equal(expected, '1.0.1-1');
  assert.throws(() => readDebUpdateVersion('/tmp/other.deb', '1.0.1', () => 'Package: another-app\nVersion: 1.0.1\n'), /does not identify/);
  assert.throws(() => readDebUpdateVersion('/tmp/old.deb', '1.0.1', () => 'Package: muster-console\nVersion: 1.0.0\n'), /does not match/);
  assert.equal(readDebUpdateVersion('/tmp/pre.deb', '1.0.1-beta.1', () =>
    'Package: muster-console\nVersion: 1.0.1~beta.1-2\n'), '1.0.1~beta.1-2');
  verifyDebInstalled(expected, (command, args) => {
    assert.equal(command, '/usr/bin/dpkg-query');
    assert.deepEqual(args, ['--show', '--showformat=${db:Status-Status}\n${Version}', 'muster-console']);
    return 'installed\n1.0.1-1';
  });
  assert.throws(() => verifyDebInstalled(expected, () => 'installed\n1.0.0'), /did not install/);
  assert.throws(() => verifyDebInstalled(expected, () => 'unpacked\n1.0.1-1'), /did not install/);
  console.log('updater-platform: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
