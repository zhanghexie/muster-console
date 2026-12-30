// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach,afterAll,beforeEach,describe,expect,it,vi} from 'vitest';
import type {AppContext} from '../../../src/main/context';
import type {SessionMeta} from '../../../src/shared/types';
import type {GuiChatMessage} from '../../../src/shared/guiWorker';
import {packInvokeArgs} from '../../../src/shared/webApiPacking';
import {CORE_DISPATCH_HARNESS} from '../../../src/shared/harnessPicker';
const env=vi.hoisted(()=>({root:'', handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>()}));
vi.mock('electron',()=>({app:{getPath:()=>env.root, getAppPath:()=>env.root}, ipcMain: {
  handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => env.handlers.set(channel, fn),
  removeHandler: (channel: string) => env.handlers.delete(channel), on: () => {}
}}));
vi.mock('../../../src/main/turnChanges/ipc', () => ({ registerTurnChangesIpc: () => {} }));
import {AgentSessionHost} from '../../../src/main/agentSession/host/agentSessionHost';
import {GuiSessionStore} from '../../../src/main/agentSession/persist';
import {getNodeReplManager} from '../../../src/main/agentSession/tools/nodeRepl';
import {randomUUID} from 'node:crypto';
import * as connections from '../../../src/main/agentSession/host/connection';
import type {GuiRuntimeConnection} from '../../../src/main/agentSession/types';
import { pendingEventWriteFlush } from '../../../src/main/agentSession/host/eventWriteFault';
import { SessionEventFlushBackpressure } from '../../../src/main/runtimeKernel/sessionEventLog';
import * as turn from '../../../src/main/agentSession/host/turn';
import {startTurn} from '../../../src/main/agentSession/host/turn';
import {retireSessionWriter} from '../../../src/main/agentSession/host/retirement';
import { registerAgentSessionIpc } from '../../../src/main/ipc/agentSession';
import { registerSessionIpc } from '../../../src/main/ipc/sessions';
import { registerScopedIpc } from '../../../src/main/ipc/handle';
import { LifecycleScope } from '../../../src/main/runtimeKernel/lifecycleScope';
vi.stubGlobal('window',globalThis);
vi.mock('../../../src/main/agentSession/host/turn', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/agentSession/host/turn')>(),
  startTurn: vi.fn(async () => {})
}));
beforeEach(() => { vi.mocked(startTurn).mockClear(); });
const roots:string[]=[];
const deferred:string[]=[];
const ipcScopes: LifecycleScope[] = [];
afterEach(async ()=>{
  for (const scope of ipcScopes.splice(0)) await scope.dispose();
  vi.restoreAllMocks();
  for(const root of roots.splice(0)){
    try{fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:200});}
    catch{deferred.push(root);}
  }
});
afterAll(()=>{
  for(const root of deferred.splice(0)){
    try{fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:250});}catch{/* 系统占用，留给 OS 清理临时目录 */}
  }
});
function fixture(tail: GuiChatMessage[] = []){
  env.root=fs.mkdtempSync(path.join(os.tmpdir(),'gui-cold-browse-'));roots.push(env.root);
  const meta={id:'cold-browse',name:'Cold',type:'terminal',runtime:'codex-gui',workspaceId:'ws',cwd:env.root,createdAt:1,guiMode:'ask'} as SessionMeta;
  const messages:GuiChatMessage[]=Array.from({length:3000},(_,i)=>({id:`message-${i}`,role:'assistant',ts:i+1,finishedAt:i+2,parts:[{kind:'text',text:`body ${i}`}]}));
  messages.push(...tail);
  const seed=new GuiSessionStore(env.root);seed.save(meta.id,messages);seed.flushSync();
  const config={activeWorkspaceId:'ws',workspaces:[{id:'ws',name:'Workspace',path:env.root}],liveThinkingOnly:true};
  const sessions={get:(id:string)=>id===meta.id?meta:undefined,engineSweepRoster:()=>[meta],rootDependencyRoster:()=>[meta],list:()=>[meta],
    applyActivitySignal:vi.fn(),setQueuedInjects:vi.fn(),setBoardReplyPreview:vi.fn(),touchUsed:vi.fn(),updateGuiMode:vi.fn((_id:string,mode:SessionMeta['guiMode'])=>{meta.guiMode=mode;})};
  const ctx={config:{get:()=>config},sessions,store:{loadSessions:()=>[meta]},getWindow:()=>null} as unknown as AppContext;
  return{meta,messages,ctx,host:new AgentSessionHost(ctx,{userDataDir:env.root})};
}

