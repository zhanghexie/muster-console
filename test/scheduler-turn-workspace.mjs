/** Actual runTurn holds all roots before recall awaits and cleans up a failed recall. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = createFixtureDirectory(repo, 'scheduler-turn-');
const compiled = path.join(temp, 'compiled');
const compile = createSharedCompiler(repo, compiled);
const entry = compile('main/agent/orchestrator/turnExecution.ts');
const boundary = (rel, code) => fs.writeFileSync(path.join(compiled, rel), code);
/** 只覆盖测试控制的入口，其余导出转发真实模块：源码里的值/类型导入都要能在链接期解析。 */
const boundaryFromReal = (rel, code) => {
  const real = compile(rel.replace(/\.mjs$/, '.ts'));
  const copy = path.join(path.dirname(real), `${path.basename(real, '.mjs')}.real.mjs`);
  fs.copyFileSync(real, copy);
  boundary(rel, `export * from './${path.basename(copy)}';\n${code}`);
};
boundary('main/agent/providers/piProvider.mjs', 'export const abortPiTurn = () => {}; export const disposePiSessionResources = async () => {}; export const runPiProvider = args => globalThis.__schedulerFixtureRun(args);');
boundaryFromReal('main/agent/providers/modeExtension.mjs', 'export const getModeController = () => globalThis.__schedulerFixtureMode;');
boundaryFromReal('main/capabilities/executor.mjs', `
  import { currentToolInvocation } from '../runtimeKernel/toolInvocation.mjs';
  export const executeTool = () => ({ ok: true, result: currentToolInvocation() });`);
boundary('main/agent/orchestrator/planModes.mjs', 'export const bindModeController = () => {}; export const updatePlanCard = () => {};');
boundary('main/agent/orchestrator/turnGate.mjs', 'export const releaseTurnGate = () => {};');
boundary('main/agent/orchestrator/memoryInjection.mjs', 'export const composeReadPathTurnText = (...args) => globalThis.__schedulerFixtureRecall(...args);');
boundary('main/turnChanges/runtime.mjs', 'export const turnChanges = () => ({ begin: (_owner, messageId) => ({ summary: {id: messageId, state: "collecting", files: [], warnings: []}, ready: Promise.resolve(), finish: async () => ({id: messageId, state: "ready", files: [], warnings: []}) }) });');
// 桶生命周期的附件清理是外部边界；本夹具不启动 Electron 或附件 Worker。
const { app } = await import(pathToFileURL(path.join(compiled, 'node_modules/electron/index.cjs')).href);
app.getPath = () => temp;
boundaryFromReal('main/attachments/service.mjs', 'export const clearAttachments = () => {};');
const { startTurn, retry, recallAborted } = await import(pathToFileURL(entry).href);
const scope = await import(pathToFileURL(compile('main/agent/agentScope.ts')));
const memory = await import(pathToFileURL(compile('main/agent/turnScope.ts')));
const invocation = await import(pathToFileURL(compile('main/runtimeKernel/toolInvocation.ts')));
const fromWorker = run => scope.runAsAgentWorkspace('sender-ws', () => scope.runAsAgentSession('sender', () =>
  memory.runWithTurnUserText('private to sender', () => invocation.runWithToolInvocation({
    sessionId: 'sender', turnId: 'sender-turn', toolCallId: 'sender-call'
  }, run))));
