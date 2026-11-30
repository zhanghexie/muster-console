/**
 * 更新重启看门狗时间线（src/main/updater/watchdog.ts）。
 *
 * 2026-11-30 beta.3 事故：Windows 静默安装后应用窗口直接消失，安装器 5 分钟后才落地、
 * 新实例没有可判定的升起记录。看门狗就是这条链路的兜底：安装器结束后自己拉起安装版，
 * 并要求「应用已在跑就不许重复拉起」「安装器起不来也要重启而不是干等」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-updater-watchdog-'));
const APP = 'C:\\Program Files\\Muster Console\\MusterConsole.exe';
const INSTALLER = 'C:\\Users\\me\\AppData\\Local\\muster-console-updater\\pending\\Muster-Console-0.1.36-beta.3-Setup.exe';

const TIMING = {
  appExitGraceMs: 400,
  pollMs: 10,
  installerStartGraceMs: 100,
  handoffGraceMs: 30,
  budgetMs: 1_000,
  relaunchAttempts: 3,
  relaunchVerifyMs: 40
};

/** 假世界：时钟由 sleep 推进，run(state) 每 tick 决定进程表怎么变。 */
function fakeWorld(run, { launchWorks = true } = {}) {
  const world = {
    clock: 0,
    appPidAlive: true,
    running: new Set(),
    launches: 0,
    log: [],
    notified: []
  };
  const deps = {
    isProcessAlive: () => world.appPidAlive,
    isRunning: name => world.running.has(name),
    launch: () => {
      world.launches += 1;
      if (launchWorks) world.running.add(path.basename(APP));
      return true;
    },
    notify: text => world.notified.push(text),
    log: (event, data) => world.log.push({ event, data, at: world.clock }),
    sleep: async ms => {
      world.clock += ms;
      run?.(world);
    },
    now: () => world.clock
  };
  return { world, deps };
}

const events = world => world.log.map(entry => entry.event);

try {
  const compile = createSharedCompiler(process.cwd(), temp);
  const { watchInstall, exeName, DEFAULT_TIMING } = await import(
    pathToFileURL(compile('main/updater/watchdog.ts')).href
  );
  const installerName = path.basename(INSTALLER);
  const appName = path.basename(APP);
  const plan = {
    appExe: APP,
    appPid: 4242,
    installerPath: INSTALLER,
    fromVersion: '0.1.36-beta.2',
    toVersion: '0.1.36-beta.3',
    triggeredAt: 0,
    logFile: path.join(temp, 'updater-install.log'),
    outcomeFile: path.join(temp, 'install-outcome.json')
  };

  assert.equal(exeName(APP), appName, 'exeName 只取文件名，用作 tasklist 过滤');
  assert.ok(DEFAULT_TIMING.budgetMs >= 5 * 60_000, '预算必须覆盖慢安装器；太短会误判成超时');

  // 1) 正常链路：应用退出 → 安装器干活 → 结束后看门狗拉起新实例
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
      if (w.clock >= 30 && w.clock < 200) w.running.add(installerName);
      if (w.clock >= 200) w.running.delete(installerName);
    });
    const result = await watchInstall(plan, deps, TIMING);
    assert.equal(result.outcome, 'relaunched');
    assert.equal(world.launches, 1, '安装器结束后应当只拉起一次');
    const trail = events(world);
    for (const name of ['watch-start', 'app-exited', 'installer-started', 'installer-finished', 'relaunch-ok']) {
      assert.ok(trail.includes(name), `时间线缺少 ${name}: ${trail.join(' → ')}`);
    }
    assert.deepEqual(world.notified, [], '成功链路不该弹失败提示');
  }

  // 2) 安装器的 --force-run 已经拉起新实例：看门狗不许再拉一个（双实例/锁冲突）
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
      if (w.clock >= 30 && w.clock < 120) w.running.add(installerName);
      if (w.clock >= 120) {
        w.running.delete(installerName);
        w.running.add(appName);
      }
    });
    const result = await watchInstall(plan, deps, TIMING);
    assert.equal(result.outcome, 'app-running');
    assert.equal(world.launches, 0, '应用已在运行就绝不能重复拉起');
  }

  // 3) 安装器刚结束、NSIS 的 --force-run 还在拉起新实例（晚几秒才可见）：
  //    交接宽限内看到应用就不许再拉，否则后到的一方撞单实例锁并弹「已在运行」。
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
      if (w.clock >= 30 && w.clock < 120) w.running.add(installerName);
      if (w.clock >= 120) w.running.delete(installerName);
      if (w.clock >= 170) w.running.add(appName);
    });
    const result = await watchInstall(plan, deps, { ...TIMING, handoffGraceMs: 300 });
    assert.equal(result.outcome, 'app-running');
    assert.equal(world.launches, 0, '交接宽限内看到新实例就不能重复拉起');
  }

  // 4) 安装器压根没起来（spawn 失败/立刻中止）：过了宽限仍要拉起应用，不能干等
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
    });
    const result = await watchInstall(plan, deps, TIMING);
    assert.equal(result.outcome, 'relaunched');
    assert.ok(events(world).includes('installer-missing'));
    assert.equal(world.launches, 1);
  }

  // 5) 拉起多次仍起不来：必须给出明确失败结论（上层据此弹窗+写标记），不许假成功
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
      if (w.clock >= 30 && w.clock < 60) w.running.add(installerName);
      if (w.clock >= 60) w.running.delete(installerName);
    }, { launchWorks: false });
    const result = await watchInstall(plan, deps, TIMING);
    assert.equal(result.outcome, 'relaunch-failed');
    assert.equal(world.launches, TIMING.relaunchAttempts);
  }

  // 6) 安装器长期不结束：超时结论，且不能抢在安装器前面拉起（会撞文件锁）
  {
    const { world, deps } = fakeWorld(w => {
      if (w.clock >= 20) w.appPidAlive = false;
      w.running.add(installerName);
    });
    const result = await watchInstall(plan, deps, TIMING);
    assert.equal(result.outcome, 'timeout');
    assert.equal(world.launches, 0, '安装器还在跑时不许拉起');
  }

  // 7) 应用退出慢：看门狗必须先等原进程退出，不能把自己的进程当成「新实例已起来」
  {
    let polls = 0;
    const { world, deps } = fakeWorld(w => {
      if (w.appPidAlive) polls += 1;
      if (w.clock >= 300) w.appPidAlive = false;
      if (w.clock >= 400 && w.clock < 500) w.running.add(installerName);
    });
    const result = await watchInstall(plan, deps, TIMING);
    assert.ok(polls > 1, '退出慢时必须持续等待');
    assert.ok(events(world).includes('app-exited'));
    assert.equal(result.outcome, 'relaunched');
  }

  console.log('updater-watchdog: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}