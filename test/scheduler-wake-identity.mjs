/** Offline regression for both production failures. SQLite, the wake service,
 * recipient turn, catalog, Worker routing and delivery decisions are real. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setImmediate as next } from 'node:timers/promises';
import { deliveryFixture } from './helpers/delivery-fixture.mjs';

const Module = createRequire(import.meta.url)('node:module');
const original = Module._load;
let provider;
Module._load = function (request, parent) {
  if (parent?.filename.endsWith(path.join('tasks', 'workerRoutingCatalog.ts')) && request === '../agentSession/drivers/codex/models') {
    return { codexModelCatalogRevision: () => 1, listCodexModels: async () => ({ ok: true, source: 'app-server',
      defaultModelId: 'mock', items: [{ id: 'mock', displayName: 'mock' }] }) };
  }
  if (parent?.filename.endsWith(path.join('orchestrator', 'turnExecution.ts'))) {
    if (request === '../providers/piProvider') return { runPiProvider: args => provider(args) };
    if (request === './memoryInjection') return { composeReadPathTurnText: async (_ctx, _bucket, _ws, text) => text };
    if (request === './planModes') return { bindModeController() {} };
    if (request === '../providers/modeExtension') return { getModeController() {} };
  }
  return original.apply(this, arguments);
};
using loader = { [Symbol.dispose]() { Module._load = original; } };
await using f = deliveryFixture();
const { ws, ctx, sessions, source, create, load, root, branch, schedulerSession } = f;
const data = path.join(root, 'userdata');
const { attachResumeWait } = load('main/resumeWait/runtime.ts');
const { EventLog } = load('main/awareness/eventLog.ts');
const { EventRouter } = load('main/awareness/eventRouter.ts');
const { startTurn } = load('main/agent/orchestrator/turnExecution.ts');
const { initialCompactBreakerState } = load('shared/compactBreaker.ts');
const { executeSchedulerCatalogTool } = load('main/agent/providers/schedulerCatalogTool.ts');
const { schedulerProjectedCatalog } = load('main/capabilities/catalog/projectedCatalog.ts');
const { buildProjectedGuiTools } = load('main/agentSession/tools/projectedGuiTools.ts');
const { catalogHostTool } = load('main/agentSession/tools/catalogHostTools.ts');
const { createGuiHostToolGateway } = load('main/agentSession/tools/gateway.ts');
const { runWithDeliveryOrigin } = load('main/agent/orchestrator/deliveryOrigin.ts');
const { currentAgentSessionId, currentExecution, runAsAgentSession } = load('main/agent/agentScope.ts');
const { currentToolInvocation } = load('main/runtimeKernel/toolInvocation.ts');
const { currentTurnUserText, runWithTurnUserText, runAsNonUserTurn } = load('main/agent/turnScope.ts');
const { resolveSessionTarget } = load('main/sessions/targets.ts');
const { mintWorkerReference } = load('main/tasks/workerRouting.ts');
const { MailboxWakes } = load('main/messages/wake.ts');
const { semanticOperationsFor } = load('main/runtimeKernel/semanticOperations.ts');
const log = new EventLog(data);
f.defer(() => log.close());
ctx.eventRouter = new EventRouter(log, async () => {});
ctx.desktopEpochs = { currentBinding: () => null };
ctx.ui = { setBubble() {} };
ctx.usage = { recordSessionActivity() {}, recordDispatchTurn() {} };
ctx.notify = { push() {} };
const bucket = ctx.orchestrator.ensureBucket(ws);
schedulerSession.getHarnessCheckpoint = () => undefined;
Object.assign(bucket, { display: [], busy: false, queue: [], mode: 'default', compactBreaker: initialCompactBreakerState() });
const o = Object.assign(ctx.orchestrator, { ctx, isBusy: () => bucket.busy, getHumanWait() {},
  autoRetryTimers: new Map(), autoRetryAttempts: new Map(), emit() {}, invalidatePiSession() {}, persistBucket() {},
  abortPendingAsk() {}, getThinkingLevel: () => null, maybeAutoCompact() {}, scheduleTranscriptIndex() {} });
const runtimes = ['pi', 'codex-gui'].map(id => ({ id, enabled: true, surface: 'chat' }));
ctx.runtimes = { list: () => runtimes, get: id => runtimes.find(r => r.id === id) };
Object.assign(ctx.agentSessions, { getDriver() {}, async validateLaunchModel() {},
  describeModelParameters: async request => ({ ...request, parameters: [] }), send: async () => ({ ok: true }) });
const launches = [];
Object.assign(sessions, { isChatRuntime: id => !!ctx.runtimes.get(id), listByWorkspace: () => sessions.list(),
  select() {}, onSessionRemoved: () => () => {}, ensureStatusToken() {}, clearDonePhase() {},
  setOrchestrated(id, value) { sessions.peek(id).orchestrated = value; },
  async createTerminal(input) {
    const execution = currentExecution();
    launches.push({ execution, invocation: currentToolInvocation() });
    const session = { ...input, id: input.reservedSessionId, type: 'terminal', launchKind: 'agent',
      lifecycle: 'idle', sourceRoot: input.capturedSource };
    sessions.sessions.push(session);
    return session;
  } });
const target = await resolveSessionTarget(ctx.config.get(), { workspaceId: ws, rootId: 'src' });
const { targetRef } = await mintWorkerReference(ctx, target, { harnessId: 'codex', runtimeId: 'codex-gui',
  surface: 'gui', model: { providerId: 'codex-gui', modelId: 'mock' } });
const sender = create('sender', 'pi', 'silent');
const targets = [create('wait-review', 'pi', 'silent'), create('mail-review', 'pi', 'silent')];
for (const target of targets) { await f.begin(target); await f.finish(target); }
const projected = schedulerProjectedCatalog();
let sequence = 0;
const tool = (name, args) => executeSchedulerCatalogTool(ctx, projected, name, args, {
  workspace: { workspaceId: ws, cwd: source, sourceRootId: 'src' }, callerId: branch, callId: 'scheduler-' + ++sequence
});
const checks = [];
provider = async args => {
  assert.equal(currentAgentSessionId(), undefined);
  assert.equal(currentTurnUserText(), undefined);
  assert.equal(currentToolInvocation(), undefined);
  if (args.notification) {
    const batch = await args.notification.prepare();
    assert.match(batch.content, /\[续接\]/u);
    await args.notification.accepted(batch);
    args.notification.started(batch);
  }
  const row = targets[checks.length];
  await runAsNonUserTurn(async () => {
    const created = await tool('host.sessions.create', { target: { targetRef }, task: 'offline assignment', isolation: 'shared' });
    const reviewed = await tool('host.sessions.review', { sessionId: row.id, decision: 'verified', deliveryRef: row.workerDelivery.deliveryRef });
    checks.push({ created, reviewed, row, turnId: args.assistant.id });
  });
};
const first = Promise.withResolvers();
let active;
o.send = async (text, workspaceId, images, opts) => {
  if (!opts.beforeStart()) return opts.onSkipped();
  assert.equal(currentAgentSessionId(), undefined);
  assert.equal(currentToolInvocation(), undefined);
  active = startTurn(o, bucket, workspaceId, text, images, true, opts.notification, undefined, opts.messageId);
  if (!opts.notification) opts.onAccepted();
  await active;
  first.resolve();
};
f.defer(attachResumeWait(ctx, data));
await next();
const wait = await runWithDeliveryOrigin(bucket, ws, 'arm', undefined, false, () =>
  tool('host.waitFor', { condition: { kind: 'mail', from: sender.id }, note: 'verify the result' }));
assert.ok(wait.ok, wait.error);
await next();
const gui = { sessionId: sender.id, cwd: source, getTurnId: () => 'sender-turn',
  getPolicyState: () => ({ mode: 'auto', planExecuting: false }), requestApproval: async () => ({ approved: true }) };
const hostTools = buildProjectedGuiTools(ctx, { ...gui, hostTools: [catalogHostTool(ctx, 'sessions.message')] });
const gateway = createGuiHostToolGateway({ ...gui, hostTools });
const sent = await runWithTurnUserText('private to sender', () => gateway.invoke('host.mail.send',
  { to: 'scheduler', text: 'worker reply' }, { id: 'worker-mail' }));
assert.ok(sent.ok, sent.text);
await Promise.race([first.promise, new Promise((_, reject) =>
  setTimeout(() => reject(new Error('wake timed out')), 4000).unref())]);
assert.equal(bucket.display.at(-1).error, undefined);
assert.equal(ctx.resumeWait.store.get(wait.result.id).state, 'consumed');
assert.equal(checks.length, 1);
const ordinary = new MailboxWakes(ctx);
try {
  await runAsAgentSession(sender.id, () => ordinary.flush('orchestrator:' + ws, ws));
  await active;
  assert.equal(bucket.display.at(-1).error, undefined);
  assert.ok(f.ledger().find(item => item.id === JSON.parse(sent.text).result.messageId)?.notifiedAt);
} finally { ordinary.dispose(); }

assert.equal(checks.length, 2);
for (const [i, { created, reviewed, row, turnId }] of checks.entries()) {
  assert.ok(created.ok, created.error);
  assert.ok(reviewed.ok, reviewed.error);
  assert.equal(row.workerDelivery.review, 'verified');
  const worker = sessions.peek(created.result.sessionId);
  assert.equal(worker.runtime, 'codex-gui');
  assert.equal(worker.orchestrated, true);
  assert.equal(worker.parentSessionId, undefined);
  const { execution, invocation } = launches[i];
  assert.deepEqual([execution.principal.kind, execution.principal.workspaceId, execution.principal.schedulerSessionId],
    ['scheduler', ws, branch]);
  assert.equal(execution.cause.kind, 'wake');
  assert.equal(execution.turnId, turnId);
  assert.equal(invocation.sessionId, 'orchestrator:' + ws);
  assert.match(invocation.toolCallId, /^scheduler-/);
  assert.throws(() => execution.assertCurrent(), /ended/);
}
await semanticOperationsFor(ctx, 'orchestrator:' + ws, data).fact('fixture.finished', 'end', [], {});
console.log('scheduler-wake-identity: Worker mail → waitFor / ordinary wake → cross-Harness launch and review passed');
