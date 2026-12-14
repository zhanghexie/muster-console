/** Explicit local benchmark. No real mailboxes and no wall-time assertions. */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createTemporaryFixture } from '../helpers/temporary-fixture.mjs';
import { createSharedCompiler } from '../helpers/shared-compile.mjs';

await using fixture = createTemporaryFixture('mailbox-read-bench-');
const compile = createSharedCompiler(process.cwd(), fixture.path);
const load = name => import(pathToFileURL(compile(name)).href);
const store = await load('main/metaAgent/messageStore.ts');
store.setAgentMessagesUserDataDir(fixture.path);
fixture.defer(store.resetMessageStoreChainsForTest);
const { readMailbox } = await load('main/messages/read.ts');
const ctx = { workspaces: { list: () => [{ id: 'ws', path: fixture.path }] },
  sessions: { get: id => ({ id, name: id }), broadcastMessagesChanged() {} } };
const append = (from, to, text, ts) => store.appendAgentMessageToStore(fixture.path, 'ws',
  { from, to, text, ts, receipt: 'stored' });
const message = await append('parent', 'child', 'read me', 1);
const read = () => readMailbox(ctx, { messageId: message.id, mailboxWorkspaceId: 'ws' },
  { id: 'child', workspaceId: 'ws', hostView: false });
assert.equal((await read()).text, 'read me');
async function median(fn) {
  const samples = [];
  for (let i = 0; i < 13; i++) {
    const t = performance.now();
    await fn();
    if (i >= 2) samples.push(performance.now() - t);
  }
  return samples.sort((a,b) => a-b)[5].toFixed(3);
}
let count = 0;
for (const size of [0, 1000, 5000, 10000]) {
  while (count < size) await append('other-A', 'other-B', 'x'.repeat(160), ++count + 1);
  console.log({ unrelated: count, readMs: await median(read),
    ledgerMs: await median(() => store.readAgentMessageLedger(fixture.path, 'ws')),
    lookupMs: await median(() => store.readAgentMessageEntry('ws', message.id)) });
}
