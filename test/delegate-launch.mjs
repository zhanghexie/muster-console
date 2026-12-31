/** First assignment uses GUI chat or CLI launch, including recovery of existing mail. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { build } from 'esbuild';
import { compileFixtureTs } from './helpers/fixture-compiler.mjs';
const root = process.cwd(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'delegate-launch-'));
const require = createRequire(import.meta.url), Module = require('node:module');
const originalLoad = Module._load, oldTs = require.extensions['.ts'];
require.extensions['.ts'] = compileFixtureTs;
Module._load = function(name, parent) {
  if (name === 'electron') return { app: { getPath: () => tmp, getAppPath: () => tmp, isReady: () => true }, ipcMain: { on() {}, handle() {} } };
  if (parent?.filename === path.join(root, 'src/main/tasks/delegate.ts') && name === '../capabilities/hosts/chat') {
    return { buildBriefWithNamedSkills: async (_ctx, _id, task) => ({ brief: task, vocab: [] }) };
  }
  return originalLoad.apply(this, arguments);
};
const off = [];
let resetMessageStore;
try {
  // Exercise the same attachment worker on a fresh checkout as in the packaged app.
  fs.symlinkSync(path.dirname(path.dirname(require.resolve('i18next/package.json'))), path.join(tmp, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await build({ entryPoints: [path.join(root, 'src/main/attachments/worker.ts')],
    outfile: path.join(tmp, 'out/main/attachments/worker.mjs'), bundle: true, platform: 'node',
    format: 'esm', packages: 'external', logLevel: 'silent' });
  const load = name => require(path.join(root, 'src', name));
  const { delegateTask } = load('main/tasks/delegate.ts');
  const { runAsSchedulerTool } = load('main/agent/agentScope.ts');
  const { WORKER_DELEGATION_CONTRACT } = load('shared/workerBrief.ts');
  const { formatGuiHostContext } = load('shared/guiHostContext.ts');
  const delegationBlock = formatGuiHostContext(WORKER_DELEGATION_CONTRACT);
  const { waitForSessionLaunch } = load('main/tasks/delegateLaunch.ts');
  const { sessionObservation } = load('shared/sessionObservation.ts');
  const { setAgentMessagesUserDataDir, readAgentMessageLedger, updateAgentMessageWakeInStore, resetMessageStoreChainsForTest } = load('main/metaAgent/messageStore.ts');
  resetMessageStore = resetMessageStoreChainsForTest;
  const { attachMailboxWakes, flushMailboxWake, holdMailboxWake } = load('main/messages/wake.ts');
  const { sendSessionMail } = load('main/messages/assignment.ts');
  setAgentMessagesUserDataDir(path.join(tmp, 'userdata'));
  const rows = [], cfg = { activeWorkspaceId: 'w', defaultRuntime: 'fixture-cli', workspaces: [{ id: 'w', path: tmp }] };
  let outcome = 'running', live;
  const ctx = { config: { get: () => cfg }, resolveBubbleWorkspaceId: () => 'w', workspaces: { list: () => cfg.workspaces },
    sessions: { list: () => rows, listByWorkspace: () => rows, get: id => rows.find(s => s.id === id),
      peek: id => rows.find(s => s.id === id), sessionScopeToken: id => rows.find(s => s.id === id), isChatRuntime: () => false, onLifecycle: () => () => {}, broadcastMessagesChanged() {},
      ensureStatusToken() {}, clearDonePhase() {}, setOrchestrated() {},
      createTerminal: async input => {
        live = { ...input, id: input.reservedSessionId ?? 'session-' + rows.length, type: 'terminal', runtime: input.runtime,
          status: outcome === 'failed' ? 'exited' : outcome === 'slow' ? 'starting' : 'running',
          lifecycle: outcome === 'failed' ? 'exited' : outcome === 'slow' ? 'starting' : 'working',
          ...(outcome === 'failed' ? { meta: { launchError: 'runtime missing' } } : {}) };
        rows.push(live); return live;
      }
    }, pty: { isRunning: id => { const s = rows.find(row => row.id === id); return s?.status === 'running'; } } };
  off.push(attachMailboxWakes(ctx));
  const run = () => delegateTask(ctx, { task: 'first assignment', runtime: 'fixture-cli', workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false });
  const ready = await run();
  assert.equal(ready.status, 'started'); assert.equal(ready.inject.mode, 'cli-prompt');
  assert.equal(ready.session.initialPrompt, 'first assignment', 'first CLI turn gets the real assignment');
  assert.equal(readAgentMessageLedger(tmp, 'w').messages.length, 0, 'no second task waiting for first idle');
  outcome = 'failed';
  await assert.rejects(run(), error => {
    assert.match(error.message, /启动失败.*runtime missing.*原会话保留/);
    assert.equal(error.sessionId, live.id); return true;
  });
  assert.equal(sessionObservation(live).launchError, 'runtime missing');
  assert.equal(live.initialPrompt, 'first assignment', 'failed creation still retains its launch input in this fixture');
  outcome = 'slow';
  // Start advancing only once the real launch loop has queried the PTY.
  const firstPoll = Promise.withResolvers();
  const startedAt = Date.now();
  const polls = [];
  const check = mock.method(ctx.pty, 'isRunning', () => {
    polls.push(Date.now() - startedAt);
    firstPoll.resolve();
    return false;
  });
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: startedAt });
  try {
    const pending = run();
    await Promise.race([firstPoll.promise, pending.then(() => assert.fail('startup skipped polling'))]);
    mock.timers.tick(7999);
    await Promise.resolve(); // Let the poll schedule the final millisecond.
    mock.timers.tick(1);
    assert.equal((await pending).status, 'starting', 'bounded startup reports pending instead of false success');
    assert.deepEqual(polls, [0, 7999, 8000], 'keep polling until the eight-second deadline');
  } finally {
    mock.timers.reset();
    check.mock.restore();
  }
  assert.equal(sessionObservation(live).processStatus, 'starting');
  assert.equal(rows.length, 3, 'slow startup never creates a duplicate');
  live.status = 'running'; live.lifecycle = 'working';
  assert.equal(await waitForSessionLaunch(ctx, live.id, 5), 'running', 'same session may finish starting later');
  await assert.rejects(waitForSessionLaunch(ctx, 'gone', 5), /会话不存在/);
  const existing = ready.session;existing.meta={creationKey:'cold-recovery'};existing.sourceRoot=existing.capturedSource;
  existing.status='starting';existing.lifecycle='working';existing.worktreePath=path.join(tmp,'existing-task-tree');
  let resumes=0, wakeText='';
  ctx.sessions.respawn=async id=>{assert.equal(id,existing.id);resumes++;existing.status='running';existing.lifecycle='idle';existing.runtimeStartedAt=Date.now();};
  ctx.sessions.getCliWorkspaceContext=()=>undefined;ctx.sessions.injectStrategy=async()=> 'initial-prompt';ctx.sessions.pasteInput=async()=>false;
  const write=(id,text)=>{assert.equal(id,existing.id);wakeText+=text;return true;};ctx.pty.write=write;ctx.pty.captureWriter=()=>({write});
  const before=rows.length;
  const recovered=await delegateTask(ctx,{task:'first assignment',workspaceId:'w',creationKey:'cold-recovery',isolate:false,select:false,notifyOrchestrator:false});
  assert.equal(resumes,1);assert.equal(rows.length,before);assert.equal(recovered.session.id,existing.id);assert.equal(recovered.status,'started');
  assert.ok(recovered.inject.messageId, 'resuming an existing CLI uses a durable recovery assignment');
  assert.equal(recovered.isolate,true,'recovery keeps the existing resource choice instead of reselecting from the new input or dirty status');
  await flushMailboxWake(ctx,existing.id,'w');
  assert.match(wakeText,/宿主收信提醒/,'a previously notified unread first task gets a fresh recovery notice');
  existing.phase={value:'done'};existing.status='exited';existing.lifecycle='exited';
  const complete=await delegateTask(ctx,{task:'first assignment',workspaceId:'w',creationKey:'cold-recovery',isolate:false,select:false,notifyOrchestrator:false});
  assert.equal(complete.session.phase.value,'done');assert.equal(resumes,1,'completed cold CLI is not restarted or treated as a failed new launch');
  outcome = 'running';
  const childInput = { task: '', runtime: 'fixture-cli', parentSessionId: existing.id, workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false };
  const child1 = await delegateTask(ctx, { ...childInput, creationKey: 'avatar-retry' });
  const child2 = await delegateTask(ctx, childInput);
  assert.notEqual(child1.session.subagentCharacterId, child2.session.subagentCharacterId, 'same-task children rotate avatars');
  const retriedChild = await delegateTask(ctx, { ...childInput, creationKey: 'avatar-retry' });
  assert.equal(retriedChild.session.id, child1.session.id);
  assert.equal(retriedChild.session.subagentCharacterId, child1.session.subagentCharacterId, 'idempotent replay preserves avatar');
  ctx.sessions.isChatRuntime = id => id === 'pi';
  const sent = [];
  let guiOpen = true, acceptGui = true;
  ctx.agentSessions = {
    isOpen: () => guiOpen, isBusy: () => false,
    async send(sessionId, task, images, opts) {
      sent.push({ sessionId, task, images, opts });
      return acceptGui ? { ok: true } : { ok: false, error: 'test admission failure' };
    }
  };
  const guiTask = 'GUI assignment\n\n' + '完整正文'.repeat(1000);
  const guiInput = { task: guiTask, workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false,
    creationKey: 'gui-chat', desktopUserInstruction: true };
  const [gui, replay] = await Promise.all([delegateTask(ctx, guiInput), delegateTask(ctx, guiInput)]);
  assert.equal(gui.session.runtime, 'pi', 'a configured CLI does not become the implicit task runtime');
  assert.deepEqual(replay.inject, gui.inject);
  assert.equal(gui.inject.mode, 'gui-prompt');
  const guiMessage = `${delegationBlock}\n\n${guiTask}`;
  assert.equal(gui.inject.briefChars, guiMessage.length);
  assert.deepEqual(sent, [{ sessionId: gui.session.id, task: guiMessage, images: undefined,
    opts: { messageId: gui.inject.messageId, steerOnBusy: false, workerTask: true } }]);
  assert.equal(readAgentMessageLedger(tmp, 'w').messages.some(mail => mail.to === gui.session.id), false);
  const blank = await delegateTask(ctx, { ...guiInput, task: '', creationKey: 'blank-gui' });
  assert.equal(blank.inject, undefined);
  assert.equal(sent.length, 1, 'opening a blank GUI session does not start a turn');
  const releaseLegacyWake = holdMailboxWake(ctx, blank.session.id, 'w');
  const old = await sendSessionMail(ctx, { sessionId: blank.session.id, text: 'Saved task mail',
    idempotencyKey: 'initial-assignment', initialAssignment: true });
  const resumed = await delegateTask(ctx, { ...guiInput, creationKey: 'blank-gui' });
  assert.equal(resumed.inject.mode, 'mailbox');
  assert.equal(resumed.inject.messageId, old.messageId);
  assert.equal(sent.length, 1, 'existing GUI task mail never produces another task message');
  const guiChild = await delegateTask(ctx, { task: 'child assignment', parentSessionId: existing.id, workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false });
  assert.equal(guiChild.session.runtime, 'pi', 'a CLI parent does not implicitly create a CLI child');
  assert.equal(guiChild.inject.mode, 'gui-prompt');
  assert.equal(sent.at(-1).opts.source, 'agent');
  assert.equal(sent.at(-1).opts.fromInject, true);
  assert.equal(sent.at(-1).opts.workerTask, true);
  assert.equal(sent.at(-1).opts.sourceAgent.sessionId, existing.id);
  assert.equal(sent.at(-1).task, `${delegationBlock}\n\nchild assignment`);
  const schedulerTask = '调度调整范围\n完整任务正文';
  const scheduledGui = await runAsSchedulerTool(() => delegateTask(ctx, { task: schedulerTask, workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false }));
  assert.equal(sent.at(-1).task, `${delegationBlock}\n\n${schedulerTask}`);
  assert.equal(sent.at(-1).opts.source, 'scheduler');
  assert.equal(sent.at(-1).opts.messageId, scheduledGui.inject.messageId);
  assert.equal(scheduledGui.inject.briefChars, sent.at(-1).task.length);
  // If the scheduler ends after registration, report the created resource for
  // cleanup, but never commit the assignment under the retired identity.
  const stop = new AbortController();
  const create = ctx.sessions.createTerminal;
  const sendingBeforeClose = sent.length;
  const duringCreate = mock.method(ctx.sessions, 'createTerminal', async input => {
    const created = await create(input);
    stop.abort(new Error('scheduler retired during launch'));
    return created;
  });
  try {
    await assert.rejects(runAsSchedulerTool(() => delegateTask(ctx, { task: 'retired', runtime: 'pi',
      workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false }), { signal: stop.signal }), error => {
      assert.match(error.message, /scheduler retired/);
      assert.equal(error.sessionId, live.id);
      return true;
    });
    assert.equal(sent.length, sendingBeforeClose);
  } finally { duringCreate.mock.restore(); }
  const guiWithFile = await delegateTask(ctx, { ...guiInput, creationKey: 'gui-file', task: '附件任务',
    attachments: [{ id: 'gui-doc', name: 'task.txt', mimeType: 'text/plain', data: Buffer.from('gui attachment body').toString('base64') }] });
  const fileMessage = sent.at(-1);
  assert.ok(fileMessage.task.startsWith(`${delegationBlock}\n\n附件任务`));
  assert.ok(fileMessage.task.includes('gui attachment body'));
  assert.equal(guiWithFile.inject.briefChars, fileMessage.task.length);
  assert.equal(fileMessage.opts.messageId, guiWithFile.inject.messageId);
  const cliChild = await delegateTask(ctx, { task: 'CLI child', runtime: 'fixture-cli', parentSessionId: existing.id, workspaceId: 'w', isolate: false, select: false, notifyOrchestrator: false });
  assert.equal(cliChild.session.runtime, 'fixture-cli', 'an explicit CLI child is still supported');
  assert.equal(cliChild.inject.mode, 'cli-prompt');

  acceptGui = false;
  const retryInput = { ...guiInput, creationKey: 'failed-gui' };
  await assert.rejects(delegateTask(ctx, retryInput), error => {
    assert.match(error.message, /test admission failure/);
    assert.equal(error.sessionId, live.id);
    return true;
  });
  const failedSend = sent.at(-1);
  guiOpen = false;
  acceptGui = true;
  let guiResumes = 0;
  ctx.sessions.respawn = async id => { assert.equal(id, failedSend.sessionId); guiResumes++; guiOpen = true; };
  const retry = await delegateTask(ctx, retryInput);
  assert.equal(retry.session.id, failedSend.sessionId);
  assert.deepEqual(sent.at(-1), failedSend);
  assert.equal(guiResumes, 1);
  guiOpen = false;
  const acceptedWhileClosed = await delegateTask(ctx, retryInput);
  assert.deepEqual(acceptedWhileClosed.inject, retry.inject);
  assert.equal(guiResumes, 1, 'replaying an accepted first message does not reopen a closed GUI session');
  assert.equal(sent.filter(call => call.sessionId === failedSend.sessionId).length, 2);
  const cliFiles = { ...guiInput, creationKey: 'desktop-cli-file', runtime: 'fixture-cli', task: '',
    attachments: [{ id: 'doc', name: 'task.txt', mimeType: 'text/plain', data: Buffer.from('startup attachment body').toString('base64') }] };
  const withFile = await delegateTask(ctx, cliFiles);
  assert.equal(withFile.inject.mode, 'cli-prompt');
  assert.ok(withFile.session.initialPrompt.includes('startup attachment body'));
  assert.equal(withFile.session.name, 'task.txt');
  assert.equal((await delegateTask(ctx, cliFiles)).session.id, withFile.session.id);
  assert.equal(readAgentMessageLedger(tmp, 'w').messages.some(mail => mail.to === withFile.session.id), false);
  // Run actual admission -> frozen SQLite snapshot -> real create flow -> GUI semantic commit.
  const dq = load('main/tasks/delegateQueue.ts');
  const { DelegateRecovery } = load('main/tasks/delegateRecovery.ts');
  const { createAgentTerminalSession } = load('main/sessions/createTerminal.ts');
  const { resolveSessionTarget } = load('main/sessions/targets.ts');
  const { runAsAgentSession } = load('main/agent/agentScope.ts');
  guiOpen = true;
  const waiting = Array.from({ length: 60 }, (_, i) => ({ id: 'busy-' + i, workspaceId: 'w',
    type: 'terminal', lifecycle: 'working' }));
  rows.push(...waiting);
  let recovery = new DelegateRecovery(ctx, tmp), owner = dq.attachDelegateQueue(recovery);
  const inspect = id => dq.observeQueuedDelegate(ctx, id, 'w', true);
  const creationSteps = [];
  const cliPrompts = [];
  let beforeDispatch;
  const terminal = {
    sessions: rows, get: ctx.sessions.get, config: ctx.config, isChatRuntime: ctx.sessions.isChatRuntime,
    runtimes: { get: () => ({ enabled: true }) }, applySelectDisplay: (_s, activate) => { assert.equal(activate, false); },
    usageStats: null, broadcast() {}, persist() { assert.fail('queued Workers must use strict registration'); },
    async persistStrict(validate, project, register) {
      validate();
      const session = project(rows).at(-1);
      assert(!rows.includes(session));
      assert.equal(recovery.store.find('w', session.meta.creationKey).step, 'creating');
      creationSteps.push('register');
      register();
    },
    async launchTerminal(session, mode, prompt, _fork, _intro, control) {
      assert.equal(mode, 'start');
      assert.equal(recovery.store.find('w', session.meta.creationKey).step, 'registered');
      beforeDispatch?.(session.meta.creationKey);
      if (control) {
        control.submitting('pty');
        cliPrompts.push(prompt);
        creationSteps.push('pty');
        control.delivered();
      } else {
        creationSteps.push('gui');
      }
      session.status = 'running';
      session.lifecycle = 'idle';
    }
  };
  ctx.sessions.createTerminal = async input => createAgentTerminalSession(terminal, input,
    await resolveSessionTarget(cfg, input));
  try {
    const request = { task: 'queued GUI', runtime: 'pi', workspaceId: 'w', creationKey: 'desktop:queued',
      desktopUserInstruction: true, force: true, isolate: false, notifyOrchestrator: false };
    const [queued, same] = await Promise.all([delegateTask(ctx, request), delegateTask(ctx, request)]);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.queueRevision, 1);
    assert.equal(queued.queueId, same.queueId);
    assert.equal((await delegateTask(ctx, request)).queueId, same.queueId);
    await assert.rejects(delegateTask(ctx, { ...request, task: 'changed' }), /different input/);
    const cliRequest = { ...request, runtime: 'fixture-cli', task: 'queued CLI', creationKey: 'desktop:pty' };
    const queuedCli = await delegateTask(ctx, cliRequest);
    const parent = guiChild.session;
    const queuedChild = await runAsAgentSession(parent.id, () => delegateTask(ctx, { ...request,
      task: 'queued child', desktopUserInstruction: false, parentSessionId: parent.id, creationKey: 'queued-child' }));
    const childAvatar = recovery.store.restore(recovery.store.get(queuedChild.queueId), false).input.characterId;
    assert.ok(childAvatar);
    const sentBefore = sent.length;
    await owner.shutdown();
    rows.splice(rows.indexOf(waiting[0]), waiting.length);
    recovery = new DelegateRecovery(ctx, tmp);
    owner = dq.attachDelegateQueue(recovery);
    owner.start();
    await dq.drainDelegateQueue('w');
    assert.deepEqual(creationSteps, ['register', 'gui', 'register', 'pty', 'register', 'gui']);
    assert.deepEqual(cliPrompts, ['queued CLI']);
    for (const result of [queued, queuedCli, queuedChild]) assert.equal(inspect(result.queueId).status, 'handedOff');
    assert.equal(sent.length, sentBefore + 2);
    assert.equal(sent.at(-1).opts.sourceAgent.sessionId, parent.id);
    assert.equal(ctx.sessions.get(inspect(queuedChild.queueId).sessionId).subagentCharacterId, childAvatar);
    assert.equal((await delegateTask(ctx, request)).session.id, inspect(queued.queueId).sessionId);
    assert.equal((await delegateTask(ctx, cliRequest)).session.id, inspect(queuedCli.queueId).sessionId);
    assert.equal(sent.length, sentBefore + 2);
    assert.equal(creationSteps.length, 6, 'replaying a queued request does not create or deliver twice');

    // Exercise the internal composed input. Public tools cannot mint an assignment origin or attach files by path.
    const { SchedulerSessionAdapter } = load('main/runtimeKernel/schedulerSession.ts');
    const { runWithDeliveryOrigin } = load('main/agent/orchestrator/deliveryOrigin.ts');
    const { saveRequirements } = load('main/tasks/deliveryRequirements.ts');
    const { DeliveryRounds } = load('main/tasks/deliveryRounds.ts');
    const { DatabaseSync } = require('node:sqlite');
    const { userDataStorage } = load('main/runtimeKernel/storageRootResolver.ts');
    const openScheduler = () => new SchedulerSessionAdapter(tmp, 'w', { display: [], api: [] });
    const bucket = { schedulerSession: openScheduler() };
    ctx.orchestrator = { ensureBucket: () => bucket, isBusy: () => true };
    const rounds = new DeliveryRounds(ctx);
    ctx.sessions.commitDelivery = async (session, current, next, options) => {
      assert.equal(session.workerDelivery, current);
      options?.validate?.();
      session.workerDelivery = next;
    };
    const line = 'Respect the requested offline scope.';
    const body = 'Verified attachment body';
    const instruction = id => ({ id, role: 'user', content: line + '\nUnselected text', createdAt: Date.now() });
    const attachment = id => ({ id, name: 'scope.txt', mimeType: 'text/plain', data: Buffer.from(body).toString('base64') });
    const submit = async (id, runtime) => {
      const session = bucket.schedulerSession;
      session.recordMessage(instruction(id));
      return runWithDeliveryOrigin(bucket, 'w', 'turn-' + id, id, false, () => runAsSchedulerTool(async () => {
        const requirements = saveRequirements(ctx, 'w', id, { sources: ['current:1'] });
        const value = await delegateTask(ctx, { task: 'Read the attachment', runtime, workspaceId: 'w', force: true,
          creationKey: id, isolate: false, select: false, notifyOrchestrator: false, attachments: [attachment(id)],
          extensionMeta: { deliveryRequirements: requirements.ref, deliveryBranch: session.sessionId, workerCompletionNotice: 'enabled', deliveryGoal: 'human' } });
        assert.equal(value.queued, true);
        assert.ok(!JSON.stringify(recovery.store.restore(recovery.store.get(value.queueId), false)).includes(line));
        return { ...value, ref: requirements.ref };
      }, { workspaceId: 'w' }));
    };
    const recover = async () => {
      await owner.shutdown();
      bucket.schedulerSession.close();
      bucket.schedulerSession = openScheduler();
      rows.splice(rows.indexOf(waiting[0]), waiting.length);
      recovery = new DelegateRecovery(ctx, tmp);
      owner = dq.attachDelegateQueue(recovery);
      owner.start();
      await dq.drainDelegateQueue('w');
    };
    try {
      rows.push(...waiting);
      const queuedGuiFile = await submit('file-gui', 'pi');
      const queuedCliFile = await submit('file-cli', 'fixture-cli');
      const lost = await submit('lost-cli', 'fixture-cli');
      const altered = await submit('lost-gui', 'pi');
      const db = new DatabaseSync(userDataStorage(tmp).file('event-log'));
      try {
        db.prepare('DELETE FROM delegate_queue_files WHERE queue_id=?').run(lost.queueId);
        db.prepare('UPDATE delegate_queue_files SET bytes=? WHERE queue_id=?').run(Buffer.from('A'.repeat(body.length)), altered.queueId);
      } finally { db.close(); }
      await recover();
      for (const item of [lost, altered]) {
        assert.equal(inspect(item.queueId).issue, 'snapshot_unavailable');
        assert.equal(inspect(item.queueId).sessionId, undefined);
      }
      for (const item of [queuedGuiFile, queuedCliFile]) {
        const receipt = inspect(item.queueId);
        assert.equal(receipt.status, 'handedOff');
        const d = ctx.sessions.peek(receipt.sessionId).workerDelivery;
        assert.equal(d.requirementsRef, item.ref);
        assert.equal(d.goal, 'human', 'the declared review goal survives a queue restart for GUI and CLI');
        assert.equal(ctx.sessions.peek(receipt.sessionId).meta?.deliveryGoal, undefined);
        assert.equal(d.round, 1);
      }
      const taskGui = sent.find(message => message.sessionId === inspect(queuedGuiFile.queueId).sessionId && message.opts.workerTask);
      assert.ok(taskGui);
      assert.ok(taskGui.task.includes(body));
      assert.ok(!taskGui.task.includes(line), 'requirement text stays out of the GUI transcript');
      const guiBrief = await rounds.beginGui(taskGui.sessionId, taskGui.opts.messageId, 'reply', 'turn', false);
      assert.ok(guiBrief.includes(line) && guiBrief.includes(queuedGuiFile.ref));
      assert.ok(cliPrompts.at(-1).includes(body) && cliPrompts.at(-1).includes(line) && cliPrompts.at(-1).includes(queuedCliFile.ref));
      assert.ok(!guiBrief.includes('Unselected text') && !cliPrompts.at(-1).includes('Unselected text'));
      const dispatchCount = () => ({ gui: sent.filter(item => item.opts.workerTask).length, cli: cliPrompts.length });
      const delivered = dispatchCount();

      // The engine has not received anything at strict registration. A changed source must still stop first delivery.
      rows.push(...waiting);
      const changedGui = await submit('changed-gui', 'pi');
      const changedCli = await submit('changed-cli', 'fixture-cli');
      beforeDispatch = id => bucket.schedulerSession.recordMessage({ ...instruction(id), content: 'Updated by the user' });
      await recover();
      beforeDispatch = undefined;
      for (const item of [changedGui, changedCli]) assert.equal(inspect(item.queueId).issue, 'binding_changed');
      assert.deepEqual(dispatchCount(), delivered);

      rows.push(...waiting);
      const oldGui = await submit('fork-gui', 'pi');
      const oldCli = await submit('fork-cli', 'fixture-cli');
      const fork = await bucket.schedulerSession.prepareFork([], path.join(tmp, 'fresh-scheduler'));
      fork.publishFork();
      fork.close();
      await recover();
      for (const item of [oldGui, oldCli]) {
        assert.equal(inspect(item.queueId).issue, 'binding_changed');
        assert.equal(inspect(item.queueId).sessionId, undefined);
      }
      assert.deepEqual(dispatchCount(), delivered);
    } finally {
      await rounds.drain();
      bucket.schedulerSession.close();
    }
  } finally { await owner.shutdown(); releaseLegacyWake(); }
  console.log('delegate-launch: direct and queued GUI/CLI, attachments, pinned requirements and scheduler forks passed');
} finally {
  for (const dispose of off) { dispose(); await dispose.drain(); }
  resetMessageStore?.();
  Module._load = originalLoad;
  if (oldTs) require.extensions['.ts'] = oldTs; else delete require.extensions['.ts'];
  fs.rmSync(tmp, { recursive: true, force: true });
}
