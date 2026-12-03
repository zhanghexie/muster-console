import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'muster dev electron '));
assert.equal(path.dirname(fs.realpathSync(root)), temp);
const mobileEnvFile = '.env.muster-mobile.local';

function writeFixture(name, content) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function runDev(env = {}, script = 'dev.mjs') {
  const inherited = { ...process.env };
  for (const key of ['MUSTER_NO_SANDBOX', 'MUSTER_MOBILE_RENDEZVOUS_URL', 'MUSTER_MOBILE_RENDEZVOUS_KEY', 'MUSTER_MOBILE_STUN_URLS', 'TEST_MOBILE_UNRELATED']) {
    delete inherited[key];
  }
  return spawnSync(process.execPath, [`scripts/${script}`], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...inherited,
      ELECTRON_EXEC_PATH: '',
      ELECTRON_OVERRIDE_DIST_PATH: '',
      TEST_ELECTRON_BINARY: '',
      ...env
    }
  });
}

function assertMobileEnvironment(electron, { url = '', key = '', stun = '', noSandbox = false, ...overrides } = {}, expectedWarning) {
  const script = noSandbox ? 'dev-no-sandbox.mjs' : 'dev.mjs';
  const result = runDev({ ELECTRON_EXEC_PATH: electron, ...overrides }, script);
  assert.equal(result.status, 0, result.error ?? result.stderr);
  const fields = JSON.parse(result.stdout.split(/\r?\n/).find(line => line.startsWith('{')));
  assert.deepEqual(fields, {
    url,
    keyHash: key ? createHash('sha256').update(key).digest('hex') : '',
    stun,
    noSandbox,
    unrelated: ''
  });
  if (key) assert.ok(!`${result.stdout}\n${result.stderr}`.includes(key));
  if (expectedWarning) assert.match(result.stderr, expectedWarning);
}

try {
  writeFixture('scripts/free-dev-port.mjs', 'export const rendererDevPort = () => 5188; export const freeDevPorts = () => {};');
  for (const name of ['dev.mjs', 'dev-no-sandbox.mjs', 'run-electron-vite.mjs']) {
    fs.copyFileSync(new URL(`../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
  }
  writeFixture('src/main/runtime/builtins/registry.json', '{"runtimes":[]}');
  fs.mkdirSync(path.join(root, 'src/main/runtime/builtins/scripts'));

  // Use Electron's real entry point with an offline installer fixture.
  const electronDir = path.join(root, 'node_modules/electron');
  fs.mkdirSync(electronDir, { recursive: true });
  fs.copyFileSync(require.resolve('electron'), path.join(electronDir, 'index.js'));
  writeFixture('node_modules/electron/install.js', `
    const fs = require('node:fs');
    const path = require('node:path');
    const binary = process.env.TEST_ELECTRON_BINARY;
    if (!binary) {
      console.error('fixture download failed');
      process.exit(1);
    }
    const file = path.join(__dirname, 'dist', binary);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    fs.writeFileSync(path.join(__dirname, 'path.txt'), binary);
  `);
  writeFixture('node_modules/electron-vite/package.json', '{}');
  writeFixture('node_modules/electron-vite/bin/electron-vite.js', `
    const { createHash } = require('node:crypto');
    const fs = require('node:fs');
    const path = require('node:path');
    const electronDir = path.dirname(require.resolve('electron'));
    const pathFile = path.join(electronDir, 'path.txt');
    const electron = process.env.ELECTRON_EXEC_PATH || (fs.existsSync(pathFile)
      && path.join(electronDir, 'dist', fs.readFileSync(pathFile, 'utf8')));
    if (!electron || !fs.existsSync(electron)) throw new Error('Electron executable missing at Vite startup');
    console.log('Vite started with ' + electron);
    const key = process.env.MUSTER_MOBILE_RENDEZVOUS_KEY;
    console.log(JSON.stringify({
      url: process.env.MUSTER_MOBILE_RENDEZVOUS_URL ?? '',
      keyHash: key ? createHash('sha256').update(key).digest('hex') : '',
      stun: process.env.MUSTER_MOBILE_STUN_URLS ?? '',
      noSandbox: process.env.MUSTER_NO_SANDBOX === '1',
      unrelated: process.env.TEST_MOBILE_UNRELATED ?? ''
    }));
  `);

  const pathFile = path.join(electronDir, 'path.txt');
  for (const binary of ['electron.exe', 'Electron.app/Contents/MacOS/Electron', 'electron']) {
    const result = runDev({ TEST_ELECTRON_BINARY: binary });
    assert.equal(result.status, 0, result.error ?? result.stderr);
    assert.ok(result.stdout.includes(`Vite started with ${path.join(electronDir, 'dist', binary)}`));
    assert.equal(fs.readFileSync(pathFile, 'utf8'), binary);

    const warm = runDev();
    assert.equal(warm.status, 0, warm.error ?? warm.stderr);
    fs.unlinkSync(pathFile);
  }

  writeFixture('custom electron', '');
  const customPath = path.join(root, 'custom electron');
  const overridden = runDev({ ELECTRON_EXEC_PATH: customPath });
  assert.equal(overridden.status, 0, overridden.error ?? overridden.stderr);
  assert.ok(overridden.stdout.includes(`Vite started with ${customPath}`));
  assert.equal(fs.existsSync(pathFile), false);

  const url = 'https://signals.test.example';
  const key = 'fixture-mobile-key-with-no-production-access';
  const stun = 'stun:stun.test.example:3478';
  const config = `MUSTER_MOBILE_RENDEZVOUS_URL=${url}\nMUSTER_MOBILE_RENDEZVOUS_KEY=${key}\n`;
  assertMobileEnvironment(customPath);
  writeFixture(mobileEnvFile, `${config}MUSTER_MOBILE_STUN_URLS=${stun}\nTEST_MOBILE_UNRELATED=blocked\n`);
  assertMobileEnvironment(customPath, { url, key, stun });
  assertMobileEnvironment(customPath, { url, key, stun: 'stun:override.test.example:3478', MUSTER_MOBILE_STUN_URLS: 'stun:override.test.example:3478' });
  const explicitUrl = 'https://override.test.example';
  const explicitKey = 'fixture-override-key-with-no-production-access';
  assertMobileEnvironment(customPath, { url: explicitUrl, key: explicitKey, MUSTER_MOBILE_RENDEZVOUS_URL: explicitUrl, MUSTER_MOBILE_RENDEZVOUS_KEY: explicitKey });
  assertMobileEnvironment(customPath, { url: explicitUrl, MUSTER_MOBILE_RENDEZVOUS_URL: explicitUrl });
  assertMobileEnvironment(customPath, { key: explicitKey, MUSTER_MOBILE_RENDEZVOUS_KEY: explicitKey });
  assertMobileEnvironment(customPath, { MUSTER_MOBILE_RENDEZVOUS_URL: '' });
  assertMobileEnvironment(customPath, { url, key, stun, noSandbox: true });
  writeFixture(mobileEnvFile, `MUSTER_MOBILE_RENDEZVOUS_KEY=${key}\n`);
  assertMobileEnvironment(customPath, {}, /缺少公网信令地址或密钥/);

  const failed = runDev();
  assert.equal(failed.status, 1, failed.error ?? failed.stderr);
  assert.match(failed.stderr, /fixture download failed/);
  assert.doesNotMatch(failed.stdout, /Vite started/);
  console.log('dev-electron-bootstrap: passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
