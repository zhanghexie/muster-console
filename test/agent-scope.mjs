/** Single-principal execution, independent turns, concurrency and revocation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = createFixtureDirectory(root, 'agent-scope-');
const compile = createSharedCompiler(root, tmp);

const load = file => import(pathToFileURL(compile(file)));
const { currentAgentWorkspaceId, currentAgentSessionId, currentPrincipal, currentExecution, assertExecutionContext,
  isSchedulerInvocation, runAsAgentWorkspace, runAsSchedulerTool, runAsWorkerTool, runAsHuman, runAsHostTool,
  runAsSchedulerJob, runOutsideAgentScope, runAsGuiExecutionTurn, currentGuiExecutionTurn } = await load('main/agent/agentScope.ts');
const { currentToolInvocation, runWithToolInvocation } = await load('main/runtimeKernel/toolInvocation.ts');
const { currentTurnUserText, runWithTurnUserText, runAsHeadlessTurn, isHeadlessTurn } = await load('main/agent/turnScope.ts');
const { withSchedulerPublication, isSchedulerBackgroundTurn } = await load('main/agent/providers/schedulerPublication.ts');
const { runWithDeliveryOrigin, currentDeliveryTurn, captureDeliveryTurn } = await load('main/agent/orchestrator/deliveryOrigin.ts');

// 缺省：不在任何上下文里——用户 UI / ext-tool / Worker 路径的默认态
assert.equal(isSchedulerInvocation(), false, '缺省不是调度调用');
assert.equal(currentAgentWorkspaceId(), undefined);

// 包裹内可读；await 穿透异步链（工具 handler → 派活管线全靠这条）
await runAsSchedulerTool(async () => {
  assert.equal(isSchedulerInvocation(), true, '包裹内是调度调用');
  await Promise.resolve();
  assert.equal(isSchedulerInvocation(), true, '异步链内身份保持');
});
assert.equal(isSchedulerInvocation(), false, '包裹外恢复缺省');

// A workspace by itself carries no scheduler grant.
await runAsAgentWorkspace('ws1', () =>
  runAsSchedulerTool(async () => {
    assert.equal(currentAgentWorkspaceId(), 'ws1', '工作区上下文保持');
    assert.equal(isSchedulerInvocation(), true);
  })
);
await runAsAgentWorkspace('ws2', () => {
  assert.equal(isSchedulerInvocation(), false, '仅工作区上下文不带调度身份');
});
console.log('ok: runAsSchedulerTool/isSchedulerInvocation 行为契约');

// Awaited timer callbacks are still part of their originating call.
await runAsSchedulerTool(
  () =>
    new Promise((resolve) => {
      setTimeout(() => {
        assert.equal(isSchedulerInvocation(), true, '上下文内调度的定时器继承身份');
        resolve();
      }, 0);
    })
);
assert.equal(isSchedulerInvocation(), false);

// Sender → new job → nested Worker. Only the job explicitly opened by the host
// may take a different role. A same-chain wrapper cannot promote the Worker.
const gui = { sessionId: 'parent', turnId: 'one', isCurrent: () => true };
await runWithTurnUserText('sender-only', () => runAsGuiExecutionTurn(gui, () =>
  runAsWorkerTool({ sessionId: gui.sessionId, workspaceId: 'a' }, async worker => {
    assert.equal(currentExecution(), worker);
    assert.ok(Object.isFrozen(worker) && Object.isFrozen(worker.principal));
    assert.equal(worker.turnId, 'one');
    assert.throws(() => assertExecutionContext({ ...worker }), /bound tool/);
    assert.throws(() => runAsAgentWorkspace('b', async () => {}), /workspace/);
    assert.throws(() => runAsHuman(async () => {}), /independent/);
    await runAsSchedulerTool(async nested => {
      assert.equal(nested, worker);
      assert.equal(isSchedulerInvocation(), false);
    });
    await runWithToolInvocation({ sessionId: 'parent', turnId: 'one', toolCallId: 'mail' }, () =>
      runAsHeadlessTurn(() => withSchedulerPublication(() => '', () =>
        runAsSchedulerJob('b', { kind: 'workflow', id: 'event' }, async scheduler => {
          assert.equal(scheduler.principal.kind, 'scheduler');
          assert.equal(currentAgentWorkspaceId(), 'b');
          assert.equal(currentAgentSessionId(), undefined);
          assert.equal(currentGuiExecutionTurn(), undefined);
          assert.equal(currentToolInvocation(), undefined);
          assert.equal(currentTurnUserText(), undefined);
          assert.equal(isHeadlessTurn(), false);
          assert.equal(isSchedulerBackgroundTurn(), false);
          assert.throws(() => assertExecutionContext(worker), /bound tool/);
          await runWithTurnUserText('scheduler-only', () => runAsWorkerTool(
            { sessionId: 'child', workspaceId: 'b' }, async () => {
              assert.equal(currentAgentSessionId(), 'child');
              assert.equal(isSchedulerInvocation(), false);
              assert.equal(currentTurnUserText(), undefined);
            }));
          assert.equal(currentExecution(), scheduler);
        }))));
    assert.equal(currentTurnUserText(), 'sender-only');
    assert.equal(currentExecution(), worker);
  })));
assert.equal(currentPrincipal().kind, 'host');
await runAsHuman(async human => assert.equal(human.principal.kind, 'human'));

const gates = [Promise.withResolvers(), Promise.withResolvers()];
await Promise.all(gates.map((gate, i) => runAsWorkerTool({ sessionId: 'w' + i, workspaceId: 'space' + i }, async grant => {
  gate.resolve();
  await gates[1 - i].promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(currentExecution(), grant);
  assert.equal(currentAgentWorkspaceId(), 'space' + i);
  assert.equal(currentAgentSessionId(), 'w' + i);
})));

const late = Promise.withResolvers();
let callback, old;
await runAsSchedulerTool(async grant => {
  old = grant;
  callback = late.promise.then(() => {
    assert.throws(() => currentPrincipal(), /ended/);
    assert.throws(() => runAsSchedulerTool(() => {}), /ended/);
    assert.equal(runOutsideAgentScope(() => currentPrincipal().kind), 'host');
  });
});
late.resolve();
await callback;
assert.throws(() => old.assertCurrent(), /ended/);
const stop = new AbortController();
await runAsHostTool({ signal: stop.signal }, async grant => {
  stop.abort();
  assert.throws(() => grant.assertCurrent(), /abort/i);
});

const bucket = { schedulerSession: { sessionId: 'live' } };
const inTurn = (id, run, options) => runWithDeliveryOrigin(bucket, 'ws', id, undefined, !!options?.remoteSignal,
  () => runAsSchedulerTool(run, { workspaceId: 'ws' }), options);
let native;
await inTurn('first', async grant => {
  native = captureDeliveryTurn('ws');
  assert.equal(grant.principal.schedulerSessionId, 'live');
  await runOutsideAgentScope(() => inTurn('successor', async second => {
    assert.equal(second.turnId, 'successor');
    assert.throws(() => grant.assertCurrent(), /ended/);
    assert.throws(() => native(() => {}), /ended/);
  }));
  assert.equal(currentDeliveryTurn('ws'), undefined);
});
await inTurn('switch', async grant => {
  bucket.schedulerSession = { sessionId: 'other' };
  assert.throws(() => grant.assertCurrent(), /ended/);
  bucket.schedulerSession = { sessionId: 'live' };
  assert.throws(() => grant.assertCurrent(), /ended/);
});
const controller = new AbortController();
await inTurn('remote', async grant => {
  assert.equal(grant.principal.remote, true);
  controller.abort();
  assert.throws(() => grant.assertCurrent(), /ended/);
}, { remoteSignal: controller.signal, remoteScope: 'a'.repeat(64) });

runWithToolInvocation({ sessionId: 'same', turnId: 'first', toolCallId: 'old' }, () => {
  runWithToolInvocation({ sessionId: 'same', turnId: 'second', toolCallId: 'new' }, () => {
    assert.deepEqual(currentToolInvocation(), { sessionId: 'same', turnId: 'second', toolCallId: 'new' });
  });
  assert.equal(currentToolInvocation().toolCallId, 'old');
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log('agent-scope: all ok');
