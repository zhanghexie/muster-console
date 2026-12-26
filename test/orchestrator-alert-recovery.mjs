/** Pump → event-log private tables → real mailbox. Synthetic userData only. */
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-orch-alerts-'));
const compile = createSharedCompiler(root, tmp);
const load = rel => import(pathToFileURL(compile('main/' + rel + '.ts')).href);
const { OrchestratorEventPump } = await load('orchestrator/events');
const { AlertOutbox } = await load('orchestrator/alertOutbox');
const { EventLog } = await load('awareness/eventLog');
const { userDataStorage } = await load('runtimeKernel/storageRootResolver');
const { sqliteFilePath } = await load('sqliteFilePath');
const { agentMailIdForKey } = await load('messages/deliver');
const { holdMailboxWake } = await load('messages/wake');
const { runAsSchedulerTool } = await load('agent/agentScope');
const { bindWorkflowRuntime } = await load('workflow/runtimeRef');
const mail = await load('metaAgent/messageStore');

const pumps = [];
const ages = [];
channel('muster:scheduler-delivery').subscribe(event => { if (event.kind === 'alerts') ages.push(event); });
function setup(id) {
  const dir = path.join(tmp, id);
  const workspace = { id, path: dir };
  const config = { workspaces: [workspace], closedWorkspaces: [] };
  const sessions = [];
  const state = { now: 32 * 60_000, busy: false, taps: 0, policies: 0, sends: 0, modelCalls: 0 };
  let changed;
  const timers = new Set();
  const ctx = {
    config: { get: () => config, onChanged(fn) { changed = fn; return () => { changed = undefined; }; } },
    sessions: { get: sid => sessions.find(s => s.id === sid), listByWorkspace: () => sessions, list: () => sessions,
      broadcastMessagesChanged() { state.sends++; } },
    workspaces: { list: () => config.workspaces },
    orchestrator: { isBusy: () => state.busy, send: async () => { state.modelCalls++; } }
  };
  mail.setAgentMessagesUserDataDir(dir);
  holdMailboxWake(ctx, 'orchestrator:' + id, id);
  function start() {
    const pump = new OrchestratorEventPump({
      ctx, now: () => state.now, guardStateDir: dir, setInterval: () => 0, clearInterval() {},
      setTimeout(fn, ms) { const timer = { fn, ms }; timers.add(timer); return timer; },
      clearTimeout: timer => timers.delete(timer),
      onPolicyDecision: () => { state.policies++; },
      policyFor: () => ({ version: 1, timing: {}, guards: {},
        rules: [{ id: 'extra', match: { kind: 'commit' }, action: 'digest' }] })
    });
    pumps.push(pump);
    pump.addTap(() => { state.taps++; });
    pump.start();
    return pump;
  }
  const inbox = () => mail.readAgentMessageLedger('', id).messages.map(entry => ({
    id: entry.id, from: entry.from, to: entry.to, text: mail.readAgentMessageBody('', id, entry)
  }));
  const worker = (sid, extra = {}) => {
    const row = { id: sid, name: sid, workspaceId: id, type: 'terminal', launchKind: 'agent',
      lifecycle: 'working', orchestrated: true, ...extra };
    sessions.push(row);
    return row;
  };
  const enqueue = (pump, key) => pump.enqueue({ kind: 'merge_blocked', workspaceId: id, detail: key, extraKey: key });
  return { dir, ctx, state, timers, start, inbox, worker, config, workspace, enqueue, changed: () => changed?.() };
}

async function expectFault(fn) {
  const errors = [];
  const original = console.error;
  try {
    console.error = (...args) => { errors.push(args.map(String).join(' ')); };
    await fn();
  } finally { console.error = original; }
  assert.ok(errors.some(line => line.includes('[orch-events]')), 'faults must produce a host diagnostic');
}

