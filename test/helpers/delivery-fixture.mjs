/** Isolated Store + SQLite mailbox + real session commit boundary. No live user data or remote models. */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createTemporaryFixture } from './temporary-fixture.mjs';

export function deliveryFixture() {
  const fixture = createTemporaryFixture('muster-delivery-');
  const root = fixture.path, userData = path.join(root, 'userdata'), source = path.join(root, 'source');
  fs.mkdirSync(userData); fs.mkdirSync(source);
  const require = createRequire(import.meta.url), ts = require('typescript'), Module = require('node:module');
  const originalLoad = Module._load, originalTs = require.extensions['.ts'];
  fixture.defer(() => { Module._load = originalLoad; require.extensions['.ts'] = originalTs; });
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename
  }).outputText, filename);
  Module._load = function(request) {
    if (request === 'electron') return { app: { getPath: name => name === 'userData' ? userData : root, isReady: () => true },
      ipcMain: { handle() {}, on() {} } };
    return originalLoad.apply(this, arguments);
  };
  const load = file => require('../../src/' + file);
  const { Store } = load('main/store.ts');
  const { SessionsService } = load('main/sessions.ts');
  const { SessionPersister } = load('main/sessions/persister.ts');
  const { WorkerDeliveryService } = load('main/tasks/workerDelivery.ts');
  const { deliverAgentMessage } = load('main/messages/deliver.ts');
  const { attachMailboxWakes } = load('main/messages/wake.ts');
  const { runAsAgentWorkspace, runAsSchedulerTool } = load('main/agent/agentScope.ts');
  const { runWithDeliveryOrigin } = load('main/agent/orchestrator/deliveryOrigin.ts');
  const { sessionsHost } = load('main/capabilities/hosts/sessions.ts');
  const mailbox = load('main/metaAgent/messageStore.ts');
  const { sourcePathKey } = load('main/workspacePaths.ts');
  mailbox.setAgentMessagesUserDataDir(userData);
  const store = new Store();
  const ws = 'team', branch = 'branch-a';
  const workspace = { id: ws, name: 'Team', path: source, controlRoot: source, defaultRootId: 'src', rootsRevision: 1,
    roots: [{ id: 'src', path: source }] };
  const config = { get: () => ({ workspaces: [workspace], activeWorkspaceId: ws }) };
  const q = new Map(), messages = new Map(), entries = new Map();
  const schedulerSession = { sessionId: branch, requirement: id => q.get(id), putRequirement: (id, json) => q.set(id, json),
    deliverySource: id => messages.get(id) };
  const bucket = { schedulerSession };
  const sessions = Object.create(SessionsService.prototype);
  const listener = () => () => {};
  let gate = false;
  Object.assign(sessions, { sessions: [], endedRefs: [], removedListeners: [], config, workspaceIdFor: () => ws, resolveWorkspaceId: () => ws,
    get: id => sessions.peek(id), list: () => sessions.sessions, listForAgent: () => ({ sessions: sessions.sessions }),
    resolveSessionRef: ({ sessionId }) => ({ id: sessionId }), noteSchedulerDeliveryChange() {},
    dimGateLastRunAt: new Map(), deliveryGatePending: () => gate,
    persister: new SessionPersister(store, () => sessions.sessions),
    onLifecycle: listener, onPhaseFlip: listener, broadcast() {}, broadcastMessagesChanged() {}, persist() {}, emitRuntimeFacts() {},
    notify: { push() {} }, notifyBus: { report() {} }, archiveExecutionIds: () => [], isChatRuntime: runtime => runtime === 'pi',
    setPhase(id, phase) { sessions.peek(id).phase = { ...phase, ts: Date.now() }; },
    clearDimensionGates(id) { delete sessions.peek(id).dimensionGates; },
    transitionArchiveRows(rows) { for (const row of rows) sessions.setArchived(row.id, true); },
    startArchiveCleanup() {},
    setArchived(id, value) { sessions.peek(id).archived = value; },
    setLiveStatus(id, status) { sessions.peek(id).liveStatus = status; }
  });
  const ctx = { sessions, config, workspaces: { list: () => [workspace] },
    resolveBubbleWorkspaceId: () => ws, getWindow: () => null,
    agentSessions: { entries, isBusy: id => !!entries.get(id)?.busy, observe: () => undefined },
    orchestrator: { ensureBucket: () => bucket, onEvent: listener }
  };
  const service = ctx.workerDelivery = new WorkerDeliveryService(ctx);
  // Close admission for the fixture. Tests bind a specific wake explicitly without starting the application.
  const owner = attachMailboxWakes(ctx);
  owner();
  fixture.defer(async () => {
    await service.rounds.drain(); await owner.drain();
    store.flushSync(); mailbox.resetMessageStoreChainsForTest();
  });
  const scheduler = (fn, input, selected = bucket, remote = false) => runAsAgentWorkspace(ws,
    () => runAsSchedulerTool(() => runWithDeliveryOrigin(selected, ws, randomUUID(), input, remote, fn)));
  const create = (id, runtime = 'pi', notice = 'enabled') => {
    const row = { id, name: id, type: 'terminal', workspaceId: ws, runtime, createdAt: Date.now(), lifecycle: 'idle',
      cwd: source, sourceRoot: { rootId: 'src', path: source, cwd: source, physicalPath: sourcePathKey(source) },
      meta: { workerCompletionNotice: notice }, workerDelivery: { assignmentId: 'worker:' + id,
        revision: 1, round: 1, review: 'working', deliveryRef: randomUUID(),
        origin: { requestId: id, schedulerSessionId: branch, inputId: 'worker-task-' + id } } };
    sessions.sessions.push(row);
    return row;
  };
  const begin = async row => {
    const d = row.workerDelivery, reply = randomUUID(), turn = randomUUID();
    entries.set(row.id, { busy: true, assistant: { id: reply }, activeExecutionTurnId: turn });
    return service.rounds.beginGui(row.id, d.origin.wakeId ?? d.origin.inputId, reply, turn, false);
  };
  const flush = row => service.rounds.run(row.id, async () => {});
  const finish = async (row, phase = 'done', status = 'completed', reverse = false) => {
    const entry = entries.get(row.id);
    const settle = () => {
      entry.busy = false;
      service.observeGuiTurn(row.id, () => ({ messageId: entry.assistant.id, status, finishedAt: Date.now() }));
    };
    if (reverse) settle();
    if (phase) {
      sessions.setPhase(row.id, { value: phase, source: 'model' });
      service.rounds.declare(row, phase);
    }
    if (!reverse) settle();
    await flush(row);
  };
  const review = (row, decision, extra = {}) => scheduler(() => sessionsHost['sessions.review'](ctx,
    { sessionId: row.id, decision, deliveryRef: row.workerDelivery.deliveryRef, ...extra }));
  const handoff = (row, extra = {}) => deliverAgentMessage(ctx, { from: row.id, to: 'scheduler', kind: 'handoff',
    text: 'Report from ' + row.id, workspaceId: ws, ...extra });
  const ledger = () => mailbox.readAgentMessageLedger('', ws).messages;
  return Object.assign(fixture, { ctx, load, root, source, store, mailbox, ws, branch, scheduler, schedulerSession, messages,
    sessions, service, sessionsHost, entries, create, begin, finish, review, flush, handoff, ledger, setGate: v => { gate = v; } });
}
