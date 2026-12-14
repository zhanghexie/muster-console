// node process-sample.mjs <verified-main-pid> <new-report.jsonl> [seconds] [interval-ms]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { processTree, sample } from './process-tree.mjs';

let fd;
function write(record) { fs.writeSync(fd, JSON.stringify(record) + '\n'); }
try {
  const [pid, output, duration = '30', interval = '1000'] = process.argv.slice(2);
  const rootPid = Number(pid), seconds = Number(duration), intervalMs = Number(interval);
  if (!output || !Number.isSafeInteger(rootPid) || rootPid < 1 || !Number.isInteger(seconds) || seconds < 2 || seconds > 1800 ||
      !Number.isInteger(intervalMs) || intervalMs < 1000 || intervalMs > Math.min(5000, seconds * 500)) {
    throw new Error('Usage: node process-sample.mjs <pid> <new-report.jsonl> [2..1800 seconds] [1000..5000 ms, at least two intervals]');
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fd = fs.openSync(output, 'wx', 0o600);
  const cores = os.cpus().length;
  write({ type: 'start', schema: 1, rootPid, platform: process.platform, cores, seconds, intervalMs, wall: new Date().toISOString() });
  let last, first, peak = 0, count = 0;
  const start = performance.now();
  do {
    const rows = processTree(rootPid);
    last = sample(rows, performance.now() - start, last, cores);
    first ??= last;
    peak = Math.max(peak, last.summedRssBytes);
    write({ type: 'sample', ...last });
    count++;
    if (last.elapsedMs >= seconds * 1000) break;
    await wait(Math.max(0, Math.min(seconds * 1000, count * intervalMs) - last.elapsedMs));
  } while (true);
  if (count < 3) throw new Error('Insufficient samples. Increase duration or check OS query latency.');
  const result = { type: 'complete', count, peakSummedRssBytes: peak, firstProcesses: first.processes.length,
    lastProcesses: last.processes.length, summedRssChangeBytes: last.summedRssBytes - first.summedRssBytes };
  write(result);
  console.log(JSON.stringify(result));
} catch (error) {
  if (fd !== undefined) write({ type: 'incomplete', error: error.message });
  console.error('[process-sample] ' + error.message);
  process.exitCode = 1;
} finally { if (fd !== undefined) fs.closeSync(fd); }