try {
  // Same two guards as the original reproduction. No second tap, subscription
  // match or heartbeat when recovery loads a batch and honours the old deadline.
  {
    const ws = 'window';
    const f = setup(ws);
    const stale = f.worker('stale');
    f.worker('waiting', { lifecycle: 'idle', phase: { value: 'needs_you', ts: 1 } });
    const log = new EventLog(f.dir);
    let p = f.start();
    p.tickGuards();
    assert.equal([...f.timers][0].ms, 25_000);
    const accepted = p.peek(ws);
    assert.equal(accepted.length, 2);
    assert.equal(log.latestCursor(), 0);
    log.prune(f.state.now + 120 * 60 * 60_000);
    log.close();
    await p.shutdown();
    f.state.now += 8_000;
    p = f.start();
    assert.equal([...f.timers][0].ms, 17_000);
    p.tickGuards();
    assert.deepEqual(p.peek(ws), accepted);
    assert.equal(f.state.taps, 2);
    assert.equal(f.state.policies, 2);
    f.state.busy = true;
    assert.equal(await p.flush(ws), 'hold');
    f.state.busy = false;
    assert.equal(await runAsSchedulerTool(() => p.flush(ws)), 'send');
    assert.equal(f.inbox().length, 1);
    assert.equal(f.inbox()[0].from, 'host', 'background sends must not inherit a tool identity');
    assert.equal(f.inbox()[0].to, 'orchestrator:' + ws);
    await p.shutdown();
    p = f.start();
    p.tickGuards();
    assert.equal(p.peek(ws).length, 0, 'acknowledged guards stay quiet');
    stale.lastOutputAt = f.state.now;
    p.tickGuards();
    f.state.now += 16 * 60_000;
    p.tickGuards();
    assert.equal(p.peek(ws).length, 1);
    assert.notEqual(p.peek(ws)[0].id, accepted.find(a => a.sessionId === stale.id).id);
    assert.equal(f.state.modelCalls, 0);
    await p.shutdown();
  }

  // Force a failure before storage. New arrivals remain distinct. A restart
  // sends byte-identical text with its original key and independent digest.
  {
    const ws = 'sealed';
    const f = setup(ws);
    let p = f.start();
    f.enqueue(p, 'first');
    p.enqueue({ kind: 'commit', workspaceId: ws, detail: 'digest' });
    f.ctx.workspaces.list = () => [];
    await expectFault(async () => assert.equal(await p.flush(ws), 'hold'));
    f.enqueue(p, 'second');
    const db = new AlertOutbox(f.dir);
    const frozen = db.batch(ws);
    assert.match(frozen.text, /digest/);
    assert.doesNotMatch(frozen.text, /second/);
    db.close();
    await p.shutdown();
    f.ctx.workspaces.list = () => [f.workspace];
    p = f.start();
    assert.equal(await p.flush(ws), 'send');
    assert.equal(f.inbox()[0].id, agentMailIdForKey('host', 'orchestrator:' + ws, frozen.key));
    assert.equal(f.inbox()[0].text, frozen.text);
    assert.equal(await p.flush(ws), 'send');
    assert.match(f.inbox()[1].text, /second/);
    assert.doesNotMatch(f.inbox()[1].text, /first|digest/);
    await p.shutdown();
  }

  // Simulate an exit after immutable mail commit but before acknowledgement.
  // Expiry after that point cannot justify resealing only the other members.
  {
    const ws = 'saved';
    const f = setup(ws);
    let p = f.start();
    const s = f.worker('sleeping');
    p.tickGuards();
    f.enqueue(p, 'survivor');
    const ack = AlertOutbox.prototype.acknowledge;
    AlertOutbox.prototype.acknowledge = () => { throw new Error('simulated commit failure'); };
    try { await expectFault(async () => assert.equal(await p.flush(ws), 'hold')); }
    finally { AlertOutbox.prototype.acknowledge = ack; }
    assert.equal(f.inbox().length, 1);
    await p.shutdown();
    s.archived = true;
    p = f.start();
    assert.equal(await p.flush(ws), 'skip');
    assert.equal(f.state.sends, 1);
    assert.equal(f.inbox().length, 1);
    assert.deepEqual(p.peek(ws), []);
    await p.shutdown();
    p = f.start();
    assert.deepEqual(p.peek(ws), []);
    await p.shutdown();
  }

  // A sealed but absent message can be rebuilt after a real resolution.
  {
    const ws = 'resolved';
    const f = setup(ws);
    let p = f.start();
    const s = f.worker('was-waiting', { phase: { value: 'needs_you', ts: 0 } });
    const route = f.worker('route', { lifecycle: 'idle', workerRouting: { phase: 'blocked', attempts: [{ attempt: 1 }] } });
    p.tickGuards();
    p.onFlip({ sessionId: s.id, workspaceId: ws, trigger: 'needs_you', ts: f.state.now });
    p.enqueue({ kind: 'worker_route_blocked', sessionId: route.id, workspaceId: ws,
      extraKey: '1', routeAttempt: 1, detail: 'was-blocked' });
    f.enqueue(p, 'still-current');
    f.ctx.workspaces.list = () => [];
    await expectFault(async () => assert.equal(await p.flush(ws), 'hold'));
    await p.shutdown();
    s.phase = { value: 'idle', ts: f.state.now };
    route.workerRouting.phase = 'running';
    f.ctx.workspaces.list = () => [f.workspace];
    p = f.start();
    assert.equal(await p.flush(ws), 'send');
    assert.match(f.inbox()[0].text, /still-current/);
    assert.doesNotMatch(f.inbox()[0].text, /was-waiting|was-blocked|needs_you/);
    await p.shutdown();
  }

  // One workflow can re-emit the same pending question on resume. An answered
  // question must disappear before storage, and a new ask gets a new receipt.
  {
    const ws = 'workflow';
    const f = setup(ws);
    let ask = 'one';
    bindWorkflowRuntime({ hasPendingSchedulerQuestion: (workspaceId, run, id) =>
      workspaceId === ws && run === 'run' && id === ask });
    const input = () => ({ runId: 'run', trigger: 'ask', askId: ask, detail: ask });
    let p = f.start();
    p.enqueueWorkflow(ws, input());
    assert.equal(await p.flush(ws), 'send');
    await p.shutdown();
    p = f.start();
    p.enqueueWorkflow(ws, input());
    assert.equal(await p.flush(ws), 'skip');
    ask = 'two';
    p.enqueueWorkflow(ws, input());
    ask = 'three';
    assert.equal(await p.flush(ws), 'skip', 'question two was already answered');
    p.enqueueWorkflow(ws, input());
    assert.equal(await p.flush(ws), 'send');
    assert.equal(f.inbox().length, 2);
    await p.shutdown();
    bindWorkflowRuntime(null);
  }

  // More alerts than the display/merge cap, including a duplicate and a late
  // ordinary event. Workspaces can close/reopen without transferring ownership.
  {
    const ws = 'overflow';
    const f = setup(ws);
    let p = f.start();
    for (let i = 0; i < 91; i++) f.enqueue(p, 'alert-' + i);
    f.enqueue(p, 'alert-73');
    assert.equal(p.peek(ws).length, 40);
    f.config.workspaces = [];
    f.config.closedWorkspaces = [f.workspace];
    f.changed();
    assert.equal(f.timers.size, 0);
    assert.equal(await p.flush(ws), 'skip');
    await p.shutdown();
    p = f.start();
    f.config.workspaces = [f.workspace];
    f.config.closedWorkspaces = [];
    f.changed();
    assert.ok(f.timers.size);
    assert.equal(await p.flush(ws), 'send');
    await p.shutdown();
    p = f.start();
    assert.equal(await p.flush(ws), 'send');
    assert.equal(await p.flush(ws), 'send');
    assert.equal(await p.flush(ws), 'skip');
    const alerts = f.inbox().flatMap(({ text }) => text.match(/alert-\d+/g) ?? []);
    assert.equal(alerts.length, 91);
    assert.equal(new Set(alerts).size, 91);
    assert.equal(f.state.taps, 92);
    await p.shutdown();
  }

  // Closing a workspace between sealing and the mailbox transaction must
  // fence the queued write. Reopening it may resume the original valid batch.
  {
    const ws = 'close-race';
    const f = setup(ws);
    const p = f.start();
    f.enqueue(p, 'delivery-on-reopen');
    await expectFault(async () => {
      const sending = p.flush(ws);
      await Promise.resolve();
      f.config.workspaces = [];
      f.config.closedWorkspaces = [f.workspace];
      f.changed();
      assert.equal(await sending, 'hold');
    });
    assert.equal(f.inbox().length, 0);
    assert.equal(f.timers.size, 0);
    f.config.workspaces = [f.workspace];
    f.config.closedWorkspaces = [];
    f.changed();
    assert.equal(await p.flush(ws), 'send');
    assert.equal(f.inbox().length, 1);
    await p.shutdown();
  }

  // An old fired-only snapshot cannot prove delivery. Recheck that generation
  // once, then use the SQLite guard even if the JSON mirror disappears.
  {
    const ws = 'legacy';
    const f = setup(ws);
    f.worker('old');
    fs.mkdirSync(f.dir, { recursive: true });
    const snapshot = path.join(f.dir, 'orchestrator-guard-state.json');
    fs.writeFileSync(snapshot, JSON.stringify({ fired: { 'heartbeat_stale:legacy:old': 123 }, lastActivity: {} }));
    let p = f.start();
    p.tickGuards();
    assert.match(p.peek(ws)[0].detail, /legacy recheck/);
    assert.equal(await p.flush(ws), 'send');
    await p.shutdown();
    fs.unlinkSync(snapshot);
    p = f.start();
    p.tickGuards();
    assert.deepEqual(p.peek(ws), []);
    assert.equal(f.inbox().length, 1);
    await p.shutdown();
  }

  // Isolate a corrupt record and preserve independent transient faults even
  // when the source has a normal phase by the time the host restarts.
  {
    const ws = 'damaged';
    const f = setup(ws);
    const worker = f.worker('healthy', { phase: { value: 'idle', ts: 10 } });
    let p = f.start();
    f.enqueue(p, 'damaged');
    p.onTurnFailed(worker.id, { error: 'first-error' });
    p.onTurnFailed(worker.id, { error: 'second-error' });
    await p.shutdown();
    const db = new DatabaseSync(sqliteFilePath(userDataStorage(f.dir).file('event-log')));
    try {
      db.exec("UPDATE orch_alert_pending SET event_json='oops' WHERE event_key LIKE 'merge_blocked:%'");
      await expectFault(async () => {
        p = f.start();
        assert.equal(await p.flush(ws), 'send');
      });
      assert.equal(db.prepare('SELECT payload FROM orch_alert_quarantine').get().payload, 'oops');
      assert.match(f.inbox()[0].text, /first-error/);
      assert.match(f.inbox()[0].text, /second-error/);
      f.config.workspaces = [];
      f.changed();
      assert.equal(db.prepare('SELECT count(*) AS n FROM orch_alert_quarantine').get().n, 0);
    } finally { db.close(); }
    await p.shutdown();
  }

  // Store failure must not set fired or require an extra model/tap to recover.
  {
    const ws = 'sqlite-lock';
    const f = setup(ws);
    const p = f.start();
    f.worker('held');
    const blocker = new DatabaseSync(sqliteFilePath(userDataStorage(f.dir).file('event-log')));
    blocker.exec('BEGIN IMMEDIATE');
    try {
      await expectFault(() => p.tickGuards());
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'orchestrator-guard-state.json'), 'utf8')).fired, {});
      assert.deepEqual(p.peek(ws), []);
    } finally { blocker.exec('ROLLBACK'); blocker.close(); }
    const timer = [...f.timers][0];
    f.timers.delete(timer);
    timer.fn();
    p.tickGuards();
    assert.equal(f.state.taps, 1);
    assert.equal(p.peek(ws).length, 1);
    assert.equal(await p.flush(ws), 'send');
    assert.equal(f.state.modelCalls, 0);
    await p.shutdown();
  }
  assert.ok(ages.some(event => event.sealed && event.count > 0));
  assert.ok(ages.some(event => !event.sealed && event.oldestMs > 0));
  assert.doesNotMatch(JSON.stringify(ages), /workspace|session|message|text/);
  console.log('[ok] durable alert admission, guards, mailbox reconciliation, overflow, closure and write faults');
} finally {
  bindWorkflowRuntime(null);
  for (const p of pumps) await p.shutdown();
  mail.resetMessageStoreChainsForTest();
  fs.rmSync(tmp, { recursive: true, force: true });
}
