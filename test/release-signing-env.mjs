import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..');
const script = path.join(repo, 'scripts', 'verify-release-signing-env.mjs');
const releaseEnv = {
  ...process.env,
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF: 'refs/heads/main',
  RUNNER_OS: 'Windows'
};
delete releaseEnv.GITHUB_ENV;
for (const name of ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD',
  'MAC_SELF_SIGNED_SHA1', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) delete releaseEnv[name];
const missing = spawnSync(process.execPath, [script, '--prepare'], { cwd: repo, env: releaseEnv, encoding: 'utf8' });
assert.notEqual(missing.status, 0);
assert.match(`${missing.stdout}\n${missing.stderr}`, /WIN_CSC_LINK/);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-signing-env-'));
try {
  const githubEnv = path.join(temp, 'github-env');
  execFileSync(process.execPath, [script, '--prepare'], {
    cwd: repo,
    env: { ...releaseEnv, WIN_CSC_LINK: 'certificate.p12', WIN_CSC_KEY_PASSWORD: 'password', GITHUB_ENV: githubEnv },
    stdio: 'pipe'
  });
  assert.equal(fs.readFileSync(githubEnv, 'utf8'), 'CSC_LINK=certificate.p12\nCSC_KEY_PASSWORD=password\n');

  const macEnv = {
    ...releaseEnv, RUNNER_OS: 'macOS', MAC_CSC_LINK: 'mac-cert.p12', MAC_CSC_KEY_PASSWORD: 'fixture-password'
  };
  function validate(env) {
    return spawnSync(process.execPath, [script, '--prepare'], { cwd: repo, env, encoding: 'utf8' });
  }
  const selfSigned = { ...macEnv, MAC_SIGNING_MODE: 'self-signed' };
  assert.match(validate(selfSigned).stderr, /Missing settings: MAC_SELF_SIGNED_SHA1/);
  assert.match(validate({ ...selfSigned, MAC_SELF_SIGNED_SHA1: 'malformed' }).stderr, /40-digit/);
  const macGithubEnv = path.join(temp, 'mac-github-env');
  const fingerprint = 'a'.repeat(40);
  const mac = validate({ ...selfSigned, MAC_SELF_SIGNED_SHA1: fingerprint, GITHUB_ENV: macGithubEnv });
  assert.equal(mac.status, 0, mac.stderr);
  assert.equal(fs.readFileSync(macGithubEnv, 'utf8'),
    `CSC_LINK=mac-cert.p12\nCSC_KEY_PASSWORD=fixture-password\nMUSTER_MAC_SELF_SIGNED_SHA1=${fingerprint.toUpperCase()}\n`);
  const apple = { ...macEnv, MAC_SIGNING_MODE: 'developer-id', GITHUB_ENV: path.join(temp, 'apple-github-env') };
  assert.match(validate(apple).stderr, /APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID/);
  assert.equal(validate({ ...apple, APPLE_ID: 'fixture', APPLE_APP_SPECIFIC_PASSWORD: 'fixture', APPLE_TEAM_ID: 'fixture' }).status, 0);
  assert.equal(fs.readFileSync(apple.GITHUB_ENV, 'utf8'), 'CSC_LINK=mac-cert.p12\nCSC_KEY_PASSWORD=fixture-password\n');
  assert.equal(validate({ ...selfSigned, RUNNER_OS: 'Linux' }).status, 0, 'the macOS credentials are platform-specific');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log('release-signing-env: ok');
