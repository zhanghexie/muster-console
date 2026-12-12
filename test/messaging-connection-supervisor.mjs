import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

const channels = {
  qq: 'dsh-im:qq', wecom: 'dsh-im:wecom', dingtalk: 'dsh-dingtalk',
  weixin: 'dsh-weixin', feishu: 'dsh-feishu', shared: 'dsh-im:slack',
};

for (const [key, prefix] of Object.entries(channels)) {
  const adapter = await import(`../src/main/messaging/dsh-im/adapters/host/channels/${key}/connection-supervisor.mjs`);
  const create = adapter.createConnectionSupervisor ?? adapter.createTokenConnectionSupervisor;
  test(`${key} startup, retry backoff, recovery and shutdown`, async () => {
    const timers = new Set(), warnings = [], reports = [], fallback = [];
    let statusReads = 0, pending;
    const controller = {
      initialize: async () => pending,
      status: async () => { statusReads++; return { bots: [{ connected: pending.totals.connected === 1 }] }; },
      reportRestoreFailure: async error => { reports.push(error); throw error; },
    };
    const options = {
      channel: 'slack', controller, logger: { warn: (...args) => warnings.push(args) },
      diagnostics: { report: (...args) => fallback.push(args) },
      retryDelaysMs: [-1, 20, 40], healthyIntervalMs: 100,
      setTimeoutImpl(run, delay) { const timer = { run, delay }; timers.add(timer); return timer; },
      clearTimeoutImpl(timer) { assert(timers.delete(timer)); },
    };
    assert.throws(() => create({ ...options, controller: {} }), /requires a controller/);
    const monitor = create(options).start().start();
    async function tick(delay, response) {
      assert.equal(timers.size, 1);
      const [timer] = timers;
      assert.equal(timer.delay, delay);
      timers.delete(timer);
      pending = response;
      timer.run();
      await setImmediate();
    }
    const offline = { totals: { configured: 1, connected: 0 } };
    await tick(0, offline);
    assert.deepEqual(await monitor.ready, key === 'feishu' ? { bots: [{ connected: false }] } : offline);
    assert.equal(statusReads, key === 'feishu' ? 1 : 0);
    assert(warnings[0][0].startsWith(`[${prefix}] 0/1 ${key === 'weixin' ? 'accounts' : 'bots'} connected`));
    const failure = new Error('offline');
    await tick(20, Promise.reject(failure));
    if (key === 'weixin') {
      assert.deepEqual(reports, [failure]);
      assert.equal(fallback[0][1].operation, 'connection.restore');
      assert.equal(warnings.length, 1);
    } else {
      assert.equal(warnings[1][1], failure);
      assert(warnings[1][0].endsWith('in 40ms'));
    }
    await tick(40, { totals: { configured: 1, connected: 1 } });
    await tick(100, offline);
    assert.equal([...timers][0].delay, 20);
    await monitor.close();
    monitor.start();
    assert.equal(timers.size, 0);

    const inflight = create(options).start();
    let finish;
    await tick(0, new Promise(resolve => { finish = resolve; }));
    let stopped = false;
    const stop = inflight.close().then(() => { stopped = true; });
    await setImmediate();
    assert.equal(stopped, false);
    finish(offline);
    await stop;
    assert.equal(await inflight.ready, null);
    assert.equal(timers.size, 0);
  });
}