function coldIpc(tail: GuiChatMessage[] = []) {
  const { host, ctx, meta } = fixture(tail);
  ctx.agentSessions = host;
  ctx.sessions.peek = ctx.sessions.get;
  ctx.sessions.isChatRuntime = runtime => runtime === 'codex-gui' || runtime === 'pi';
  ctx.sessions.autoNameFromInstruction = vi.fn();
  ctx.sessions.onSessionRemoved = vi.fn();
  ctx.usage = { recordSessionActivity: vi.fn(), recordGuiWorkerSend: vi.fn() } as unknown as AppContext['usage'];
  const scope = new LifecycleScope('cold-gui-ipc');
  ipcScopes.push(scope);
  registerScopedIpc('cold-gui-ipc', scope, () => { registerAgentSessionIpc(ctx); registerSessionIpc(ctx); });
  const invoke = async (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 3, isDestroyed: () => false } }, ...args);
  return { host, ctx, meta, invoke, close: async () => { await scope.dispose(); await host.closeAll(); } };
}

it('resumes a queue exactly once after the write drains and ignores a replaced entry', async () => {
  const { host, meta } = fixture();
  host.open(meta);
  const entry = host.materializeForExecution(meta.id);
  const dispatch = vi.spyOn(turn, 'dispatchAfterTurn').mockImplementation(() => {});
  try {
    entry.resumeQueueAfterEventWrite = true;
    const pressure = new SessionEventFlushBackpressure('busy', Promise.resolve());
    host.deferForEventWriteFlush(entry, pressure);
    host.deferForEventWriteFlush(entry, pressure);
    expect(dispatch).not.toHaveBeenCalled();
    await pendingEventWriteFlush(entry);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(host, entry);
    host.resumeAfterEventWrite({ ...entry });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally { await host.closeAll(); }
});

const sent: GuiChatMessage = { id: 'original-user', role: 'user', ts: 4000, parts: [{ kind: 'text', text: 'Original message' }] };

it('opens cold history on explicit retry and pins the original failed message', async () => {
  const chat = coldIpc([sent, { id: 'failed', role: 'assistant', ts: 4001, finishedAt: 4002, parts: [], error: 'Example failure' }]);
  try {
    expect(chat.host.getHistoryRange(chat.meta.id, undefined, 1)?.messages[0]?.id).toBe('failed');
    expect(chat.host.isOpen(chat.meta.id)).toBe(false);
    await expect(chat.invoke('agentSession:retry', chat.meta.id, 'replaced')).resolves.toMatchObject({ ok: false });
    await expect(chat.invoke('agentSession:retry', chat.meta.id, 'failed')).resolves.toMatchObject({ ok: true });
    expect(startTurn).toHaveBeenCalledTimes(1);
  } finally { await chat.close(); }
});

it('recalls a stopped input directly from cold history without starting a turn', async () => {
  const chat = coldIpc([sent, { id: 'stopped', role: 'assistant', ts: 4001, finishedAt: 4002, parts: [], aborted: true }]);
  try {
    expect(chat.host.isOpen(chat.meta.id)).toBe(false);
    await expect(chat.invoke('agentSession:recallAborted', { sessionId: chat.meta.id, messageId: sent.id }))
      .resolves.toEqual({ ok: true, text: 'Original message' });
    expect(startTurn).not.toHaveBeenCalled();
  } finally { await chat.close(); }
});

it('forks an unregistered cold source at the requested page without retaining a projection', async () => {
  const chat = coldIpc();
  const source = chat.ctx.sessions.get;
  let child: SessionMeta | undefined;
  chat.ctx.sessions.get = id => child?.id === id ? child : source(id);
  chat.ctx.sessions.createTerminal = (async options => {
    const next = { ...chat.meta, id: randomUUID() };
    await options?.prepareGuiSession?.(next);
    child = next;
    return next;
  }) as typeof chat.ctx.sessions.createTerminal;
  try {
    expect(chat.host.isOpen(chat.meta.id)).toBe(false);
    const result = await chat.invoke('agentSession:fork', { sessionId: chat.meta.id, uptoMessageId: 'message-42' });
    expect(result).toMatchObject({ ok: true, sessionId: child?.id });
    expect(chat.host.getHistoryRange(child!.id, undefined, 1)?.messages[0]?.id).toBe('message-42');
    expect(chat.host.entries.size).toBe(0);
  } finally { await chat.close(); }
});

it('checks the active plan ID before changing a cold plan card', async () => {
  const chat = coldIpc([{ id: 'active-plan', role: 'assistant', ts: 4000, finishedAt: 4001, parts: [{ kind: 'text', text: 'Plan' }],
    plan: { active: true, markdown: 'Plan', status: 'pending', steps: [{ step: 1, text: 'Step', completed: false }] } }]);
  try {
    await expect(chat.invoke('agentSession:planAction', ...packInvokeArgs('agentSession:planAction', [chat.meta.id, 'abandon', 'old-plan']))).resolves.toMatchObject({ ok: false });
    await expect(chat.invoke('agentSession:planAction', { sessionId: chat.meta.id, action: 'abandon', messageId: 'active-plan' })).resolves.toMatchObject({ ok: true });
    expect(chat.host.getHistoryRange(chat.meta.id, undefined, 1)?.messages[0]?.plan?.status).toBe('abandoned');
    expect(startTurn).not.toHaveBeenCalled();
  } finally { await chat.close(); }
});

it('rejects a restored Worker plan when the delivery was amended during review', async () => {
  const chat = coldIpc([{ id: 'old-plan', role: 'assistant', ts: 4000, finishedAt: 4001, parts: [],
    planDeliveryInputId: 'old-mail', plan: { active: true, markdown: 'Original plan', status: 'pending',
      steps: [{ step: 1, text: 'Old step', completed: false }] } }]);
  try {
    chat.meta.guiMode = 'plan';
    chat.meta.meta = { workerCompletionNotice: 'enabled' };
    chat.meta.workerDelivery = { assignmentId: 'worker:' + chat.meta.id, origin: { inputId: 'new-mail', requestId: 'task' },
      round: 1, revision: 5, review: 'working', requirementsRef: 'q2', deliveryRef: 'd5' };
    const result = await chat.invoke('agentSession:planAction', { sessionId: chat.meta.id, action: 'execute', messageId: 'old-plan' });
    expect(result).toMatchObject({ ok: false });
    expect(startTurn).not.toHaveBeenCalled();
    expect(chat.host.getHistoryRange(chat.meta.id, undefined, 1)?.messages[0]?.plan?.status).toBe('pending');
  } finally { await chat.close(); }
});

it.each(['permissions', 'mode'])('persists cold %s changes without materialization', async change => {
  const chat = coldIpc();
  chat.meta.runtime = 'pi';
  chat.ctx.sessions.updateConfigurePermissions = vi.fn(async (_id, enabled, validate, commit) => {
    validate(); chat.meta.configurePermissions = enabled; commit();
  });
  try {
    expect(chat.host.isOpen(chat.meta.id)).toBe(false);
    if (change === 'permissions') {
      await expect(chat.invoke('sessions:setConfigurePermissions', chat.meta.id, true)).resolves.toMatchObject({ ok: true });
      expect(chat.meta.configurePermissions).toBe(true);
    } else {
      await expect(chat.invoke('agentSession:setMode', { sessionId: chat.meta.id, mode: 'plan' })).resolves.toMatchObject({ ok: true });
      expect(chat.meta.guiMode).toBe('plan');
    }
    expect(chat.host.entries.size).toBe(0);
  } finally { await chat.close(); }
});

it.each(['release', 'stop', 'archive', 'switch'])('guards sends waiting for prior writer cleanup when it ends by %s', async ending => {
  const chat = coldIpc();
  let release!: () => void;
  const retiring = new Promise<void>(resolve => { release = resolve; });
  const send = vi.spyOn(chat.host, 'send').mockResolvedValue({ ok: true });
  try {
    retireSessionWriter(chat.host, chat.meta.id, () => retiring);
    const result = chat.invoke('agentSession:send', { sessionId: chat.meta.id, text: 'Send once' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(send).not.toHaveBeenCalled();
    if (ending === 'stop') await chat.invoke('agentSession:abort', chat.meta.id);
    if (ending === 'archive') chat.meta.archived = true;
    if (ending === 'switch') chat.meta.runtime = 'pi';
    release();
    await expect(result).resolves.toMatchObject({ ok: ending === 'release' });
    expect(send).toHaveBeenCalledTimes(ending === 'release' ? 1 : 0);
  } finally { release(); await chat.close(); }
});

it('resumes the native token for a cold manual compact and does not add a user message', async () => {
  const chat = coldIpc();
  chat.meta.runtime = 'pi';
  chat.meta.runtimeResumeToken = 'original-native-conversation';
  const compact = vi.fn(async () => ({ ok: true }));
  const connect = vi.spyOn(connections, 'ensureConnection').mockImplementation(async (_host, entry) => {
    const connection = { compact, close: vi.fn(), abort: vi.fn(), send: vi.fn() } as unknown as GuiRuntimeConnection;
    entry.connection = connection;
    return connection;
  });
  try {
    const previous = chat.host.getHistoryRange(chat.meta.id, undefined, 1)?.total;
    await expect(chat.invoke('agentSession:compact', { sessionId: chat.meta.id })).resolves.toMatchObject({ ok: true });
    expect(connect).toHaveBeenCalledOnce();
    expect(compact).toHaveBeenCalledOnce();
    expect(startTurn).not.toHaveBeenCalled();
    expect(chat.host.getHistoryRange(chat.meta.id, undefined, 1)?.total).toBe(previous);
  } finally { await chat.close(); }
});

function harnessSwitchFixture() {
  const { host, ctx, meta } = fixture();
  ctx.sessions.peek = ctx.sessions.get;
  ctx.sessions.isChatRuntime = runtime => runtime === 'codex-gui' || runtime === 'pi';
  ctx.sessions.commitGuiHarnessSwitch = vi.fn(async (_id, replacement, validate, commit) => {
    validate();
    Object.assign(meta, replacement);
    commit(meta);
  });
  const connect = vi.fn(async () => { throw new Error('Harness switching must not connect an engine'); });
  host.registerDriver({ runtimeId: 'pi', connect });
  return { host, ctx, meta, connect };
}

describe('GUI browsing owns no execution projection',()=>{
  it('switches a browsable cold Codex chat to Core using the existing history', async () => {
    const { host, meta, connect } = harnessSwitchFixture();
    // Legacy GUI records can have an exited runtime marker while the chat still exists.
    meta.lifecycle = 'exited';
    try {
      expect(host.getHistoryRange(meta.id, undefined, 1)?.messages[0]?.id).toBe('message-2999');
      expect(host.isOpen(meta.id)).toBe(false);
      const result = await host.switchGuiHarness(meta.id, CORE_DISPATCH_HARNESS, null, {}, () => {});
      expect(result).toEqual({ ok: true, applied: 'immediate' });
      expect(host.isOpen(meta.id)).toBe(true);
      expect(meta).toMatchObject({ id: 'cold-browse', runtime: 'pi', guiHarnessHandoff: { hasHistory: true } });
      expect(host.getHistoryRange(meta.id, undefined, 1)?.messages[0]?.id).toBe('message-2999');
      expect(connect).not.toHaveBeenCalled();
      expect(startTurn).not.toHaveBeenCalled();
    } finally { await host.closeAll(); }
  });

  it('waits for a cold session writer to retire and keeps the session closed if it is archived in the meantime', async () => {
    const { host, ctx, meta } = harnessSwitchFixture();
    let finish!: () => void;
    const released = new Promise<void>(resolve => { finish = resolve; });
    retireSessionWriter(host, meta.id, () => released);
    const switched = host.switchGuiHarness(meta.id, CORE_DISPATCH_HARNESS, null, {}, () => {});
    const asserted = expect(switched).rejects.toThrow('请在归档列表中恢复后再试');
    try {
      expect(host.isOpen(meta.id)).toBe(false);
      meta.archived = true;
      finish();
      await asserted;
      expect(host.isOpen(meta.id)).toBe(false);
      expect(ctx.sessions.commitGuiHarnessSwitch).not.toHaveBeenCalled();
    } finally { finish(); await host.closeAll(); }
  });

  it('opens and reads indexed pages without snapshots, retained adapters or pending-fork bodies',async()=>{
    const {host,meta}=fixture();
    const snapshot=vi.spyOn(host.store,'loadSnapshot').mockImplementation(()=>{throw new Error('browsing cannot read complete snapshot');});
    const retain=vi.spyOn(host.store,'retain').mockImplementation(()=>{throw new Error('browsing cannot retain a projection');});
    const fork=vi.spyOn(host.store,'loadPendingFork').mockImplementation(()=>{throw new Error('browsing cannot read pending-fork payload');});
    try{
      host.open(meta);
      expect(host.isOpen(meta.id)).toBe(true);expect(host.entries.size).toBe(0);
      expect(await host.waitUntilOpen(meta.id,1)).toBe(true);
      expect(host.getHistoryRange(meta.id,undefined,12,'message-1500')?.messages.some(message=>message.id==='message-1500')).toBe(true);
      expect(host.getMode(meta.id)).toBe('ask');expect(host.messageCount(meta.id)).toBe(3000);
      expect((await host.setMode(meta.id,'plan')).ok).toBe(true);expect(host.getMode(meta.id)).toBe('plan');
      expect(host.respondApproval(meta.id,'expired-approval',true)).toBe(false);
      expect(host.respondUserQuestion(meta.id,'expired-question','abort')).toBe(false);
      expect(host.entries.size).toBe(0);
      expect(host.lastAssistantReply(meta.id)).toEqual({id:'message-2999',text:'body 2999'});
      expect(snapshot).not.toHaveBeenCalled();expect(retain).not.toHaveBeenCalled();expect(fork).not.toHaveBeenCalled();
      await host.close(meta.id);expect(host.isOpen(meta.id)).toBe(false);
      expect(host.entries.size).toBe(0);
    }finally{snapshot.mockRestore();retain.mockRestore();fork.mockRestore();await host.closeAll();}
  });
  it('forks a cold source through bounded pages and publishes only the selected semantic prefix',async()=>{
    const {host,meta,ctx}=fixture();host.open(meta);
    const sourceGet=ctx.sessions.get.bind(ctx.sessions);
    let child:SessionMeta|undefined;
    ctx.sessions.get=((id:string)=>child?.id===id?child:sourceGet(id)) as typeof ctx.sessions.get;
    ctx.sessions.createTerminal=(async options=>{
      const next={...meta,id:randomUUID(),name:'Fork'} as SessionMeta;
      await options?.prepareGuiSession?.(next);child=next;return next;
    }) as typeof ctx.sessions.createTerminal;
    const snapshot=vi.spyOn(host.store,'loadSnapshot').mockImplementation(()=>{throw new Error('fork cannot materialize source');});
    const retain=vi.spyOn(host.store,'retain').mockImplementation(()=>{throw new Error('fork cannot retain source');});
    const ranges=vi.spyOn(host.store,'loadRangeSnapshot');
    try{
      const result=await host.forkSession(meta.id,'message-1500');
      expect(result.ok,result.error).toBe(true);expect(host.entries.size).toBe(0);
      expect(child?.forkOrigin).toEqual({sessionId:meta.id,messageId:'message-1500'});
      expect(snapshot).not.toHaveBeenCalled();expect(retain).not.toHaveBeenCalled();
      expect(ranges.mock.calls.every(call=>(call[2]??120)<=120)).toBe(true);
      const prefix=host.store.loadRangeSnapshot(result.sessionId!,undefined,3);
      expect(prefix.total).toBe(1501);expect(prefix.messages.at(-1)?.id).toBe('message-1500');
      const pending=host.store.loadPendingFork(result.sessionId!);
      expect(pending?.transcript?.count).toBe(1501);expect(pending?.seed).toBeNull();
      const marker=fs.readFileSync(path.join(env.root,'agent-fork-pending',`${result.sessionId}.json`),'utf8');
      expect(Buffer.byteLength(marker)).toBeLessThan(1024);expect(marker).not.toContain('body 1500');
      expect(host.store.readForkTranscript(result.sessionId!,pending!.transcript!,80000)).toContain('body 1500');
      expect(host.store.readForkTranscript(result.sessionId!,pending!.transcript!,80000)).not.toContain('body 1501');
    }finally{snapshot.mockRestore();retain.mockRestore();await host.closeAll();}
  });
  it('locks a cold source during async preparation and rejects publication after source settings change',async()=>{
    const {host,meta,ctx}=fixture();host.open(meta);
    let proceed!:()=>void;const gate=new Promise<void>(resolve=>{proceed=resolve;});
    let reached!:()=>void;const ready=new Promise<void>(resolve=>{reached=resolve;});
    ctx.sessions.createTerminal=(async options=>{reached();await gate;const child={...meta,id:randomUUID()} as SessionMeta;await options?.prepareGuiSession?.(child);return child;}) as typeof ctx.sessions.createTerminal;
    const forking=host.forkSession(meta.id,'message-1200');await ready;
    expect(()=>host.materializeForExecution(meta.id)).toThrow('正在分叉');
    expect((await host.forkSession(meta.id)).ok).toBe(false);
    meta.name='changed';proceed();expect((await forking).ok).toBe(false);
    expect(host.entries.size).toBe(0);await host.closeAll();
  });
  it('protects an unregistered preparation from orphan sweep and removes its owned prefix after a source race',async()=>{
    const {host,meta,ctx}=fixture();host.open(meta);let childId='';
    ctx.sessions.createTerminal=(async options=>{const child={...meta,id:randomUUID()} as SessionMeta;childId=child.id;await options?.prepareGuiSession?.(child);return child;}) as typeof ctx.sessions.createTerminal;
    const original=host.store.saveForkPrefix.bind(host.store);
    vi.spyOn(host.store,'saveForkPrefix').mockImplementationOnce(async(id,messages,assertCurrent)=>{
      host.store.sweepOrphans(new Set([meta.id]));
      expect(host.store.loadPendingFork(id)?.state).toBe('preparing');
      await original(id,messages,assertCurrent);meta.name='changed after prefix';
    });
    const result=await host.forkSession(meta.id,'message-1200');
    expect(result.ok).toBe(false);expect(result.error).toContain('源会话已变化');
    expect(host.store.loadPendingFork(childId)).toBeNull();
    expect(fs.existsSync(path.join(env.root,'agent-sessions',`${childId}.json`))).toBe(false);
    expect(fs.existsSync(path.join(env.root,'agent-session-events',`${childId}.ndjson`))).toBe(false);
    expect(fs.existsSync(path.join(env.root,'agent-session-events',`${childId}.ndjson.index.json`))).toBe(false);
    expect(fs.existsSync(path.join(env.root,'agent-fork-context',`${childId}.seeds.ndjson`))).toBe(false);
    expect(host.store.loadRangeSnapshot(meta.id,undefined,1).total).toBe(3000);
    await host.closeAll();
  });
  it('relocates a cold native fork cutoff by message ID after execution sanitization removes earlier shells',async()=>{
    const {host,meta,ctx}=fixture();meta.runtimeResumeToken='source-native';
    host.store.save(meta.id,[{id:'empty-shell',role:'assistant',parts:[],ts:1},
      {id:'target',role:'user',parts:[{kind:'text',text:'include target'}],ts:2},
      {id:'after-target',role:'assistant',parts:[{kind:'text',text:'must never leak'}],ts:3}]);host.store.flushSync();
    host.store.saveForkPoint(meta.id,'target',{engine:'codex',sessionToken:'source-native',entryId:'native-target',role:'user'});
    const nativeFork=vi.fn(async()=>({status:'forked' as const,token:'child-native'}));
    vi.spyOn(connections,'ensureConnection').mockResolvedValue({nativeFork} as unknown as GuiRuntimeConnection);
    ctx.sessions.createTerminal=(async options=>{const child={...meta,id:randomUUID()} as SessionMeta;await options?.prepareGuiSession?.(child);return child;}) as typeof ctx.sessions.createTerminal;
    host.open(meta);const result=await host.forkSession(meta.id,'target');
    expect(result.ok,result.error).toBe(true);expect(nativeFork).toHaveBeenCalledOnce();
    expect(host.entries.get(meta.id)?.messages.map(message=>message.id)).toEqual(['target','after-target']);
    const child=host.store.loadRangeSnapshot(result.sessionId!,undefined,120);
    expect(child.messages.map(message=>message.id)).toEqual(['target']);expect(JSON.stringify(child)).not.toContain('must never leak');
    await host.closeAll();
  });
  it('materializes only when sending and preserves historical IDs and range positions after restart',async()=>{
    const {host,meta}=fixture();
    host.open(meta);expect(host.entries.size).toBe(0);
    const snapshot=vi.spyOn(host.store,'loadSnapshot');
    const fork=vi.spyOn(host.store,'loadPendingFork');
    try{
      const accepted=await host.send(meta.id,'new instruction');
      // startTurn 被 mock 掉（不挂 assistant 占位）：受理只追加一条用户消息。
      expect(accepted.ok).toBe(true);expect(host.entries.get(meta.id)?.messages).toHaveLength(3001);
      expect(snapshot).toHaveBeenCalled();expect(fork).toHaveBeenCalled();expect(startTurn).toHaveBeenCalled();
      expect(host.getHistoryRange(meta.id,undefined,12,'message-1500')?.messages.some(message=>message.id==='message-1500')).toBe(true);
      await host.close(meta.id);
      host.open(meta);expect(host.entries.size).toBe(0);
      expect(host.getHistoryRange(meta.id)?.total).toBe(3001);
      expect(host.getHistoryRange(meta.id,undefined,12,'message-1500')?.messages.some(message=>message.id==='message-1500')).toBe(true);
    }finally{await host.closeAll();}
  });
  it('waits for cold-view repl disposal without blocking store release, and reports cleanup failure',async()=>{
    const {host,meta}=fixture();host.open(meta);
    let reject!:(error:Error)=>void;
    const disposal=new Promise<void>((_resolve,fail)=>{reject=fail;});
    vi.spyOn(getNodeReplManager(),'dispose').mockImplementationOnce(()=>disposal);
    const release=vi.spyOn(host.store,'release');
    let settled=false;
    const closing=host.close(meta.id);
    void closing.then(()=>{settled=true;},()=>{settled=true;});
    await vi.waitFor(()=>expect(release).toHaveBeenCalledWith(meta.id));
    expect(settled).toBe(false);expect(host.isOpen(meta.id)).toBe(false);
    reject(new Error('repl cleanup failed'));
    await expect(closing).rejects.toThrow('repl cleanup failed');
    expect(host.entries.size).toBe(0);await host.closeAll();
  });

  it('owns failed materialization cleanup, blocks reentry and makes close await the same release',async()=>{
    const {host,meta}=fixture();host.open(meta);
    const snapshot=vi.spyOn(host.store,'loadSnapshot').mockImplementationOnce(()=>{throw new Error('restore failed');});
    const original=host.store.release.bind(host.store);
    let finish!:()=>void;
    const gate=new Promise<void>(resolve=>{finish=resolve;});
    const release=vi.spyOn(host.store,'release').mockImplementationOnce(async id=>{await gate;await original(id);});
    expect(()=>host.materializeForExecution(meta.id)).toThrow('restore failed');
    expect(()=>host.materializeForExecution(meta.id)).toThrow('仍在清理');
    expect(snapshot).toHaveBeenCalledTimes(1);
    let closed=false;const closing=host.close(meta.id).then(()=>{closed=true;});
    await vi.waitFor(()=>expect(release).toHaveBeenCalledOnce());expect(closed).toBe(false);
    finish();await closing;expect(release).toHaveBeenCalledTimes(1);
    host.open(meta);expect(host.materializeForExecution(meta.id).messages).toHaveLength(3000);
    await host.closeAll();
  });
  it('keeps failed storage cleanup as a diagnostic barrier through closeAll',async()=>{
    const {host,meta}=fixture();host.open(meta);
    vi.spyOn(host.store,'loadSnapshot').mockImplementationOnce(()=>{throw new Error('restore failed');});
    vi.spyOn(host.store,'release').mockRejectedValueOnce(new Error('storage owner cleanup failed'));
    expect(()=>host.materializeForExecution(meta.id)).toThrow('restore failed');
    await vi.waitFor(()=>expect(()=>host.materializeForExecution(meta.id)).toThrow('storage owner cleanup failed'));
    expect(host.entries.size).toBe(0);
    await expect(host.closeAll()).rejects.toThrow('GUI session shutdown failed');
  });

});
