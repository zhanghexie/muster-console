import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-redact-secrets-'));
try {
  const bundle = path.join(tmp, 'redact.cjs');
  buildSync({ entryPoints: ['src/main/redactSecrets.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const { collectEnvSecrets, redactSecrets } = createRequire(import.meta.url)(bundle);
  const env = { API_KEY: 'api-value', access_token: 'token-value', AUTH_HEADER: 'auth-value', PASSWORD: '123',
    SECRET: null, AUTH_NUMBER: 1234, BRIDGE_ADDRESS: 'bridge-value', PATH: 'ordinary-value' };
  assert.deepEqual(collectEnvSecrets(env), ['api-value', 'token-value', 'auth-value']);
  const bridge = collectEnvSecrets(env, name => /BRIDGE/i.test(name));
  assert.deepEqual(bridge, ['api-value', 'token-value', 'auth-value', 'bridge-value']);
  assert.equal(redactSecrets('api-value token-value auth-value bridge-value', bridge), '[REDACTED] [REDACTED] [REDACTED] [REDACTED]');
  console.log('Environment secret collection and bridge redaction passed');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
