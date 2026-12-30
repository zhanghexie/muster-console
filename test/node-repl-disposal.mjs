import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'node-repl-disposal-'));
const sessions = [], managers = [], restore = [];
const until = async predicate => { const deadline = Date.now() + 3000; while (!predicate()) { assert.ok(Date.now() < deadline, 'condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)); } };
const esrchError = () => Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
const createFakeChild = (pid, { autoReply = true, onKill } = {}) => {
  const child = new EventEmitter();
  child.pid = pid;
  child.connected = true;
  child.exitCode = null;
  child.signalCode = null;
  child.ref = () => child;
  child.unref = () => child;
  child.disconnect = () => { child.connected = false; };
  child.send = (msg) => {
    if (!child.connected) throw new Error('IPC channel closed');
    if (autoReply && msg && typeof msg === 'object' && !String(msg.code ?? '').includes('__HANG__')) {
      setImmediate(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.emit('message', { id: msg.id, secret: msg.secret, ok: true, text: '1', hasValue: true, lines: [] });
      });
    }
  };
  child.kill = (sig = 'SIGTERM') => (onKill ? onKill(sig) : false);
  child.forceExit = (code = 0, signal = null) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.connected = false;
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
  };
  return child;
};
try {
  const compile = createSharedCompiler(process.cwd(), fixture);
  const sessionUrl = pathToFileURL(compile('main/nodeRepl/session.ts')).href;
  const { NodeReplSession, NodeReplKernelHandle } = await import(sessionUrl);
  const { NodeReplManager } = await import(pathToFileURL(compile('main/nodeRepl/manager.ts')));
  // A CLI host with no remaining work must be able to exit naturally. In
  // particular, an idle kernel's IPC channel must not keep its parent alive.
  const host = `
    import { NodeReplSession } from ${JSON.stringify(sessionUrl)};
    const session = new NodeReplSession();
    await session.run('globalThis.n = 41');
    const result = await session.run('Promise.resolve(n + 1)');
    if (result.status !== 'ok' || result.text.trim() !== '42') throw new Error('session did not resume');
    console.log('idle');
  `;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', host], {
    encoding: 'utf8', timeout: 8000, windowsHide: true
  }).trim(), 'idle');

  const idle = new NodeReplSession(); sessions.push(idle);
  await idle.run('globalThis.timer = setInterval(() => {}, 1000); 1');
  const worker = idle.worker, originalTerminate = worker.terminate.bind(worker);
  let allowTermination, exited = false, disposed = false;
  restore.push(() => { worker.terminate = originalTerminate; allowTermination?.(); });
  worker.once('exit', () => { exited = true; });
  worker.terminate = () => new Promise((resolve, reject) => { allowTermination = () => originalTerminate().then(resolve, reject); });
  const closing = idle.dispose(); closing.then(() => { disposed = true; });
  assert.equal(idle.dispose(), closing, 'concurrent disposal shares termination barrier');
  await until(() => allowTermination);
  assert.equal(disposed, false, 'dispose does not resolve on a termination request');
  await assert.rejects(idle.run('2'), /disposed/);
  allowTermination(); await closing; worker.terminate = originalTerminate;
  assert.equal(exited, true, 'native worker exit precedes successful disposal');
  assert.equal(idle.isCurrentGeneration(idle.generation), false, 'disposed session has no usable current generation');

  const queued = new NodeReplSession(); sessions.push(queued);
  const active = queued.run('new Promise(() => {})', { timeoutMs: 5000 });
  await until(() => queued.activeRuns === 1);
  const pending = queued.run('globalThis.mustNotRun = true; 2');
  await queued.dispose();
  assert.equal((await active).status, 'cancel');
  assert.equal((await pending).status, 'cancel');
  assert.equal(queued.worker, null, 'accepted queued work cannot rebuild a disposed worker');

  const late = new NodeReplSession(); sessions.push(late);
  const lateResult = late.run('new Promise(resolve => setTimeout(() => resolve("late result"), 150))');
  await until(() => late.activeRuns === 1);
  const lateWorker = late.worker, terminateLate = lateWorker.terminate.bind(lateWorker);
  lateWorker.terminate = async () => { throw Error('late worker termination denied'); };
  try {
    await assert.rejects(late.dispose(), /termination denied/);
    assert.equal((await lateResult).status, 'cancel', 'a disposed generation cannot publish a late success when terminate failed');
  } finally { lateWorker.terminate = terminateLate; await late.dispose(); }

  const timeout = new NodeReplSession(); sessions.push(timeout);
  const timeoutResult = timeout.run('new Promise(() => {})', { timeoutMs: 1000 });
  await until(() => timeout.activeRuns === 1);
  const timeoutWorker = timeout.worker, terminateTimeout = timeoutWorker.terminate.bind(timeoutWorker);
  timeoutWorker.terminate = async () => { throw Error('timeout termination denied'); };
  try {
    const result = await timeoutResult;
    assert.equal(result.status, 'error', 'timeout does not claim successful kernel reset after terminate failed');
    assert.equal(result.kernelReset, false, 'failed termination must not claim kernelReset=true');
    assert.match(result.text, /回收失败/);
  } finally { timeoutWorker.terminate = terminateTimeout; await timeout.dispose(); }

  const manager = new NodeReplManager(); managers.push(manager);
  const bad = manager.getOrCreate('bad'), good = manager.getOrCreate('good');
  await Promise.all([bad.run('1'), good.run('2')]);
  const badWorker = bad.worker, terminateBad = badWorker.terminate.bind(badWorker);
  let goodExited = false;
  good.worker.once('exit', () => { goodExited = true; });
  badWorker.terminate = async () => { throw Error('fixture terminate denied'); };
  try {
    const all = manager.disposeAll();
    assert.throws(() => manager.getOrCreate('new'), /stopping/);
    await assert.rejects(all, /fixture terminate denied/);
    assert.equal(goodExited, true, 'one failed terminate does not skip another session');
    assert.equal(manager.size, 1, 'failed owner stays registered');
    assert.equal(manager.peek('bad'), bad);
  } finally { badWorker.terminate = terminateBad; }
  await manager.disposeAll();
  assert.equal(manager.size, 0, 'retry can release a previously failed owner');

  // ------------------------------------- P1-8 故障注入：Windows Job reclaim 失败/超时 -> 有界报错、清除 terminatePromise、manager 保留 owner 且重试可成功
  {
    const jobManager = new NodeReplManager(); managers.push(jobManager);
    const stuckSession = jobManager.getOrCreate('job-stuck');
    let fakeChild;
    let reclaimMode = 'fail'; // 'fail' -> 'hang' -> 'ok'
    let jobClosed = false;
    let reclaimCalls = 0;
    let releaseCalls = 0;
    let spawnOptionsSeen;
    stuckSession.kernelOptions = {
      platform: 'win32',
      terminateTimeoutMs: 90,
      spawnProcess: (_cmd, _args, opts) => {
        spawnOptionsSeen = opts;
        fakeChild = createFakeChild(51001);
        return fakeChild;
      },
      createWindowsJob: () => ({
        open: () => {},
        assign: () => {},
        isClosed: () => jobClosed,
        release: () => { releaseCalls += 1; jobClosed = true; },
        reclaim: async () => {
          reclaimCalls += 1;
          if (reclaimMode === 'fail') throw new Error('TerminateJobObject failed (Win32 error 5)');
          if (reclaimMode === 'hang') return new Promise(() => {});
          jobClosed = true;
          releaseCalls += 1;
          fakeChild.forceExit(1);
        }
      })
    };
    const r = await stuckSession.run('1');
    assert.equal(r.status, 'ok');
    assert.equal(spawnOptionsSeen.detached, false, 'win32 does not pass detached: true');
    const stuckWorker = stuckSession.worker;
    assert.equal(stuckWorker.hasWindowsJob, true);
    assert.equal(stuckWorker.isWindowsJobClosed, false);

    // 1) reclaim 直接抛错：不得吞错，必须清除 terminatePromise 且 manager 保留 owner
    await assert.rejects(jobManager.dispose('job-stuck'), /TerminateJobObject failed/);
    assert.equal(reclaimCalls, 1);
    assert.equal(stuckWorker.terminatePromise, undefined, 'failed terminate must clear terminatePromise for retry');
    assert.equal(stuckWorker.isReclaimed, false);
    assert.equal(stuckWorker.isWindowsJobClosed, false, 'failed reclaim keeps Job open for retry');
    assert.equal(jobManager.size, 1, 'manager keeps failed owner registered');
    assert.equal(jobManager.peek('job-stuck'), stuckSession);

    // 2) reclaim 永不返回：有界截止时间超时 reject，不会无限挂死
    reclaimMode = 'hang';
    const hangStarted = Date.now();
    await assert.rejects(jobManager.dispose('job-stuck'), /Timed out/);
    assert.ok(Date.now() - hangStarted < 1000, 'bounded terminate timeout prevents infinite hang');
    assert.equal(reclaimCalls, 2);
    assert.equal(stuckWorker.terminatePromise, undefined, 'timed out terminate clears terminatePromise');
    assert.equal(jobManager.size, 1, 'manager still keeps failed owner after timeout');

    // 3) 恢复后二次重试成功回收并释放 Job 句柄
    reclaimMode = 'ok';
    await jobManager.dispose('job-stuck');
    assert.equal(reclaimCalls, 3);
    assert.equal(releaseCalls, 1);
    assert.equal(stuckWorker.isReclaimed, true);
    assert.equal(stuckWorker.isWindowsJobClosed, true);
    assert.equal(jobManager.size, 0, 'retry releases owner cleanly');
  }

  // ------------------------------------- P1-8 故障注入：Windows taskkill 降级路径报错/不退出 + Abort 不挂死且不伪报 kernelReset:true
  {
    let fakeChild;
    let taskkillMode = 'error'; // 'error' | 'no-exit' | 'ok'
    let taskkillCalls = 0;
    const s = new NodeReplSession({
      platform: 'win32',
      terminateTimeoutMs: 90,
      spawnProcess: () => {
        fakeChild = createFakeChild(51002);
        return fakeChild;
      },
      createWindowsJob: () => null,
      execFileProcess: (_file, args, _opts, cb) => {
        taskkillCalls += 1;
        assert.deepEqual(args, ['/PID', '51002', '/T', '/F']);
        if (taskkillMode === 'error') {
          setImmediate(() => cb(Object.assign(new Error('Access is denied'), { code: 1 }), '', 'Access is denied'));
        } else if (taskkillMode === 'no-exit') {
          // 模拟 taskkill 返回成功但进程仍不退出，必须触发有界等待超时
          setImmediate(() => cb(null, '', ''));
        } else {
          setImmediate(() => {
            fakeChild.forceExit(1);
            cb(null, '', '');
          });
        }
        return {};
      }
    });
    sessions.push(s);
    const ac = new AbortController();
    const pendingRun = s.run('__HANG__', { timeoutMs: 5000, signal: ac.signal });
    await until(() => s.activeRuns === 1);
    const w = s.worker;
    const started = Date.now();
    ac.abort();
    const abortRes = await pendingRun;
    assert.ok(Date.now() - started < 1000, 'abort with failing taskkill must settle promptly');
    assert.equal(abortRes.status, 'error', 'abort with failing taskkill reports error, not cancel');
    assert.equal(abortRes.kernelReset, false, 'unreclaimed kernel must not claim kernelReset=true');
    assert.match(abortRes.text, /回收失败/);
    assert.match(abortRes.text, /Windows taskkill failed/);
    assert.equal(w.terminatePromise, undefined, 'terminatePromise cleared after taskkill error');

    // taskkill 返回成功但子进程仍不退出 -> 触发有界超时，不无限挂死
    taskkillMode = 'no-exit';
    const noExitStarted = Date.now();
    await assert.rejects(s.dispose(), /Timed out waiting for Node REPL process 51002 to exit/);
    assert.ok(Date.now() - noExitStarted < 1000, 'stubborn process triggers bounded exit timeout');
    assert.equal(w.terminatePromise, undefined);

    // 二次重试成功退出
    taskkillMode = 'ok';
    await s.dispose();
    assert.equal(taskkillCalls, 3);
    assert.equal(w.isReclaimed, true);
  }

  // ------------------------------------- P1-7 + P1-8：Windows taskkill 降级在根已退出后仍尝试清理，且 code 128 需校验进程确已消失
  {
    let fakeChild;
    let pidAlive = true;
    let taskkillCalls = 0;
    const handle = new NodeReplKernelHandle(128, {
      platform: 'win32',
      terminateTimeoutMs: 120,
      spawnProcess: () => {
        fakeChild = createFakeChild(51003);
        return fakeChild;
      },
      createWindowsJob: () => null,
      execFileProcess: (_file, args, _opts, cb) => {
        taskkillCalls += 1;
        assert.deepEqual(args, ['/PID', '51003', '/T', '/F']);
        setImmediate(() => cb(Object.assign(new Error('not found'), { code: 128 }), '', 'not found'));
        return {};
      },
      killProcess: (pid, sig) => {
        assert.equal(pid, 51003);
        assert.equal(sig, 0);
        if (pidAlive) return true;
        throw esrchError();
      }
    });
    // 根进程先自行退出
    fakeChild.forceExit(0);
    // code 128 但进程仍存活时不得误判成功
    await assert.rejects(handle.terminate(), /still alive/);
    assert.equal(taskkillCalls, 1, 'exited root must not skip taskkill fallback');
    assert.equal(handle.terminatePromise, undefined);
    // 进程确认消失（ESRCH）后重试成功
    pidAlive = false;
    await handle.terminate();
    assert.equal(taskkillCalls, 2);
    assert.equal(handle.isReclaimed, true);
  }

  // ------------------------------------- P1-7 + P1-8 跨平台模拟：POSIX (linux / darwin) 进程组清理、根先死不跳过、EPERM/超时重试
  for (const posixPlatform of ['linux', 'darwin']) {
    let fakeChild;
    let spawnOpts;
    const killLog = [];
    let pollChecks = 0;
    const handle = new NodeReplKernelHandle(128, {
      platform: posixPlatform,
      terminateTimeoutMs: 200,
      spawnProcess: (_cmd, _args, opts) => {
        spawnOpts = opts;
        fakeChild = createFakeChild(52001);
        return fakeChild;
      },
      killProcess: (pid, sig) => {
        killLog.push([pid, sig]);
        if (pid === -52001 && sig === 'SIGKILL') return true;
        if (pid === -52001 && sig === 0) {
          pollChecks += 1;
          if (pollChecks < 3) return true; // 模拟孙进程仍在退出中
          throw esrchError();
        }
        throw new Error(`unexpected kill(${pid}, ${String(sig)})`);
      }
    });
    assert.equal(spawnOpts.detached, true, `${posixPlatform} spawns kernel in its own process group`);
    // 根子进程先退出（模拟组长先死、后代仍在进程组内）
    fakeChild.forceExit(0);
    await handle.terminate();
    assert.deepEqual(killLog[0], [-52001, 'SIGKILL'], `${posixPlatform} must still SIGKILL -pid after root exit`);
    assert.equal(pollChecks, 3, `${posixPlatform} polls kill(-pid, 0) until ESRCH`);
    assert.equal(handle.isReclaimed, true);
  }

  {
    // POSIX 故障注入：EPERM 不得静默吞掉；顽固进程组不返 ESRCH 必须有界超时；manager 保留 owner 且重试可成功
    const posixManager = new NodeReplManager(); managers.push(posixManager);
    const posixSession = posixManager.getOrCreate('posix-stuck');
    let fakeChild;
    let mode = 'eperm'; // 'eperm' -> 'stuck-group' -> 'ok'
    posixSession.kernelOptions = {
      platform: 'linux',
      terminateTimeoutMs: 90,
      spawnProcess: () => {
        fakeChild = createFakeChild(52002);
        return fakeChild;
      },
      killProcess: (pid, sig) => {
        if (pid === -52002 && sig === 'SIGKILL') {
          if (mode === 'eperm') throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
          fakeChild.forceExit(null, 'SIGKILL');
          return true;
        }
        if (pid === -52002 && sig === 0) {
          if (mode === 'stuck-group') return true; // 组内后代拒绝退出 -> 触发有界超时
          throw esrchError();
        }
        throw esrchError();
      }
    };
    await posixSession.run('1');
    const posixWorker = posixSession.worker;

    // 1) SIGKILL EPERM 必须 reject，不吞错，清除 terminatePromise，保留 owner
    await assert.rejects(posixManager.dispose('posix-stuck'), /Failed to kill POSIX process group -52002/);
    assert.equal(posixWorker.terminatePromise, undefined);
    assert.equal(posixManager.size, 1);
    assert.equal(posixManager.peek('posix-stuck'), posixSession);

    // 2) SIGKILL 成功但进程组一直不返 ESRCH -> 有界超时 reject，清除 terminatePromise，保留 owner
    mode = 'stuck-group';
    const started = Date.now();
    await assert.rejects(posixManager.dispose('posix-stuck'), /Timed out waiting for POSIX process group -52002/);
    assert.ok(Date.now() - started < 1000, 'POSIX group wait must be bounded');
    assert.equal(posixWorker.terminatePromise, undefined);
    assert.equal(posixManager.size, 1);

    // 3) 进程组确认 ESRCH 后重试成功释放 owner
    mode = 'ok';
    await posixManager.dispose('posix-stuck');
    assert.equal(posixWorker.isReclaimed, true);
    assert.equal(posixManager.size, 0);
  }

  {
    // POSIX 边界：-pid 报 ESRCH 但根进程仍存活且 child.kill('SIGKILL') 返回 false -> 不得吞掉 false 返回值
    let fakeChild;
    const handle = new NodeReplKernelHandle(128, {
      platform: 'linux',
      terminateTimeoutMs: 90,
      spawnProcess: () => {
        fakeChild = createFakeChild(52003, { onKill: () => false });
        return fakeChild;
      },
      killProcess: (pid, sig) => {
        if (pid === -52003 && sig === 'SIGKILL') throw esrchError();
        if (pid === 52003 && sig === 0) return true; // 根仍存活
        throw esrchError();
      }
    });
    await assert.rejects(handle.terminate(), /child\.kill\('SIGKILL'\) returned false/);
    assert.equal(handle.terminatePromise, undefined);
    assert.equal(handle.isReclaimed, false);
    // 重试时允许 kill 成功并退出
    fakeChild.kill = () => { fakeChild.forceExit(null, 'SIGKILL'); return true; };
    await handle.terminate();
    assert.equal(handle.isReclaimed, true);
  }

  {
    // P1-7 + P1-8：执行中根进程先自杀（onExit），若后代回收失败不得冒充 kernelReset=true，且重试 dispose 可成功回收
    let fakeChild;
    let allowReclaim = false;
    let jobClosed = false;
    const s = new NodeReplSession({
      platform: 'win32',
      terminateTimeoutMs: 120,
      spawnProcess: () => {
        fakeChild = createFakeChild(51004);
        return fakeChild;
      },
      createWindowsJob: () => ({
        open: () => {},
        assign: () => {},
        isClosed: () => jobClosed,
        release: () => { jobClosed = true; },
        reclaim: async () => {
          if (!allowReclaim) throw new Error('descendant reclaim denied after root exit');
          jobClosed = true;
        }
      })
    });
    sessions.push(s);
    const runP = s.run('__HANG__', { timeoutMs: 5000 });
    await until(() => s.activeRuns === 1);
    const w = s.worker;
    // 根进程先自行退出，触发 onExit -> finishReset -> worker.terminate()
    fakeChild.forceExit(0);
    const exitRes = await runP;
    assert.equal(exitRes.status, 'error');
    assert.equal(exitRes.kernelReset, false, 'root exit with failed descendant reclaim must not claim kernelReset=true');
    assert.match(exitRes.text, /descendant reclaim denied after root exit/);
    assert.equal(w.terminatePromise, undefined);
    assert.equal(w.isWindowsJobClosed, false);

    allowReclaim = true;
    await s.dispose();
    assert.equal(w.isReclaimed, true);
    assert.equal(w.isWindowsJobClosed, true);
  }

  console.log('node-repl-disposal: OK (idle host exit, real child processes, queue admission, error aggregation, bounded timeout and retry)');
} finally {
  for (const reset of restore) reset();
  await Promise.allSettled([...sessions.map(session => session.dispose()), ...managers.map(manager => manager.disposeAll())]);
  fs.rmSync(fixture, { recursive: true, force: true });
}
