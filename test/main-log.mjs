/**
 * 主进程文件日志（黑匣子）：格式、落盘、轮转、console 接管、失败静默。
 * 还原修复（appendMainLog 去掉 rotate/静默，或 console 接管不落盘）时本文件应转红。
 * 运行: node test/main-log.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'main-log-'));
const compile = createSharedCompiler(root, tmp);
const { formatMainLogLine, MAIN_LOG_NAME, MAIN_LOG_MAX_BYTES } = await import(
  pathToFileURL(compile('shared/mainLog.ts')).href
);
const {
  appendMainLog,
  appendStructuredLogFile,
  flushMainLog,
  flushMainLogSync,
  formatConsoleArgs,
  installMainConsoleCapture,
  isFatalLogMessage,
  MAIN_LOG_QUEUE_MAX_LINES,
  MAIN_LOG_STORM_THRESHOLD,
  MAIN_LOG_STORM_WINDOW_MS
} = await import(pathToFileURL(compile('main/logs/mainLog.ts')).href);

// ── 格式：ISO 时间戳 + 级别 + 文本（尾部换行修剪） ──
const line = formatMainLogLine(Date.UTC(2026, 8, 25, 5, 0, 13), 'error', 'boom\n');
assert.equal(line, '2026-09-25T05:00:13.000Z [error] boom');

// ── 落盘：两条进同一个 main.log，每行一条 ──
const userData = path.join(tmp, 'ud');
appendMainLog(userData, 'log', '[boot] window shown');
appendMainLog(userData, 'warn', 'watch out', MAIN_LOG_MAX_BYTES);
const file = path.join(userData, 'logs', MAIN_LOG_NAME);
const text = fs.readFileSync(file, 'utf8');
const lines = text.trim().split('\n');
assert.equal(lines.length, 2);
assert.match(lines[0], /\[log\] \[boot\] window shown$/);
assert.match(lines[1], /\[warn\] watch out$/);

// ── 轮转：超阈值滚到 .old，新文件只剩后写的行 ──
const ud2 = path.join(tmp, 'ud2');
appendMainLog(ud2, 'log', 'x'.repeat(80), 64);
appendMainLog(ud2, 'log', 'fresh after rotate', 64);
assert.ok(fs.existsSync(path.join(ud2, 'logs', `${MAIN_LOG_NAME}.old`)), '旧文件应滚为 .old');
assert.ok(fs.readFileSync(path.join(ud2, 'logs', MAIN_LOG_NAME), 'utf8').includes('fresh after rotate'));

// ── console 参数格式化：util.format 语义（占位符 + inspect + Error 栈） ──
const formatted = formatConsoleArgs(['agent failed:', { code: 7 }, new Error('stack-marker')]);
assert.ok(formatted.startsWith('agent failed:'), formatted);
assert.ok(formatted.includes("code: 7"), formatted);
assert.ok(formatted.includes('stack-marker'), formatted);

// ── console 接管：调用 console.warn 即落盘（原 stdout 仍走） ──
const ud3 = path.join(tmp, 'ud3');
const origConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error
};
const restoreConsole = () => {
  console.log = origConsole.log;
  console.info = origConsole.info;
  console.warn = origConsole.warn;
  console.error = origConsole.error;
};
const installSilentCapture = (ud, options) => {
  // 替换底层实现为静默函数，避免测试刷屏 stdout
  console.log = () => {};
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
  installMainConsoleCapture(ud, options);
};

installMainConsoleCapture(ud3);
console.warn('captured via console');
restoreConsole();
assert.ok(fs.readFileSync(path.join(ud3, 'logs', MAIN_LOG_NAME), 'utf8').includes('captured via console'));

// ── 失败静默：userData 指到一个文件上（必然 mkdir/写失败）也不许抛 ──
const blocked = path.join(tmp, 'not-a-dir');
fs.writeFileSync(blocked, 'occupied', 'utf8');
assert.doesNotThrow(() => appendMainLog(blocked, 'error', 'must not throw'));
assert.doesNotThrow(() => appendStructuredLogFile(blocked, 'hang.log', 'must not throw'));

// ── 通用结构化日志工具 appendStructuredLogFile（含轮转） ──
const udStruct = path.join(tmp, 'ud-struct');
appendStructuredLogFile(udStruct, 'hang.log', '{"event":"hang-1","ms":1500}', 50);
appendStructuredLogFile(udStruct, 'hang.log', '{"event":"hang-2","ms":2500}', 50);
appendStructuredLogFile(udStruct, 'hang.log', '{"event":"hang-3","ms":3500}', 50);
const hangFile = path.join(udStruct, 'logs', 'hang.log');
assert.ok(fs.existsSync(`${hangFile}.old`), 'appendStructuredLogFile 超过阈值应轮转为 .old');
assert.ok(fs.readFileSync(hangFile, 'utf8').includes('"hang-3"'));

try {
  // ── 日志风暴：瞬间 200 次 console.log 进入异步合批，不全部同步阻塞落盘，flushMainLogSync 后完整保序 ──
  const udStorm = path.join(tmp, 'ud-storm');
  installSilentCapture(udStorm, { flushDelayMs: 80 });
  for (let i = 0; i < 200; i++) {
    console.log(`storm-line-${i}`);
  }
  const stormFile = path.join(udStorm, 'logs', MAIN_LOG_NAME);
  const beforeFlushLines = fs.readFileSync(stormFile, 'utf8').trim().split('\n');
  assert.equal(
    beforeFlushLines.length,
    MAIN_LOG_STORM_THRESHOLD,
    `正常窗口内只应同步落盘 ${MAIN_LOG_STORM_THRESHOLD} 行，其余进入异步合批队列（实际=${beforeFlushLines.length}）`
  );
  flushMainLogSync(udStorm);
  const afterFlushLines = fs.readFileSync(stormFile, 'utf8').trim().split('\n');
  assert.equal(afterFlushLines.length, 200, 'flushMainLogSync 后 200 行应完整落盘');
  assert.match(afterFlushLines[0], /storm-line-0$/);
  assert.match(afterFlushLines[19], /storm-line-19$/);
  assert.match(afterFlushLines[20], /storm-line-20$/);
  assert.match(afterFlushLines[199], /storm-line-199$/);
  restoreConsole();

  // ── 风暴期间带致命标记的 error 级与显式 appendMainLog 先排干待写缓冲再同步落盘，保序且不丢 ──
  const udOrder = path.join(tmp, 'ud-order');
  installSilentCapture(udOrder, { flushDelayMs: 200 });
  for (let i = 0; i < 60; i++) {
    console.log(`pre-err-${i}`);
  }
  console.error('[fatal] fatal-console-error');
  const orderFile = path.join(udOrder, 'logs', MAIN_LOG_NAME);
  const afterErr = fs.readFileSync(orderFile, 'utf8').trim().split('\n');
  assert.equal(afterErr.length, 61, '[fatal] console.error 应先排干 60 行再同步落盘自身');
  assert.match(afterErr[59], /pre-err-59$/);
  assert.match(afterErr[60], /\[error\] \[fatal\] fatal-console-error$/);

  for (let i = 0; i < 40; i++) {
    console.info(`post-err-${i}`);
  }
  appendMainLog(udOrder, 'error', 'explicit-crash-marker');
  const afterExplicit = fs.readFileSync(orderFile, 'utf8').trim().split('\n');
  assert.equal(afterExplicit.length, 102, '显式 appendMainLog 应先排干后续 40 行再落盘');
  assert.match(afterExplicit[100], /post-err-39$/);
  assert.match(afterExplicit[101], /\[error\] explicit-crash-marker$/);
  restoreConsole();

  // ── 超限风暴（行数超 2000）：丢弃中间行并写入 [main-log] dropped N lines during log storm ──
  const udCapLines = path.join(tmp, 'ud-cap-lines');
  installSilentCapture(udCapLines, { flushDelayMs: 200 });
  const totalBurst = MAIN_LOG_STORM_THRESHOLD + MAIN_LOG_QUEUE_MAX_LINES + 400;
  for (let i = 0; i < totalBurst; i++) {
    console.log(`cap-line-${i}`);
  }
  console.error('[fatal] must-survive-overflow');
  const capText = fs.readFileSync(path.join(udCapLines, 'logs', MAIN_LOG_NAME), 'utf8');
  const capLines = capText.trim().split('\n');
  assert.match(capText, /\[main-log\] dropped 400 lines during log storm/);
  assert.ok(capText.includes('cap-line-0'), '风暴起始行应保留');
  assert.ok(capText.includes(`cap-line-${totalBurst - 1}`), '风暴尾部最新行应保留');
  assert.match(capLines.at(-1), /\[error\] \[fatal\] must-survive-overflow$/, '致命 error 日志绝不可丢且在尾部');
  assert.ok(
    capLines.length <= MAIN_LOG_STORM_THRESHOLD + MAIN_LOG_QUEUE_MAX_LINES + 2,
    `总行数应受有界队列限制（实际=${capLines.length}）`
  );
  restoreConsole();

  // ── P1-14: 普通 console.error 风暴（含 [renderer console] 与伪造 [fatal]）受限频进异步队列不阻塞，真 [fatal] 即时同步落盘 ──
  assert.equal(isFatalLogMessage('[fatal] uncaughtException: boom'), true);
  assert.equal(isFatalLogMessage('[renderer gone] reason=crashed'), true);
  assert.equal(isFatalLogMessage('[child gone] type=GPU'), true);
  assert.equal(isFatalLogMessage('unhandledRejection: oops'), true);
  assert.equal(isFatalLogMessage('[renderer console] [fatal] spoofed page error'), false);
  assert.equal(isFatalLogMessage('[renderer console] TypeError: null'), false);

  const udErrSingle = path.join(tmp, 'ud-err-single');
  installSilentCapture(udErrSingle, { flushDelayMs: 200 });
  console.error('single-ordinary-error');
  assert.ok(
    fs.readFileSync(path.join(udErrSingle, 'logs', MAIN_LOG_NAME), 'utf8').includes('single-ordinary-error'),
    '未超 burst 阈值的普通单条 console.error 仍应立即同步落盘'
  );
  restoreConsole();

  const udErrStorm = path.join(tmp, 'ud-err-storm');
  installSilentCapture(udErrStorm, { flushDelayMs: 200 });
  const errStormFile = path.join(udErrStorm, 'logs', MAIN_LOG_NAME);
  for (let i = 0; i < 250; i++) {
    console.error('[renderer console]', `page-boom-${i}`, 'app.js', i);
  }
  const errBeforeFlush = fs.readFileSync(errStormFile, 'utf8').trim().split('\n');
  assert.equal(
    errBeforeFlush.length,
    MAIN_LOG_STORM_THRESHOLD,
    `高频 console.error 风暴只应同步落盘 ${MAIN_LOG_STORM_THRESHOLD} 行，其余进异步队列（实际=${errBeforeFlush.length}）`
  );
  // 伪造 [fatal] 的渲染层风暴同样必须受有界队列与丢弃计数保护
  const spoofBurst = MAIN_LOG_QUEUE_MAX_LINES + 300;
  for (let i = 0; i < spoofBurst; i++) {
    console.error('[renderer console]', `[fatal] spoofed-${i}`);
  }
  assert.equal(
    fs.readFileSync(errStormFile, 'utf8').trim().split('\n').length,
    MAIN_LOG_STORM_THRESHOLD,
    '[renderer console] 携带 [fatal] 文本也不得绕过风暴限流'
  );
  // 真正的宿主 [fatal] 在 error 风暴期间仍立即同步落盘
  console.error('[fatal] genuine-main-crash');
  const errWithFatal = fs.readFileSync(errStormFile, 'utf8');
  assert.ok(errWithFatal.includes('[fatal] genuine-main-crash'), '真正的 [fatal] 必须即时同步落盘');
  assert.match(errWithFatal, /\[main-log\] dropped \d+ lines during log storm/, 'error 风暴超限必须有界并记丢弃计数');
  restoreConsole();

  // ── P1-13: 挂起异步写期间追加日志严格保序（不出现 20, 22, 21 乱序），且 flushMainLog() 等待在途批次彻底写完 ──
  const waitWithKeepAlive = async (promise, label, timeoutMs = 3000) => {
    let keepAlive;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          keepAlive = setTimeout(() => reject(new Error(`Timed out waiting for: ${label}`)), timeoutMs);
        })
      ]);
    } finally {
      clearTimeout(keepAlive);
    }
  };
  const udHang = path.join(tmp, 'ud-hang-order');
  const hangLogFile = path.join(udHang, 'logs', MAIN_LOG_NAME);
  const origAppendFile = fs.promises.appendFile;
  let releaseFirstAsyncBatch;
  let firstBatchEntered;
  const firstBatchEnteredPromise = new Promise((resolve) => { firstBatchEntered = resolve; });
  let asyncAppendCalls = 0;
  fs.promises.appendFile = async function patchedAppendFile(target, data, ...rest) {
    if (String(target) === hangLogFile) {
      asyncAppendCalls += 1;
      if (asyncAppendCalls === 1) {
        firstBatchEntered();
        await new Promise((resolve) => { releaseFirstAsyncBatch = resolve; });
      }
    }
    return origAppendFile.call(this, target, data, ...rest);
  };
  try {
    installSilentCapture(udHang, { flushDelayMs: 10 });
    for (let i = 0; i < 26; i++) {
      console.log(`seq-${i}`);
    }
    // 等待第 1 批异步写入（seq-20..seq-25）进入 appendFile 并挂起
    await waitWithKeepAlive(firstBatchEnteredPromise, 'first async batch enters appendFile');
    assert.equal(
      fs.readFileSync(hangLogFile, 'utf8').trim().split('\n').length,
      MAIN_LOG_STORM_THRESHOLD,
      '挂起的第 1 批异步写尚未完成，磁盘应只有前 20 行'
    );

    // 挂起期间继续追加普通 log 与普通 error：绝不插队到未提交异步批前面
    for (let i = 26; i <= 29; i++) {
      console.log(`seq-${i}`);
    }
    console.error('seq-30');
    assert.equal(
      fs.readFileSync(hangLogFile, 'utf8').trim().split('\n').length,
      MAIN_LOG_STORM_THRESHOLD,
      '挂起异步写期间追加的普通日志（含普通 error）不得抢先同步写盘破坏顺序'
    );

    // 调用异步退出屏障 flushMainLog：在途批未释放前不得提前完成
    let flushSettled = false;
    const flushPromise = flushMainLog(udHang).then(() => { flushSettled = true; });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(flushSettled, false, 'flushMainLog 必须等待在途异步批彻底完成');

    // 释放挂起的第 1 批 -> flushMainLog 等待第 1 批与后续排队批全部写完，严格保序 0..30
    releaseFirstAsyncBatch();
    await waitWithKeepAlive(flushPromise, 'flushMainLog completes');
    assert.equal(flushSettled, true);
    const orderedLines = fs.readFileSync(hangLogFile, 'utf8').trim().split('\n');
    assert.equal(orderedLines.length, 31, '0..30 共 31 行必须完整落盘不丢在途批');
    for (let i = 0; i <= 30; i++) {
      assert.match(orderedLines[i], new RegExp(`seq-${i}$`), `第 ${i} 行必须严格保序（实际=${orderedLines[i]}）`);
    }
    restoreConsole();

    // 在途批挂起期间发生真致命 [fatal]：致命条目即时同步旁路落盘，普通排队行仍等待在途批完成后按序落盘
    const udHangFatal = path.join(tmp, 'ud-hang-fatal');
    const hangFatalFile = path.join(udHangFatal, 'logs', MAIN_LOG_NAME);
    let releaseFatalBatch;
    let fatalBatchEntered;
    const fatalBatchEnteredPromise = new Promise((resolve) => { fatalBatchEntered = resolve; });
    let fatalAsyncCalls = 0;
    fs.promises.appendFile = async function patchedFatalAppend(target, data, ...rest) {
      if (String(target) === hangFatalFile) {
        fatalAsyncCalls += 1;
        if (fatalAsyncCalls === 1) {
          fatalBatchEntered();
          await new Promise((resolve) => { releaseFatalBatch = resolve; });
        }
      }
      return origAppendFile.call(this, target, data, ...rest);
    };
    installSilentCapture(udHangFatal, { flushDelayMs: 10 });
    for (let i = 0; i < 22; i++) console.log(`hf-${i}`);
    await waitWithKeepAlive(fatalBatchEnteredPromise, 'fatal test async batch enters appendFile');
    console.log('hf-22');
    console.error('[fatal] emergency-during-inflight');
    const midText = fs.readFileSync(hangFatalFile, 'utf8');
    assert.ok(midText.includes('[fatal] emergency-during-inflight'), '在途写挂起时 [fatal] 仍须即时同步旁路落盘');
    assert.equal(midText.includes('hf-22'), false, '普通排队行 hf-22 不得因 [fatal] 插队到未提交异步批 hf-20/21 前面');
    releaseFatalBatch();
    await waitWithKeepAlive(flushMainLog(udHangFatal), 'flushMainLog after fatal bypass');
    const finalFatalLines = fs.readFileSync(hangFatalFile, 'utf8').trim().split('\n');
    const idx20 = finalFatalLines.findIndex((l) => l.endsWith('hf-20'));
    const idx21 = finalFatalLines.findIndex((l) => l.endsWith('hf-21'));
    const idx22 = finalFatalLines.findIndex((l) => l.endsWith('hf-22'));
    assert.ok(idx20 >= 0 && idx21 > idx20 && idx22 > idx21, '普通日志 hf-20 -> hf-21 -> hf-22 严格保序');
    restoreConsole();
  } finally {
    fs.promises.appendFile = origAppendFile;
    restoreConsole();
  }

  // ── 超限风暴（字节数超 512KB）：同样有界并记录丢弃计数 ──
  const udCapBytes = path.join(tmp, 'ud-cap-bytes');
  installSilentCapture(udCapBytes, { flushDelayMs: 200 });
  const bigPayload = 'x'.repeat(1024);
  for (let i = 0; i < 700; i++) {
    console.log(`big-${i}-${bigPayload}`);
  }
  flushMainLogSync(udCapBytes);
  const capBytesText = fs.readFileSync(path.join(udCapBytes, 'logs', MAIN_LOG_NAME), 'utf8');
  assert.match(capBytesText, /\[main-log\] dropped \d+ lines during log storm/);
  assert.ok(capBytesText.includes('big-699-'), '超字节限后仍应保留最新尾部行');
  restoreConsole();

  // ── 异步合批自动落盘（不调用 flushMainLogSync），并在窗口冷却后恢复同步语义 ──
  const udAsync = path.join(tmp, 'ud-async');
  installSilentCapture(udAsync, { flushDelayMs: 15 });
  for (let i = 0; i < 80; i++) {
    console.log(`async-auto-${i}`);
  }
  const asyncFile = path.join(udAsync, 'logs', MAIN_LOG_NAME);
  assert.equal(fs.readFileSync(asyncFile, 'utf8').trim().split('\n').length, MAIN_LOG_STORM_THRESHOLD);
  await new Promise((resolve) => setTimeout(resolve, MAIN_LOG_STORM_WINDOW_MS + 60));
  const autoLines = fs.readFileSync(asyncFile, 'utf8').trim().split('\n');
  assert.equal(autoLines.length, 80, '异步合批应通过 fs.promises.appendFile 自动写完 80 行');
  assert.match(autoLines[79], /async-auto-79$/);

  // 窗口冷却后单次 console.warn 恢复立刻同步落盘
  console.warn('recovered-sync-warn');
  assert.ok(fs.readFileSync(asyncFile, 'utf8').includes('recovered-sync-warn'));
  restoreConsole();
} finally {
  restoreConsole();
  flushMainLogSync();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

console.log('main-log: ok');
