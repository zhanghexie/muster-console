import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-wait-host-'));
let store;
try {
  const compile = createSharedCompiler(process.cwd(), path.join(tmp, 'compiled'));
  const load = file => import(pathToFileURL(compile(file)).href);
  const { ResumeWaitStore } = await load('main/resumeWait/store.ts');
  const { ResumeWaitService } = await load('main/resumeWait/service.ts');
  const { resumeWaitHost } = await load('main/capabilities/hosts/resumeWait.ts');
  const { runAsAgentWorkspace, runAsSchedulerTool, runAsWorkerTool, isSchedulerInvocation, currentSchedulerDesktopExecutionTurn,
    runWithSchedulerDesktopTurnSource, runAsCapturedSchedulerDesktopTurn } = await load('main/agent/agentScope.ts');
  const { createGuiHostToolGateway } = await load('main/agentSession/tools/gateway.ts');
  store = new ResumeWaitStore(path.join(tmp, 'data'));
  const service = new ResumeWaitService(store, { now: () => 100, isBusy: () => false,
    deliver: async () => ({ status: 'submitted' }), alert() {} });
  const ctx = { resumeWait: service, sessions: { get: id => id === 'worker' ? { id, workspaceId: 'ws' } : undefined },
    resolveBubbleWorkspaceId: () => 'wrong-workspace' };
  const invoke = args => runAsWorkerTool({ sessionId: 'worker', workspaceId: 'ws' },
    () => resumeWaitHost.waitFor(ctx, { __actorSessionId: 'forged', ...args }));
  assert.throws(() => resumeWaitHost.waitFor(ctx, { __actorSessionId: 'worker', condition: { kind: 'mail' } }), /managed session/);
  const event = invoke({ condition: { kind: 'event', source: 'gitlab' }, note: 'follow up' });
  assert.equal(event.ok, true);
  assert.deepEqual(store.get(event.id).condition, { kind: 'event', source: 'gitlab', types: [], scope: '' },
    'an optional event scope survives both host and service validation');
  assert.equal(store.get(event.id).owner, 'worker');
  assert.equal(store.get(event.id).workspaceId, 'ws');
  assert.throws(() => invoke({ subject: 'other', condition: { kind: 'mail' }, note: '' }), /only the calling session/);
  assert.throws(() => invoke({ owner: 'other', condition: { kind: 'mail' }, note: '' }), /only the calling session/);
  assert.throws(() => resumeWaitHost.waitFor(ctx, { condition: { kind: 'mail' }, note: '' }), /managed session/);
  const scheduler = await runAsAgentWorkspace('ws', () => runAsSchedulerTool(async () =>
    resumeWaitHost.waitFor(ctx, { __actorSessionId: 'worker', condition: { kind: 'mail', from: 'scheduler' }, note: 'continue' })));
  assert.equal(store.get(scheduler.id).owner, 'orchestrator:ws');
  assert.deepEqual(store.get(scheduler.id).condition, { kind: 'mail', from: 'orchestrator:ws' });
  const inherited = await runAsAgentWorkspace('wrong-scheduler-workspace', () => runAsSchedulerTool(async () =>
    invoke({ condition: { kind: 'mail', from: 'peer' }, note: 'worker continuation' })));
  assert.equal(store.get(inherited.id).owner, 'worker', 'authenticated actor beats inherited scheduler authority');
  assert.equal(store.get(inherited.id).workspaceId, 'ws', 'worker workspace is not inherited from the delegator');
  service.mail('ws', { id: 'report', from: 'peer', to: 'scheduler', text: 'exception report', ts: 101 });
  assert.equal(store.get(inherited.id).state, 'armed', 'same sender writing to scheduler cannot fire the Worker wait');
  service.mail('ws', { id: 'answer', from: 'peer', to: 'worker', text: 'expected reply', ts: 102 });
  const fired = store.get(inherited.id);
  assert.equal(fired.state, 'ready');
  service.mail('ws', { id: 'later-answer', from: 'peer', to: 'worker', text: 'later reply', ts: 103 });
  assert.equal(store.get(inherited.id).fireInstanceId, fired.fireInstanceId, 'later mail does not create another logical fire');
  assert.equal(store.get(inherited.id).triggerId, 'mail:answer');
  const gateway = createGuiHostToolGateway({ sessionId: 'worker', cwd: tmp, nativePermissions: true,
    getTurnId: () => 'worker-turn', getDesktopTurnId: () => 'worker-desktop',
    getPolicyState: () => ({}), requestApproval: async () => ({ approved: true }),
    hostTools: [{ id: 'waitFor', parameters: { type: 'object' }, permissionClass: 'status',
      execute: async () => {
        assert.equal(isSchedulerInvocation(), false, 'GUI tool gateway drops inherited scheduler authority');
        assert.equal(currentSchedulerDesktopExecutionTurn(), undefined, 'scheduler desktop capability is also removed');
        return 'worker-only';
      } }]
  });
  const result = await runAsSchedulerTool(() => runWithSchedulerDesktopTurnSource(() => ({
    sessionId: 'orchestrator:ws', desktopTurnId: 'scheduler-desktop', isDesktopCurrent: () => true
  }), () => runAsCapturedSchedulerDesktopTurn(() => gateway.invoke('waitFor', {}, { id: 'tool-worker' }))));
  assert.equal(result.ok, true, result.text);
  assert.equal(result.text, 'worker-only');
} finally { store?.close(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); }
console.log('resume-wait-host: ok');
