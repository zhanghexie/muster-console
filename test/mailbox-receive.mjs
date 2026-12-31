/** Active receive over ordinary tools: budgets, durable cursors and cancellation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after, afterEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mailbox-receive-'));
const compile=createSharedCompiler(root,tmp);
const load=rel=>import(pathToFileURL(compile(rel)).href);
const store=await load('main/metaAgent/messageStore.ts');
const {readMailbox}=await load('main/messages/read.ts');
const {deliverAgentMessage}=await load('main/messages/deliver.ts');
const {attachMailboxWakes}=await load('main/messages/wake.ts');
const {runAsAgentWorkspace,runAsSchedulerTool}=await load('main/agent/agentScope.ts');
const {runWithDeliveryOrigin}=await load('main/agent/orchestrator/deliveryOrigin.ts');
const {runWithToolInvocation}=await load('main/runtimeKernel/toolInvocation.ts');
let seq=0;
const disposers=[];
afterEach(()=>{for(const off of disposers.splice(0))off();});
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
function world(){
  const dir=path.join(tmp,`w${++seq}`);fs.mkdirSync(dir);store.setAgentMessagesUserDataDir(dir);
  const people=new Map(['a','b','c'].map(id=>[id,{id,name:id,runtime:'pi',workspaceId:'ws',createdAt:1,lifecycle:'working'}]));
  const hooks={lifecycle:new Set(),phase:new Set(),removed:new Set(),scheduler:new Set()};
  const hook=key=>fn=>{hooks[key].add(fn);return()=>hooks[key].delete(fn);};
  const replies=new Map();let busy=true;
  const ctx={sessions:{get:id=>people.get(id),peek:id=>people.get(id),isChatRuntime:()=>true,broadcastMessagesChanged(){},
    onLifecycle:hook('lifecycle'),onPhaseFlip:hook('phase'),onSessionRemoved:hook('removed')},
    workspaces:{list:()=>[{id:'ws',path:dir},{id:'other',path:dir}]},resolveBubbleWorkspaceId:()=> 'ws',
    agentSessions:{isOpen:()=>true,isBusy:id=>id==='b'||busy,observe:id=>({busy,retry:null,updatedAt:1,lastReply:replies.get(id)??null})},
    orchestrator:{isBusy:()=>busy,onEvent:hook('scheduler'),observe:()=>({busy,createdAt:1,updatedAt:1,lastReply:replies.get('scheduler')??null})}};
  disposers.push(attachMailboxWakes(ctx));
  const actor=id=>({id,hostView:false,workspaceId:'ws'});
  const read=(args={},signal,id='b')=>readMailbox(ctx,args,actor(id),signal);
  const send=(text,extra={})=>deliverAgentMessage(ctx,{from:'a',to:'b',text,workspaceId:'ws',...extra});
  const ledger=(ws='ws')=>store.readAgentMessageLedger(dir,ws);
  const finish=(id,status='completed')=>{busy=false;const s=people.get(id);if(s)s.lifecycle='idle';
    replies.set(id,{messageId:`reply-${id}`,status,finishedAt:Date.now(),text:'final',createdAt:1,totalChars:5,truncated:false});
    for(const fn of hooks.lifecycle)fn(s,'working','idle');};
  return {ctx,dir,people,hooks,replies,read,send,ledger,finish,busy:value=>busy=value};
}

test('existing mail returns immediately; bulk reads only returned recipient bodies within total budget',async()=>{
  const w=world();await w.send('first');await w.send('second');await w.send('third');
  const start=Date.now();const r=await w.read({includeBody:true,unreadOnly:true,limit:2,maxChars:4000});
  assert.ok(Date.now()-start<1000);assert.equal(r.reason,'mail');assert.deepEqual(r.messages.map(m=>m.text),['first','second']);
  assert.match(r.note, /host\.sessions\.observe/);
  assert.equal(r.hasMore, true);
  assert.ok(JSON.stringify(r).length<=4000);assert.deepEqual(w.ledger().messages.map(m=>m.read),[true,true,false]);
  const next=await w.read({includeBody:true,cursor:r.nextCursor});assert.deepEqual(next.messages.map(m=>m.text),['third']);
  assert.equal(next.hasMore, false);
  assert.equal(w.ledger().messages[2].read,true);
});

test('one new message ends the batch while preserving a checkpoint for later arrivals', async () => {
  const w = world();
  await w.send('only unread message');

  const page = await w.read();
  assert.deepEqual(page.messages.map(message => message.text), ['only unread message']);
  assert.equal(page.hasMore, false);
  assert.ok(page.nextCursor);

  const empty = await w.read({ cursor: page.nextCursor });
  assert.equal(empty.reason, 'empty');
  assert.equal(empty.hasMore, false);
  assert.deepEqual(empty.messages, []);
  assert.equal(empty.nextCursor, page.nextCursor);

  await w.send('arrived later');
  const resumed = await w.read({ cursor: empty.nextCursor });
  assert.deepEqual(resumed.messages.map(message => message.text), ['arrived later']);
  assert.equal(resumed.hasMore, false);
});

test('a single letter with an unread body tail has a next page after its read receipt', async () => {
  const w = world();
  await w.send('onetwo');

  const first = await w.read({ length: 3 });
  assert.equal(first.messages[0].text, 'one');
  assert.equal(first.unread, 0);
  assert.equal(first.hasMore, true);

  const last = await w.read({ cursor: first.nextCursor, length: 3 });
  assert.equal(last.messages[0].text, 'two');
  assert.equal(last.hasMore, false);
});

test('sent body continuation leaves both inbox receipts and the inbox cursor intact', async () => {
  const w = world();
  await w.send('inbox first', { from: 'b', to: 'a' });
  await w.send('inbox next', { from: 'b', to: 'a' });
  await w.send('sent body with a continuation');
  const inboxPage = await w.read({ box: 'inbox', limit: 1 }, undefined, 'a');
  assert.equal(inboxPage.messages[0].text, 'inbox first');
  assert.equal(inboxPage.unread, 1);

  const sentPage = await w.read({ box: 'sent', includeBody: true, length: 9 }, undefined, 'a');
  assert.equal(sentPage.box, 'sent');
  assert.deepEqual(sentPage.messages.map(({ from, to, text, read }) => ({ from, to, text, read })),
    [{ from: 'a', to: 'b', text: 'sent body', read: false }]);
  assert.equal(sentPage.hasMore, true);
  await assert.rejects(() => w.read({ box: 'inbox', cursor: sentPage.nextCursor }, undefined, 'a'), /游标无效/);
  const sentTail = await w.read({ box: 'sent', includeBody: true, cursor: sentPage.nextCursor }, undefined, 'a');
  assert.equal(sentTail.messages[0].text, ' with a continuation');
  assert.equal(sentTail.messages[0].read, false);
  assert.equal(sentTail.hasMore, false);
  assert.equal((await w.read({ box: 'inbox', includeBody: false }, undefined, 'a')).unread, 1);

  const inboxTail = await w.read({ box: 'inbox', cursor: inboxPage.nextCursor }, undefined, 'a');
  assert.deepEqual(inboxTail.messages.map(({ text }) => text), ['inbox next']);
  assert.equal(inboxTail.unread, 0);
  assert.equal((await w.read({ box: 'inbox', includeBody: false }, undefined, 'b')).unread, 1);
});

test('unread counts reflect newly opened bodies; cursor continuation can include earlier read mail',async()=>{
  const w=world();
  for(let i=0;i<36;i++) await w.send(`letter ${i}`);
  const oldRead=w.ledger().messages.slice(8,16).map(m=>m.id);
  await store.markAgentMessagesReadInStore(w.dir,'ws',oldRead);
  const preview=await w.read({includeBody:false});assert.equal(preview.unread,28);
  const first=await w.read({limit:8,maxChars:10000});
  assert.equal(first.messages.length,8);assert.equal(first.unread,20);
  const continued=await w.read({cursor:first.nextCursor,limit:8,maxChars:10000});
  assert.deepEqual(continued.messages.map(m=>m.id),oldRead);
  assert.equal(continued.unread,20,'opening earlier read bodies cannot decrement unread again');
  const next=await w.read({unreadOnly:true,limit:3});assert.equal(next.messages.length,3);assert.equal(next.unread,17);
  assert.equal(w.ledger().messages.filter(m=>!m.read).length,17,'response agrees with persisted read receipts');
});

test('JSON character budget and partial-body cursor preserve an escaped long report and unread overflow',async()=>{
  const w=world(),body=('长报告\n\t"\\😀'.repeat(1600))+'end';
  await w.send(body,{subject:'S'.repeat(200)});await w.send('keep unread');
  let cursor='start',text='',pages=0;
  do{
    const r=await w.read({includeBody:true,cursor,maxChars:4000,limit:1});
    assert.ok(JSON.stringify(r).length<=4000);assert.equal(r.messages.length,1);
    const m=r.messages[0];text+=m.text;pages++;cursor=r.nextCursor;
    assert.equal(w.ledger().messages[1].read,false,'excluded body never gets marked read');
    if(m.nextOffset===null)break;
    assert.ok(m.nextOffset>m.offset);assert.equal(w.ledger().messages[0].read,true,'opened is not fully processed');
  }while(pages<100);
  assert.equal(text,body);assert.ok(pages>1);
  const next=await w.read({includeBody:true,cursor});assert.equal(next.messages[0].text,'keep unread');
});

test('old cursors replay read bodies after lost response; next cursor survives store reinitialization and new arrivals',async()=>{
  const w=world();await w.send('one',{idempotencyKey:'one'});await w.send('two');
  const first=await w.read({includeBody:true,cursor:'start',limit:1});
  assert.match(first.note,/hasMore=false 时结束本次读取并保存游标。复用 cursor 可重放/);
  const replay=await w.read({includeBody:true,cursor:first.cursor,unreadOnly:true,limit:1});
  assert.equal(replay.messages[0].id,first.messages[0].id);assert.equal(replay.messages[0].text,'one');
  store.resetMessageStoreChainsForTest();store.setAgentMessagesUserDataDir(w.dir);
  await w.send('one',{idempotencyKey:'one'});assert.equal(w.ledger().messages.length,2);
  await w.send('three');
  const next=await w.read({includeBody:true,cursor:first.nextCursor});assert.deepEqual(next.messages.map(m=>m.text),['two','three']);
  await assert.rejects(()=>w.read({includeBody:true,cursor:first.nextCursor},undefined,'c'),/游标无效/);
  await assert.rejects(()=>w.read({includeBody:true,box:'sent',cursor:first.nextCursor}),/游标无效/);
});

test('stable ordering preserves sequence prefixes across workspaces and backwards timestamps',async()=>{
  const w=world();
  for(const [ws,ts,text] of [['ws',100,'a'],['ws',1,'b'],['other',50,'c']])
    await store.appendAgentMessageToStore(w.dir,ws,{from:'a',to:'b',text,ts,receipt:'stored'});
  let cursor='start';const seen=[];
  for(let i=0;i<3;i++){const r=await w.read({includeBody:true,cursor,limit:1});seen.push(r.messages[0].text);cursor=r.nextCursor;}
  assert.deepEqual(seen,['c','a','b']);assert.equal(new Set(seen).size,3);
});

test('ignores legacy journal files and preserves corrupt SQLite data', async () => {
  const w = world();
  const legacy = store.legacyAgentMessagesFilePath(w.dir);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  const legacyText = JSON.stringify({ schemaVersion: 1, seq: 90, messages: [{ id: 'm-90', text: 'old' }] });
  fs.writeFileSync(legacy, legacyText);
  assert.equal(w.ledger().messages.length, 0);
  await w.send('first SQLite message');
  assert.equal((await w.read({ includeBody: true })).messages[0].text, 'first SQLite message');
  assert.equal(fs.readFileSync(legacy, 'utf8'), legacyText);

  const file = store.agentMessagesFilePath('ws');
  const corrupt = Buffer.from('invalid SQLite file');
  fs.writeFileSync(file, corrupt);
  await assert.rejects(() => w.send('no overwrite'), /SQLite mailbox header is invalid/);
  assert.deepEqual(fs.readFileSync(file), corrupt);
});

test('cancellation before the queued receipt write prevents marking a planned body read',async()=>{
  const w=world();const mail=await w.send('not yet returned');
  for(const args of [{includeBody:true},{messageId:mail.messageId}]){
    const controller=new AbortController();const planned=w.read(args,controller.signal);controller.abort();
    await assert.rejects(()=>planned,/取消/);assert.equal(w.ledger().messages[0].read,false);
  }
});

test('tiny budget fails before marking read; preview/sender reads leave receipt untouched',async()=>{
  const w=world();await w.send('budget');
  await assert.rejects(()=>w.read({includeBody:true,maxChars:20}),/预算/);assert.equal(w.ledger().messages[0].read,false);
  const preview=await w.read({includeBody:false});assert.equal(preview.messages[0].text,undefined);assert.equal(w.ledger().messages[0].read,false);
  const sender=await w.read({box:'sent',includeBody:true},undefined,'a');assert.equal(sender.messages[0].text,'budget');
  assert.equal(w.ledger().messages[0].read,false);
});

// The issue #4 real 30.5-second wait migrated to the waitFor fake-clock matrix.
test('removed wait arguments fail with the waitFor migration guidance', async()=>{
  const w=world();
  await assert.rejects(()=>w.read({waitMs:0}),/waitMs is removed: waiting moved to host\.waitFor/);
  await assert.rejects(()=>w.read({watchSessionIds:['a']}),/watchSessionIds is removed: waiting moved to host\.waitFor/);
  await w.send('still readable');
  assert.equal((await w.read()).messages[0].text,'still readable');
});

test('scheduler reads its own mailbox',async()=>{
  const w=world();await w.send('scheduler mail',{to:'scheduler'});
  const own=await runAsSchedulerTool(()=>readMailbox(w.ctx,{includeBody:true},{id:'host',hostView:true,workspaceId:'ws'}));
  assert.equal(own.messages[0].text,'scheduler mail');
});

test('paired scheduler sees only its delivery mail, receipts, counts and cursor positions', async () => {
  const w = world(), groupA = 'a'.repeat(64), groupB = 'b'.repeat(64);
  const allowed = new Set([groupA, groupB]);
  w.ctx.isRemoteDeliveryAuthorized = scope => allowed.has(scope);
  const actor = { id: 'host', hostView: true, workspaceId: 'ws' };
  const scheduler = 'orchestrator:ws';
  const read = args => readMailbox(w.ctx, args, actor);
  const remote = (scope, args = {}, branch = 'shared', apiOnly = false) => runAsAgentWorkspace('ws', () => {
    const tool = () => runAsSchedulerTool(() => runWithToolInvocation({ sessionId: scheduler, schedulerSessionId: branch, toolCallId: 'read',
      remote: true, remoteScope: scope }, () => read(args)));
    return apiOnly ? tool() : runWithDeliveryOrigin({ schedulerSession: { sessionId: branch } },
      'ws', 'turn', undefined, true, tool, { remoteScope: scope });
  });
  const write = (scope, text, sent = false) => store.appendAgentMessageToStore(w.dir, 'ws', {
    from: sent ? scheduler : 'a', to: sent ? 'a' : scheduler, kind: 'notice', text, ts: Date.now(), receipt: 'stored',
    meta: scope && { deliveryScope: scope, deliveryRound: 2 }
  });
  await write(undefined, 'legacy');
  const local = await write('local', 'desktop only');
  const foreign = await write(groupB, 'secret B');
  const first = await write(groupA, 'first-A');
  await write(groupB, 'another B');
  const second = await write(groupA, 'second-A');
  await write(groupB, 'outgoing B', true);
  await write(groupA, 'outgoing A', true);
  const preview = await remote(groupA, { includeBody: false, deliveryScope: groupB });
  assert.equal(preview.total, 2);
  assert.equal(preview.unread, 2);
  assert.deepEqual(preview.messages.map(row => row.preview).sort(), ['first-A', 'second-A']);
  assert.deepEqual((await remote(groupA, { box: 'sent' })).messages.map(m => m.preview), ['outgoing A']);
  await assert.rejects(remote(groupA, { messageId: foreign.id }), /不属于当前邮箱/);
  await assert.rejects(remote(groupA, { messageId: local.id }), /不属于当前邮箱/);
  await assert.rejects(remote(undefined), /授权已失效/);
  const batch = await remote(groupA, { limit: 1 });
  assert.equal(batch.hasMore, true);
  assert.equal(batch.unread, 1);
  assert.equal(batch.messages[0].id, first.id);
  const cursor = JSON.parse(Buffer.from(batch.nextCursor, 'base64url').toString());
  assert.deepEqual(cursor.positions, { ws: 1 }, 'a cursor must not reveal hidden letter counts');
  assert.ok(!JSON.stringify(cursor).includes(groupA));
  await assert.rejects(remote(groupB, { cursor: batch.nextCursor }), /游标无效/);
  await assert.rejects(remote(groupA, { cursor: batch.nextCursor }, 'new-branch'), /游标无效/);
  await assert.rejects(runAsSchedulerTool(() => read({ cursor: batch.nextCursor })), /游标无效/);
  const partial = await remote(groupA, { cursor: batch.nextCursor, length: 3 });
  assert.equal(partial.messages[0].text, 'sec');
  await assert.rejects(remote(groupB, { cursor: partial.nextCursor }), /游标无效/);
  const remainder = await remote(groupA, { cursor: partial.nextCursor });
  assert.equal(remainder.messages[0].text, 'ond-A');
  assert.equal(remainder.hasMore, false);
  await assert.rejects(remote(groupA, { messageId: second.id }, 'shared', true), /授权已失效/,
    'correlation metadata alone cannot grant a remote mailbox');
  const own = await remote(groupA, { messageId: second.id }, 'shared');
  assert.equal(own.meta.deliveryRound, 2);
  assert.equal(own.sequence, undefined);
  assert.ok(!JSON.stringify(own).includes(groupA));
  assert.deepEqual(w.ledger().messages.filter(m => m.read).map(m => m.id), [first.id, second.id]);
  const desktop = await runAsSchedulerTool(() => read({ includeBody: false, unreadOnly: false }));
  assert.equal(desktop.total, 6);
  const host = await read({ messageId: foreign.id });
  assert.equal(host.text, 'secret B');
  assert.equal(host.meta.deliveryScope, undefined);
  assert.equal(host.read, false);
  allowed.delete(groupA);
  await assert.rejects(remote(groupA, { cursor: batch.nextCursor }), /授权已失效/);
  await assert.rejects(remote(groupA, { messageId: first.id }), /授权已失效/);
  w.ctx.sessions.broadcastMessagesChanged = () => allowed.delete(groupB);
  await assert.rejects(remote(groupB, { messageId: foreign.id }), /授权已失效/, 'revocation before returning a body wins');
});

test('a partial unread letter never reintroduces the earlier read prefix', async () => {
  for (const old of ['old', 'ABCDEFGH']) {
    const w = world();
    await w.send(old); await w.read();
    await w.send('123456789');
    const first = await w.read({length:5});
    const last = await w.read({length:5,cursor:first.nextCursor});
    assert.deepEqual([...first.messages,...last.messages].map(m=>m.text),['12345','6789']);
    assert.equal(last.hasMore,false);
    assert.equal((await w.read({cursor:last.nextCursor})).reason,'empty');
    assert.deepEqual((await w.read({cursor:first.nextCursor})).messages.map(m=>m.text),['6789']);
  }
});

test('invalid body offsets and truncated files do not create read receipts', async () => {
  const w=world();
  const {messageId}=await w.send('abcdef');
  await assert.rejects(w.read({messageId,bodyOffset:999}),/bodyOffset/);
  fs.truncateSync(store.agentMessageBodyPath('ws',messageId),2);
  await assert.rejects(w.read({messageId}),/正文长度/);
  assert.equal(w.ledger().messages[0].read,false);
});

test('partial writes finish all UTF-8 bytes and zero progress allows a clean retry', async t => {
  const w=world();
  const text='短写-test-🧭';
  const write=fs.writeSync;
  let chunk=0;
  t.mock.method(fs,'writeSync',function(fd,bytes,offset,length,position) {
    if(Buffer.isBuffer(bytes)&&bytes.toString()===text)
      return write(fd,bytes,offset,Math.min(chunk,length),position);
    return write.apply(fs,arguments);
  });
  await assert.rejects(w.send(text,{idempotencyKey:'short'}),/写入未完成/);
  assert.equal(w.ledger().messages.length,0);
  chunk=2;
  const {messageId}=await w.send(text,{idempotencyKey:'short'});
  assert.equal((await w.read({messageId})).text,text);
});
