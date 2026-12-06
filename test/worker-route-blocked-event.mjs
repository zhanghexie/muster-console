/**
 * 路由交付不确定（worker_route_blocked）唤醒链路。
 *
 * 缺口：Worker 路由进入 delivery-unknown / blocked 时，心跳守卫（R3）只覆盖
 * working/quiet，`isSessionStallEligible` 明确排除 idle/blocked，于是调度永远收不到
 * 这条信号——Git 颜色 Worker 就是这样静默卡死的。修法不是放宽守卫（把 blocked 伪装成
 * 停滞会污染心跳语义），而是新增一条 routed-blocked 专属事件：`sessions.noteWorkerRoute`
 * 落库后直接产出一条可唤醒的编排事件，去重维度是 attempt。
 *
 * 覆盖：事件枚举/文案/去重键、策略底线（用户规则不能静音）、事件泵过滤与去重、
 * 以及「只在一处漏斗发」的源码守卫。
 *
 * 运行: node test/worker-route-blocked-event.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-route-blocked-'));
const compile = createSharedCompiler(root, tmp);

const {
  ORCH_EVENT_KINDS,
  orchEventKindLabel,
  orchEventKey,
  shouldUplinkOrchEvent,
  enqueueOrchEvent,
  aggregateOrchEvents
} = await import(pathToFileURL(compile('shared/notifyQueue.ts')).href);
const { decidePolicyAction, describeSubscriptionPolicy, emptySubscriptionPolicy, POLICY_FLOOR } = await import(
  pathToFileURL(compile('shared/subscriptionPolicy.ts')).href
);
const {
  OrchestratorEventPump,
  bindOrchestratorEventPump,
  noteWorkerRouteBlocked
} = await import(pathToFileURL(compile('main/orchestrator/events.ts')).href);

const KIND = 'worker_route_blocked';

function makeCtx(sessions, workspaces = []) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return {
    sessions: {
      get: (id) => byId.get(id),
      listByWorkspace: (ws) => sessions.filter((s) => s.workspaceId === ws)
    },
    config: { get: () => ({ workspaces }) }
  };
}

function makePump(ctx, nowFn = () => 1_000) {
  return new OrchestratorEventPump({
    ctx,
    now: nowFn,
    // 不起真定时器：flush 与本用例无关，真定时器还会吊住进程
    setTimeout: () => 0,
    clearTimeout: () => {},
    enabled: () => true
  });
}

const orchSession = (over = {}) => ({
  id: 's-orch',
  name: 'Git 颜色',
  workspaceId: 'ws1',
  orchestrated: true,
  ...over
});

// ---------- 1) 事件枚举 / 文案 / 默认策略 ----------
{
  assert.ok(ORCH_EVENT_KINDS.includes(KIND), `${KIND} 必须进 ORCH_EVENT_KINDS`);
  assert.equal(orchEventKindLabel(KIND), '路由交付不确定', '通知/摘要里要有中文文案');
  assert.equal(shouldUplinkOrchEvent(KIND), true, '不是降级为纯观测的 kind');
  // 底线：用户规则写 mute 也必须唤醒
  const decision = decidePolicyAction(
    { kind: KIND, sessionId: 's-orch', orchestrated: true, trigger: 'delivery-unknown' },
    { version: 1, rules: [{ id: 'm', match: { kind: KIND }, action: 'mute' }], timing: {}, guards: {} }
  );
  assert.equal(decision.action, 'wake', '用户规则不得静音路由交付不确定');
  assert.equal(decision.floorOverride, true, '须由底线层强制升级为 wake');
  assert.equal(decidePolicyAction({ kind: KIND }, null).action, 'wake', '内置默认即唤醒');
  assert.ok(
    POLICY_FLOOR.some((f) => f.match.kind === KIND),
    'POLICY_FLOOR 须显式登记该 kind'
  );
  const described = describeSubscriptionPolicy(emptySubscriptionPolicy());
  assert.equal(described.eventKinds[KIND], '路由交付不确定', '设置页事件清单要带新 kind');
  console.log('ok: 事件枚举/文案/策略底线');
}

// ---------- 2) 去重键按 attempt 区分 ----------
{
  const a1 = orchEventKey(KIND, 'ws1', 's-orch', '1');
  const a1b = orchEventKey(KIND, 'ws1', 's-orch', '1');
  const a2 = orchEventKey(KIND, 'ws1', 's-orch', '2');
  assert.equal(a1, a1b, '同 attempt 同键（后到覆盖）');
  assert.notEqual(a1, a2, '新 attempt 重新武装');
  const merged = enqueueOrchEvent(
    [{ id: 'e1', kind: KIND, workspaceId: 'ws1', sessionId: 's-orch', ts: 1_000, key: a1, detail: 'attempt 1' }],
    { id: 'e2', kind: KIND, workspaceId: 'ws1', sessionId: 's-orch', ts: 1_100, key: a1, detail: 'attempt 1 again' }
  );
  assert.equal(merged.replaced, true, '同键视为覆盖而非新增');
  assert.equal(merged.queue.length, 1, '同键合并成一条');
  assert.equal(merged.queue[0].detail, 'attempt 1 again', '保留最新 detail');
  assert.equal(merged.queue[0].id, 'e1', '覆盖保留原 id，避免下游把同一风险当新事件');
  const text = aggregateOrchEvents(merged.queue);
  assert.match(text, /路由交付不确定/, '上行摘要须用中文文案');
  assert.match(text, /attempt 1 again/);
  console.log('ok: 去重键按 attempt');
}

// ---------- 3) 事件泵：入队 / 同 attempt 去重 / 新 attempt 再报 ----------
{
  const ctx = makeCtx([orchSession()]);
  const pump = makePump(ctx);
  bindOrchestratorEventPump(pump);

  noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-orch', sessionName: 'Git 颜色', attempt: 1, reason: 'delivery-unknown' });
  let q = pump.peek('ws1');
  assert.equal(q.length, 1, '首次 blocked 必须入队（调度可被唤醒）');
  assert.equal(q[0].kind, KIND);
  assert.equal(q[0].sessionId, 's-orch');
  assert.equal(q[0].sessionName, 'Git 颜色');
  assert.match(q[0].detail ?? '', /attempt 1/, '证据要带 attempt');
  assert.match(q[0].detail ?? '', /delivery-unknown/, '证据要带 reason');
  assert.match(q[0].detail ?? '', /请检查上次尝试/, '未知交付应指向核对');

  // 同一 attempt 重复调用（轮询 / 多次 noteWorkerRoute）不刷屏
  noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-orch', attempt: 1, reason: 'delivery-unknown' });
  noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-orch', attempt: 1, reason: 'delivery-unknown' });
  assert.equal(pump.peek('ws1').length, 1, '同 attempt 只留一条');

  // 新 attempt 重新武装
  noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-orch', attempt: 2, reason: 'invalid-choice', retryInitialDelivery: true,
    detail: "HTTP 400 (invalid_parameter_error) 'reasoning_effort' must be one of: 'low', 'high', 'max'" });
  q = pump.peek('ws1');
  assert.equal(q.length, 2, '新 attempt 必须再报');
  assert.match(q[1].detail ?? '', /attempt 2/);
  assert.match(q[1].detail ?? '', /retryInitialDelivery:true/);
  assert.match(q[1].detail ?? '', /HTTP 400.*reasoning_effort/);
  bindOrchestratorEventPump(null);
  console.log('ok: 泵入队 + attempt 去重 + 新 attempt 重报');
}

// ---------- 4) 不该报的场景：手工会话 / hidden / archived / 已 done ----------
{
  const cases = [
    [{ orchestrated: false }, '手工会话'],
    [{ hidden: true }, '隐藏会话'],
    [{ archived: true }, '归档会话'],
    [{ phase: { value: 'done', since: 1 } }, '已完成会话']
  ];
  for (const [over, why] of cases) {
    const ctx = makeCtx([orchSession(over)]);
    const pump = makePump(ctx);
    bindOrchestratorEventPump(pump);
    noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-orch', attempt: 1, reason: 'delivery-unknown' });
    assert.deepEqual(pump.peek('ws1'), [], `${why}不得唤醒调度（无简报上下文/已收口）`);
    bindOrchestratorEventPump(null);
  }
  // 未知会话（已被删除）同样不报
  const pump = makePump(makeCtx([]));
  bindOrchestratorEventPump(pump);
  noteWorkerRouteBlocked({ workspaceId: 'ws1', sessionId: 's-gone', attempt: 1, reason: 'delivery-unknown' });
  assert.deepEqual(pump.peek('ws1'), [], '查无此会话不报');
  bindOrchestratorEventPump(null);
  console.log('ok: 手工会话/隐藏/归档/done/未知会话过滤');
}

// ---------- 5) 正常 idle / 恢复成功不产生本事件 ----------
{
  const ctx = makeCtx([orchSession()]);
  const pump = makePump(ctx);
  // 其它 kind（例如恢复后的相位事件）不会顺手带出 worker_route_blocked
  pump.enqueue({ kind: 'phase', workspaceId: 'ws1', sessionId: 's-orch', extraKey: 'needs_you', detail: 'phase → needs_you' });
  assert.deepEqual(
    pump.peek('ws1').filter((e) => e.kind === KIND),
    [],
    '正常相位事件不得伪造路由交付不确定'
  );
  console.log('ok: 正常相位不误报');
}

// ---------- 6) 源码守卫：单漏斗发射 ----------
{
  const sessionsSrc = fs.readFileSync(path.join(root, 'src/main/sessions.ts'), 'utf8');
  const routeStart = sessionsSrc.indexOf('\n  noteWorkerRoute(');
  assert.ok(routeStart > 0, 'sessions.ts 须有 noteWorkerRoute 定义');
  const bodyStart = sessionsSrc.indexOf('{', routeStart);
  const bodyEnd = sessionsSrc.indexOf('\n  }\n', bodyStart);
  const body = sessionsSrc.slice(bodyStart, bodyEnd);
  assert.match(body, /phase === 'blocked'/, 'noteWorkerRoute 须在 blocked 分支发事件');
  assert.match(body, /noteWorkerRouteBlocked\(/, '必须走 noteWorkerRouteBlocked，单一漏斗');
  assert.equal(
    (sessionsSrc.match(/noteWorkerRouteBlocked\(/g) ?? []).length,
    1,
    '只允许 noteWorkerRoute 内一处调用（三入口都走该漏斗，不得各自再发）'
  );

  const eventsSrc = fs.readFileSync(path.join(root, 'src/main/orchestrator/events.ts'), 'utf8');
  assert.match(eventsSrc, /'worker_route_blocked'/, 'events.ts 需登记 kind');
  assert.match(
    eventsSrc,
    /sessionEventAllowed[\s\S]{0,400}'worker_route_blocked'/,
    'sessionEventAllowed 白名单须登记该 kind（过滤 hidden/archived/非编排/done）'
  );

  const policySrc = fs.readFileSync(path.join(root, 'src/shared/subscriptionPolicy.ts'), 'utf8');
  assert.match(
    policySrc,
    /POLICY_FLOOR[\s\S]*kind: 'worker_route_blocked'/,
    'POLICY_FLOOR 须登记该 kind 防用户静音'
  );
  console.log('ok: 源码单漏斗与白名单守卫');
}

console.log('\nall worker-route-blocked event checks passed');
