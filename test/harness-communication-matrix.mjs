/** Host interoperability. Real tool handlers, journal and SQLite. GUI and native I/O are simulated. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

await using fixture = createTemporaryFixture('harness-communication-');
const dir = fixture.path;
const compile = createSharedCompiler(process.cwd(), dir);
const load = name => import(pathToFileURL(compile(name)).href);
const { sessionsHost } = await load('main/capabilities/hosts/sessions.ts');
const { mailboxHost } = await load('main/capabilities/hosts/mailbox.ts');
const { ACTOR_SESSION_ID_ARG } = await load('main/capabilities/hosts/actors.ts');
const { attachMailboxWakes, flushMailboxWake } = await load('main/messages/wake.ts');
const { GUI_COMMUNICATION, harnessCommunication } = await load('shared/harnessCommunication.ts');
const store = await load('main/metaAgent/messageStore.ts');
store.setAgentMessagesUserDataDir(dir);
fixture.defer(store.resetMessageStoreChainsForTest);
const { runtimes } = JSON.parse(fs.readFileSync('src/main/runtime/builtins/registry.json', 'utf8'));
const guiIds = runtimes.filter(r => r.surface === 'chat').map(r => r.id);
assert.deepEqual(Object.keys(GUI_COMMUNICATION).sort(), guiIds.sort());
for (const runtime of runtimes) {
  const gui = runtime.surface === 'chat';
  const profile = harnessCommunication(gui ? 'gui' : 'cli', runtime.id, runtime);
  assert.ok(profile.bridge && profile.wake && profile.interrupt);
  if (!gui) assert.equal(profile.resume, runtime.terminalResume ?? 'none');
}
assert.equal(harnessCommunication('gui','unknown').bridge,'unknown');
assert.equal(harnessCommunication('cli','custom',{manifest:{terminal:{command:'custom'}}}).mail,'unknown');

const sessions = new Map(), bindings = new Map(), calls = [];
const workspaces = ['alpha','beta'].map(id => ({ id, path:dir }));
const ctx = {
  config: { get: () => ({}) }, workspaces: { list: () => workspaces },
  sessions: { get: id => sessions.get(id), peek: id => sessions.get(id),
    isChatRuntime: id => guiIds.includes(id), onLifecycle: () => () => {},
    getCliWorkspaceContext: id => bindings.get(id), broadcastMessagesChanged() {} },
  agentSessions: {
    isOpen: () => true, isBusy: id => sessions.get(id).lifecycle === 'working',
    async send(id, text, _images, opts) {
      assert.ok(opts.host && opts.requireIdle && opts.mailbox.stillNeeded());
      assert.match(text,/host\.mail\.read/);
      calls.push(id);
      return { ok:true };
    }
  },
  pty: { write() { throw Error('unexpected terminal fallback'); } }
};
const owner = attachMailboxWakes(ctx);
fixture.defer(async () => { owner(); await owner.drain(); });
function endpoint(runtime, workspaceId, id) {
  const session = { id, name:id, runtime, workspaceId, externalSessionId:'native-'+id, lifecycle:'idle', cwd:dir };
  sessions.set(id, session);
  if (!guiIds.includes(runtime)) bindings.set(id, {
    async receiveMessage(input) {
      assert.equal(input.sessionId, session.externalSessionId);
      assert.equal(input.hostSessionId, id);
      assert.ok(input.idleOnly && input.isCurrent());
      calls.push(id);
      return { status:'accepted', method:'sent' };
    }
  });
  return { id, session,
    send: args => sessionsHost['sessions.message'](ctx,{...args,[ACTOR_SESSION_ID_ARG]:id}),
    read: (args={},signal) => mailboxHost['sessions.readMessages'](ctx,{...args,[ACTOR_SESSION_ID_ARG]:id},{signal}),
    flush: () => flushMailboxWake(ctx,id,workspaceId)
  };
}

const pairs = [...guiIds.filter(id => id !== 'pi').map(id => ['pi',id]),
  ['claude','codex-gui'],['acp','codex'],['opencode','pi'],['codex','opencode']];
for (const [index,[left,right]] of pairs.entries()) {
  const a = endpoint(left,'alpha','a'+index), b = endpoint(right,'beta','b'+index);
  const other = endpoint('pi','beta','other'+index);
  const text = '交接🧭'.repeat(1500);
  const input = { to:b.id, kind:'ask', text, idempotencyKey:'request' };
  b.session.lifecycle = 'working';
  const [first,retry] = await Promise.all([a.send(input),a.send(input)]);
  assert.equal(first.messageId,retry.messageId);
  assert.equal(first.mailboxWorkspaceId,'beta');
  await b.flush();
  assert.equal(calls.includes(b.id),false);
  await assert.rejects(other.read({messageId:first.messageId}),/不属于/);
  await assert.rejects(other.send({to:b.id,text:'stop',interrupt:true}),/直接子/);
  b.session.lifecycle='idle';
  await b.flush();
  assert.equal(calls.filter(id=>id===b.id).length,1);
  const preview = await a.read({box:'sent'});
  assert.equal(preview.messages[0].deliveryState,'notified');
  await assert.rejects(b.read({},AbortSignal.abort()),/取消/);
  let page = await b.read({length:2000});
  const cursor = page.nextCursor;
  assert.equal(page.hasMore,true);
  await assert.rejects(other.read({cursor}),/游标/);
  store.resetMessageStoreChainsForTest();
  let received = page.messages[0].text;
  for (let n=0;page.hasMore && n<10;n++) {
    page = await b.read({cursor:page.nextCursor,length:2000});
    received += page.messages[0].text;
  }
  assert.equal(received,text);
  assert.equal(page.hasMore,false);
  const receipt = await a.read({messageId:first.messageId});
  assert.equal(receipt.deliveryState,'read');
  assert.equal(receipt.processingReceipt,undefined);
  const reply = await b.send({to:a.id,kind:'handoff',replyTo:first.messageId,text:'done'});
  await a.flush();
  const result = (await a.read()).messages[0];
  assert.equal(result.replyTo,first.messageId);
  assert.equal(result.text,'done');
  const original = (await a.read({box:'sent'})).messages[0];
  assert.equal(original.processingReceipt.messageId,reply.messageId);
  assert.equal(original.processingReceipt.kind,'handoff');
  assert.equal(original.processingReceipt.workspaceId,'alpha');
  assert.equal(calls.filter(id=>id===a.id).length,1);
}
console.log('harness communication: %d simulated endpoint pairs, %d declared runtime entries',pairs.length,runtimes.length);
