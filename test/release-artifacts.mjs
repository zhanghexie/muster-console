import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import updater from 'electron-updater';
import { parse, stringify } from 'yaml';

const root = process.cwd();
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const script = path.join(root, 'scripts', 'verify-release-artifacts.mjs');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-artifacts-'));

try {
  fs.writeFileSync(path.join(temp, `MetaAgent-${version}-Setup.exe`), 'windows');
  fs.writeFileSync(path.join(temp, `muster_${version}_x64.deb`), 'linux');
  execFileSync(process.execPath, [script, temp], { cwd: root, stdio: 'pipe' });
  const manifest = JSON.parse(fs.readFileSync(path.join(temp, 'release-manifest.json'), 'utf8'));
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.artifacts.map(item => item.file), [`MetaAgent-${version}-Setup.exe`, `muster_${version}_x64.deb`]);

  const invalid = path.join(temp, 'invalid');
  fs.mkdirSync(invalid);
  fs.writeFileSync(path.join(invalid, 'Muster-Setup.exe'), 'missing-version');
  assert.throws(() => execFileSync(process.execPath, [script, invalid], { cwd: root, stdio: 'pipe' }), /missing package version/);

  const matrix = path.join(temp, 'matrix');
  function stage(target, channel, assets, differential) {
    const dir = path.join(matrix, target);
    fs.mkdirSync(dir, { recursive: true });
    const files = assets.map(ext => {
      const url = `Muster-${version}-${target}.${ext}`;
      const contents = Buffer.from(url);
      fs.writeFileSync(path.join(dir, url), contents);
      if (ext === differential) fs.writeFileSync(path.join(dir, `${url}.blockmap`), 'blocks');
      return { url, size: contents.length, sha512: createHash('sha512').update(contents).digest('base64') };
    });
    const manifestPath = path.join(dir, channel);
    fs.writeFileSync(manifestPath, stringify({ version, files }));
    return { dir, files, manifestPath };
  }
  stage('windows', 'latest.yml', ['exe'], 'exe');
  const intel = stage('macos-x64', 'latest-mac.yml', ['dmg', 'zip'], 'zip');
  const apple = stage('macos-arm64', 'latest-mac.yml', ['dmg', 'zip'], 'zip');
  const linux = stage('linux', 'latest-linux.yml', ['AppImage', 'deb']);
  const verifyMatrix = (...options) => execFileSync(process.execPath, [script, matrix, '--matrix', ...options], { cwd: root, stdio: 'pipe' });
  const bundle = path.join(temp, 'public-assets');
  fs.writeFileSync(path.join(linux.dir, 'internal.log'), 'build diagnostics');
  verifyMatrix('--bundle', bundle);
  const mac = parse(fs.readFileSync(path.join(matrix, 'latest-mac.yml'), 'utf8'));
  assert.deepEqual(mac.files, [...intel.files, ...apple.files]);
  assert.equal(mac.path, intel.files.find(file => file.url.endsWith('.zip')).url);
  const resolved = mac.files.map(info => ({ info, url: new URL(info.url, 'https://example.invalid/') }));
  for (const [isArm64, build] of [[false, intel], [true, apple]]) {
    const files = updater.MacUpdater.filterFilesForArch(resolved, isArm64);
    assert.deepEqual(files.filter(file => file.url.pathname.endsWith('.zip')).map(file => file.info),
      build.files.filter(file => file.url.endsWith('.zip')));
  }
  assert.deepEqual(parse(fs.readFileSync(path.join(matrix, 'latest-linux.yml'), 'utf8')).files, linux.files);
  const release = JSON.parse(fs.readFileSync(path.join(matrix, 'release-manifest.json'), 'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(bundle, 'release-manifest.json'), 'utf8')), release);
  for (const asset of release.artifacts) {
    assert.deepEqual(fs.readFileSync(path.join(bundle, asset.file)), fs.readFileSync(path.join(matrix, asset.file)));
  }
  assert.equal(fs.existsSync(path.join(bundle, 'linux', 'internal.log')), false);
  assert.equal(fs.existsSync(path.join(bundle, 'macos-arm64', 'latest-mac.yml')), false);
  assert.ok(release.artifacts.some(file => file.file === 'latest-mac.yml'));
  assert.ok(release.artifacts.some(file => file.file.endsWith('macos-arm64.zip.blockmap')));

  const appleZip = apple.files.find(file => file.url.endsWith('.zip'));
  const blockmap = path.join(apple.dir, `${appleZip.url}.blockmap`);
  fs.rmSync(blockmap);
  assert.throws(verifyMatrix, /ENOENT.*blockmap/);
  fs.writeFileSync(blockmap, 'blocks');
  fs.writeFileSync(path.join(apple.dir, appleZip.url), Buffer.alloc(appleZip.size));
  assert.throws(verifyMatrix, /does not match the size or SHA-512/);
  fs.writeFileSync(apple.manifestPath, stringify({ version, files: [intel.files[1]] }));
  assert.throws(verifyMatrix, /unexpected or duplicate asset/);
  console.log('release-artifacts: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
