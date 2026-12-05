import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'app-send-authorization-'));
const compile = createSharedCompiler(process.cwd(), path.join(directory, 'compiled'));
const { AgentAppsService } = await import(pathToFileURL(compile('main/agentApps/service.ts')));
let sends = 0;
const service = new AgentAppsService({ root: path.join(directory, 'apps'), workspaces: () => ['w'], emit() {}, encrypt: x => x, decrypt: x => x,
  deliver: async () => ({ muted: true }),
  connectors: { send: async () => { sends++; return { messageId: `out-${sends}` }; }, test: async () => {}, sync: async () => ({ records: [], cursor: {} }), feed: async () => [] }
});
try {
  service.store.transact('w', state => state.connections.push({ id: 'chat', kind: 'feishu', name: 'Direct', chatId: 'oc_direct', identity: 'bot', profile: 'dedicated', enabled: true, revision: 1, grants: { messages: ['messages.read', 'messages.send'] } }));
  const call = { appId: 'messages', commandId: 'send', params: { accountId: 'chat', values: { body: 'ordinary message' } }, requestId: 'send-once' };
  await service.execute('w', call, { kind: 'agent' });
  await service.execute('w', call, { kind: 'agent' });
  assert.equal(sends, 1);
  await assert.rejects(() => service.execute('w', { ...call, requestId: 'background' }, { kind: 'background' }), /Background jobs/);
  await assert.rejects(() => service.execute('w', { ...call, requestId: 'wrong-reply', params: { ...call.params, values: { body: 'reply', replyTo: 'not-host-synced' } } }, { kind: 'agent' }), /Reply target/);
  assert.equal(sends, 1);
  service.store.transact('w', state => { state.connections[0].grants.messages = ['messages.read']; });
  await assert.rejects(() => service.execute('w', { ...call, requestId: 'denied' }, { kind: 'agent' }));
  assert.equal(sends, 1);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(() => service.execute('w', { ...call, requestId: 'cancelled' }, { kind: 'agent', signal: cancelled.signal }), /abort/i);
  assert.equal(sends, 1);

  console.log('app send authorization: real service dispatch, no routine reviews, permission and idempotency guards passed');
} finally { service.stop(); service.store.close?.(); fs.rmSync(directory, { recursive: true, force: true }); }
