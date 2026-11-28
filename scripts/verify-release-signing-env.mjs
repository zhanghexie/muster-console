import process from 'node:process';
import { readSelfSignedFingerprint } from './build-mac.mjs';

const releaseBuild = (process.env.GITHUB_EVENT_NAME === 'push' || process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') && process.env.GITHUB_REF === 'refs/heads/main';
if (!releaseBuild) process.exit(0);

const platform = process.env.RUNNER_OS;
const mode = process.env.MAC_SIGNING_MODE || 'developer-id';
const selfSigned = platform === 'macOS' && mode === 'self-signed';
if (platform === 'macOS' && !['self-signed', 'developer-id'].includes(mode)) {
  throw new Error('MAC_SIGNING_MODE must be self-signed or developer-id.');
}
const sources = {
  Windows: { CSC_LINK: 'WIN_CSC_LINK', CSC_KEY_PASSWORD: 'WIN_CSC_KEY_PASSWORD' },
  macOS: { CSC_LINK: 'MAC_CSC_LINK', CSC_KEY_PASSWORD: 'MAC_CSC_KEY_PASSWORD' }
}[platform] ?? {};
const required = Object.values(sources);
if (platform === 'macOS') {
  required.push(...(selfSigned
    ? ['MAC_SELF_SIGNED_SHA1']
    : ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']));
}
const missing = required.filter(name => !process.env[name]?.trim());
if (missing.length) throw new Error(`Protected release signing is unavailable. Missing settings: ${missing.join(', ')}`);
const fingerprint = selfSigned
  ? readSelfSignedFingerprint({ MUSTER_MAC_SELF_SIGNED_SHA1: process.env.MAC_SELF_SIGNED_SHA1 })
  : undefined;

if (process.env.GITHUB_ENV) {
  const fs = await import('node:fs/promises');
  const lines = Object.entries(sources).map(([target, name]) => {
    const value = process.env[name];
    if (/[\r\n]/.test(value)) throw new Error(`${name} must be a single-line value.`);
    return `${target}=${value}`;
  });
  if (fingerprint) lines.push(`MUSTER_MAC_SELF_SIGNED_SHA1=${fingerprint}`);
  if (lines.length) await fs.appendFile(process.env.GITHUB_ENV, `${lines.join('\n')}\n`, 'utf8');
}