const inherited = () => [scope.currentAgentSessionId(), memory.currentTurnUserText(), invocation.currentToolInvocation()];
const { ensureBucket } = await import(pathToFileURL(compile('main/agent/orchestrator/buckets.ts')).href);
const { workspaceRootUsesFor } = await import(pathToFileURL(compile('main/workspaceRootUses.ts')).href);
const { getActiveSchedulerContext } = await import(pathToFileURL(compile('main/agent/schedulerWorkspaceContext.ts')).href);
const { initialCompactBreakerState } = await import(pathToFileURL(compile('shared/compactBreaker.ts')).href);
try {
  const a = path.join(temp, 'a'); const b = path.join(temp, 'b'); fs.mkdirSync(a); fs.mkdirSync(b);
  const ws = { id: 'ws', name: 'Project', path: a, controlRoot: a, defaultRootId: 'a', rootsRevision: 1,
    roots: [{ id: 'a', path: a }, { id: 'b', path: b }] };
  const cfg = { workspaces: [ws], activeWorkspaceId: 'elsewhere' }; const config = { get: () => cfg };
  const bucket = { display: [], busy: false, resetPiOnNextSend: true, queue: [], mode: 'default',
    compactBreaker: initialCompactBreakerState() };
  const events = []; let invalidations = 0;
  const o = { ctx: { config, usage: { recordSessionActivity(id, info) { events.push({ activityId: id, ...info }); }, recordDispatchTurn() {} }, ui: { setBubble() {} }, notify: { push: event => events.push(event) } },
    autoRetryTimers: new Map(), autoRetryAttempts: new Map(), emit: (name, event) => events.push({ name, ...event }),
    invalidatePiSession() { invalidations++; }, abortPendingAsk() {}, persistBucket() {}, getThinkingLevel: () => null,
    scheduleTranscriptIndex() {}, maybeAutoCompact() {} };
  let rejectRecall; let providerCalls = 0;
  globalThis.__schedulerFixtureRecall = () => new Promise((_, reject) => { rejectRecall = reject; });
  globalThis.__schedulerFixtureRun = () => { providerCalls++; };
  const originalEmit = o.emit; let settled = 0;
  o.emit = () => { throw new Error('assistant append refused'); };
  await assert.rejects(startTurn(o, bucket, 'ws', '', undefined, true, { settled() { settled++; } }), /assistant append refused/);
  assert.deepEqual(bucket.display, []); assert.equal(bucket.streamingAssistant, undefined);
  assert.equal(providerCalls, 0); assert.equal(settled, 1, 'failed initial append releases native receipt waiter');
  o.emit = originalEmit;
  const failedTurn = startTurn(o, bucket, 'ws', 'memory failure');
  assert.equal(bucket.busy, true);
  assert.deepEqual(workspaceRootUsesFor(config).list('ws').map(use => use.rootId).sort(), ['a', 'b'], 'registered synchronously before recall');
  await new Promise(resolve => setImmediate(resolve));
  // b25fea0b 已把改动审阅从调度器移到会话宿主：调度器只发布派发消息，不再挂 turnChanges。
  const dispatch = bucket.display.at(-1);
  assert.equal(bucket.streamingAssistant, dispatch, 'the live dispatch message is owned by the bucket before recall/provider work');
  assert.equal(dispatch.turnChanges, undefined, 'scheduler dispatch no longer publishes turn-change review metadata');
  assert.ok(events.some(e => e.name === 'agent:message' && e.id === dispatch.id), 'publish the dispatch message before recall/provider work');
  rejectRecall(new Error('fixture recall failed'));
  await failedTurn;
  assert.equal(bucket.busy, false, 'recall rejection is inside the turn cleanup');
  assert.equal(bucket.display.at(-1).error, 'fixture recall failed'); assert.equal(providerCalls, 0);
  assert.ok(invalidations > 0); assert.equal(bucket.resetPiOnNextSend, true, 'failed new conversation retries as new');
  assert.equal(workspaceRootUsesFor(config).list('ws').length, 0); assert.equal(getActiveSchedulerContext(config, 'ws'), undefined);

  let finishRecall; let received;
  let recallCaller, providerCaller;
  globalThis.__schedulerFixtureRecall = () => new Promise(resolve => { recallCaller = inherited(); finishRecall = resolve; });
  globalThis.__schedulerFixtureRun = args => { received = args.workspaceContext; providerCaller = inherited(); };
  const turn = fromWorker(() => startTurn(o, bucket, 'ws', 'original source'));
  await new Promise(resolve => setImmediate(resolve));
  ws.path = b; ws.defaultRootId = 'b'; ws.roots.reverse(); ws.rootsRevision++;
  finishRecall('with recall'); await turn;
  assert.deepEqual(recallCaller, [undefined, undefined, undefined], 'even the first await belongs to the recipient');
  assert.deepEqual(providerCaller, [undefined, undefined, undefined], 'a Worker wake cannot become the tool caller');
  assert.equal(received.cwd, a, 'configuration changes during recall do not redirect cwd');
  assert.equal(received.controlRoot, a); assert.equal(received.rootsRevision, 1);
  assert.equal(workspaceRootUsesFor(config).list('ws').length, 0); assert.equal(bucket.busy, false);

  // Exercise the real scheduler turn boundary with a deterministic provider receipt.
  const worker = { workspaceId: 'ws', id: 'w1', meta: { workerCompletionNotice: 'enabled' },
    workerDelivery: { assignmentId: 'worker:w1', round: 1, revision: 1, deliveryRef: 'v1', review: 'pending',
      origin: { schedulerSessionId: 'branch' }, mail: { messageId: 'formal-letter' } } };
  o.ctx.sessions = { schedulerDeliveryPage: () => ({ rows: [worker] }), peek: () => worker };
  bucket.schedulerSession = { sessionId: 'branch', getHarnessCheckpoint() {} };
  const history = [], engineInputs = [];
  const pi = { sessionManager: { getEntries: () => history } };
  globalThis.__schedulerFixtureRecall = async (_ctx, _bucket, _ws, text) => 'recall ' + text;
  globalThis.__schedulerFixtureRun = args => {
    args.setSession(pi);
    const text = args.deliveryDelta.preparePi(pi, args.text);
    engineInputs.push([args.originalUserText, text]);
    const message = { role: 'user', content: text };
    args.deliveryDelta.observePi({ type: 'message_end', message });
    history.push({ type: 'message', message });
    args.deliveryDelta.observePi({ type: 'agent_settled' });
  };
  const { semanticOperationsFor } = await import(pathToFileURL(compile('main/runtimeKernel/semanticOperations.ts')));
  const journal = semanticOperationsFor(o.ctx, 'orchestrator:ws', temp);
  const wake = 'mailbox-wake-exact';
  await journal.run('mailbox.wake', wake, ['formal-letter'], async () => {
    await startTurn(o, bucket, 'ws', 'check mailbox', undefined, true, undefined, undefined, wake);
    return true;
  }, Boolean);
  await startTurn(o, bucket, 'ws', 'original request');
  await startTurn(o, bucket, 'ws', 'next request');
  assert.deepEqual(engineInputs[0], [undefined, 'recall check mailbox'], 'this formal letter is already the cause of the wake');
  assert.equal(engineInputs[1][0], 'original request');
  assert.match(engineInputs[1][1], /sessionId=w1 R1\/V1[\s\S]*recall original request$/);
  assert.deepEqual(engineInputs[2], ['next request', 'recall next request'], 'successful receipt is reused in the next turn');
  assert.ok(!JSON.stringify(bucket.display).includes('delivery-delta'));
  const { executeSchedulerCatalogTool } = await import(pathToFileURL(compile('main/agent/providers/schedulerCatalogTool.ts')));
  let remoteInput, toolIdentity;
  globalThis.__schedulerFixtureRun = async args => {
    remoteInput = [args.originalUserText, args.deliveryDelta.preparePi(pi, args.text)];
    toolIdentity = (await executeSchedulerCatalogTool(o.ctx, [], 'fixture-tool', { remoteScope: 'forged' },
      { workspace: args.workspaceContext, callerId: 'fixture', callId: 'actual-call' })).result;
  };
  const pairing = 'a'.repeat(64);
  o.ctx.isRemoteDeliveryAuthorized = grant => grant === pairing;
  await startTurn(o, bucket, 'ws', 'remote task', undefined, false, undefined, undefined, 'remote-message',
    { remoteScope: pairing, assistantId: 'remote-assistant', signal: new AbortController().signal, settle() {} });
  assert.deepEqual(remoteInput, [undefined, 'recall remote task']);
  assert.equal(toolIdentity.remoteScope, pairing);
  assert.equal(toolIdentity.remote, true);
  assert.equal(toolIdentity.schedulerSessionId, 'branch');
  assert.equal(toolIdentity.turnId, 'remote-assistant');
  assert.ok(!JSON.stringify(bucket.display).includes(pairing));
  const { messagingTurnIdentity } = await import(pathToFileURL(compile('main/messaging/sessionAuthority.ts')));
  const { currentDeliveryTurn, deliveryDigest } = await import(pathToFileURL(compile('main/agent/orchestrator/deliveryOrigin.ts')));
  const identity = messagingTurnIdentity('paired-request');
  const literal = '  Never publish.\r\nOnly show the report to me.  ';
  let observed;
  globalThis.__schedulerFixtureRun = async args => {
    assert.equal(args.originalUserText, undefined, 'paired input grants no desktop identity');
    observed = currentDeliveryTurn('ws');
  };
  await startTurn(o, bucket, 'ws', literal, undefined, false, undefined, undefined, identity.userMessageId,
    { remoteScope: pairing, assistantId: identity.assistantMessageId, signal: new AbortController().signal, settle() {} });
  assert.equal(observed.userInputId, identity.userMessageId);
  assert.equal(observed.userInputDigest, deliveryDigest(literal), 'pin pre-injection text, never the engine prefix');
  assert.equal(observed.remoteScope, pairing);
  assert.ok(!JSON.stringify(bucket.display).includes(pairing));
  delete bucket.schedulerSession;
  bucket.piSession = null;

  bucket.display = [
    { id: 'human', role: 'user', content: 'OLDER HUMAN REQUEST MUST NOT REPLAY', createdAt: 1 },
    { id: 'human-done', role: 'assistant', content: 'done', createdAt: 2 },
    { id: 'activity', role: 'user', host: true, content: '收到 3 条 RSS 更新', createdAt: 3 },
    { id: 'host-failed', role: 'assistant', hostEvent: 'consumed', content: '', error: 'fixture failed', createdAt: 4 }
  ];
  o.ensureBucket = () => bucket;
  o.buckets = new Map([['ws', bucket]]);
  let retryInput;
  globalThis.__schedulerFixtureRecall = async (_ctx, _bucket, _ws, text) => text;
  globalThis.__schedulerFixtureRun = args => { retryInput = args; providerCaller = inherited(); };
  assert.equal((await fromWorker(async () => retry(o, 'ws'))).accepted, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(providerCaller, [undefined, undefined, undefined], 'retry uses the same clean boundary as send');
  assert.equal(retryInput.turnKind, 'host');
  assert.equal(retryInput.originalUserText, undefined);
  assert.match(retryInput.text, /继续处理刚才未完成的宿主事件/);
  assert.ok(!retryInput.text.includes('OLDER HUMAN REQUEST'));
  assert.equal(bucket.display.at(-1).hostEvent, 'consumed', 'retry keeps autonomous provenance');
  bucket.display.at(-1).error = 'not submitted'; bucket.display.at(-1).hostEvent = 'pending';
  assert.equal(retry(o, 'ws').accepted, false, 'pending durable event must not replay an older human turn');

  const priorSteps = [{ text: 'old plan', done: false }];
  globalThis.__schedulerFixtureMode = { planSteps: priorSteps };
  bucket.display = [
    { id: 'plan', role: 'assistant', content: '', plan: { status: 'pending', active: false, steps: [{ text: 'retained plan', done: false }] } },
    { id: 'recall-user', role: 'user', content: 'edit this' },
    { id: 'recall-aborted', role: 'assistant', content: '', aborted: true }
  ];
  const beforeRecall = JSON.stringify(bucket.display);
  bucket.schedulerSession = { recordEdit() { throw new Error('recall append refused'); } };
  assert.throws(() => recallAborted(o, 'ws', 'recall-user'), /recall append refused/);
  assert.equal(globalThis.__schedulerFixtureMode.planSteps, priorSteps, 'failed durable recall must not mutate the execution controller');
  assert.equal(JSON.stringify(bucket.display), beforeRecall);
  bucket.schedulerSession.recordEdit = () => {};
  assert.equal(recallAborted(o, 'ws', 'recall-user').text, 'edit this');
  assert.deepEqual(globalThis.__schedulerFixtureMode.planSteps, [{ text: 'retained plan', done: false }]);
  assert.deepEqual(bucket.display.map(message => message.id), ['plan']);
  delete bucket.schedulerSession;

  const now = Date.now();
  const completed = { id: 'done', role: 'assistant', content: '', createdAt: now - 1, turnChanges: { id: 'complete', state: 'ready', files: [], warnings: [] } };
  const interrupted = { id: 'stopped', role: 'assistant', content: '', createdAt: now, turnChanges: { id: 'pending', state: 'collecting', files: [], warnings: [] } };
  const { SchedulerSessionAdapter } = await import(pathToFileURL(compile('main/runtimeKernel/schedulerSession.ts')).href);
  const seeded = new SchedulerSessionAdapter(temp, 'restored', { display: [completed, interrupted], api: [] });
  try { await seeded.flush('fixture'); } finally { seeded.close(); }
  const restored = { ...o, buckets: new Map(), modes: {}, models: {}, thinkings: {}, ctx: { ...o.ctx, store: { loadChat: () => { throw new Error('legacy read forbidden'); } } } };
  const restoredBucket = ensureBucket(restored, 'restored');
  try {
    assert.deepEqual(restoredBucket.display[0], completed, 'settled snapshots retain their state');
    assert.equal(restoredBucket.display[1].turnChanges.state, 'error', 'restart must settle a dispatch capture that cannot finish');
    assert.ok(restoredBucket.display[1].turnChanges.warnings.includes('上次改动采集中断，没有可用的回退快照'));
    assert.equal(interrupted.turnChanges.state, 'collecting', 'restore does not mutate the saved input');
    await restoredBucket.schedulerSession.flush('fixture');
  } finally { restoredBucket.schedulerSession.close(); }
  const reloaded = new SchedulerSessionAdapter(temp, 'restored', { display: [], api: [] });
  try { assert.equal(reloaded.snapshot().display[1].turnChanges.state, 'error', 'restart sanitation is itself durable'); }
  finally { reloaded.close(); }
  assert.ok(events.some(e => e.activityId === 'scheduler:ws' && e.workspaceId === 'ws'), '调度回合记录实际工作区的活跃会话');
  // Wait for the turn's asynchronous facts before removing the log directory.
  await journal.fact('fixture.finished', 'finish', [], {});
  console.log('scheduler-turn-workspace: recall waits, cleanup, immutable roots, live capture identity and interrupted restore passed');
} finally {
  delete globalThis.__schedulerFixtureRecall; delete globalThis.__schedulerFixtureRun; delete globalThis.__schedulerFixtureMode;
  fs.rmSync(temp, { recursive: true, force: true });
}
