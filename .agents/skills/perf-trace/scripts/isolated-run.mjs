// Internal child for paired-bench. The only writes are inside the fresh fixture directory.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { summarize } from './metrics.mjs';

const [configPath, bundlePath, dir, label] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const api = createRequire(import.meta.url)(bundlePath);
const empty = { display: [], api: [] };
const seedPath = path.join(dir, '..', 'seed.sqlite');
const metrics = {};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const open = (id, data = empty) => new api.SchedulerSessionAdapter(dir, id, data);
const token = { messageId: 'live', token: '文字', partIndex: 0 };
const live = { id: 'live', role: 'assistant', content: '', createdAt: 4 };

function time(name, fn) {
  const start = performance.now(), cpu = process.cpuUsage();
  const result = fn();
  const used = process.cpuUsage(cpu);
  metrics[name + 'Ms'] = performance.now() - start;
  metrics[name + 'CpuMs'] = (used.system + used.user) / 1000;
  return result;
}

function tail(name, samples) {
  const { p50, p95, p99, max } = summarize(samples);
  Object.assign(metrics, { [name + 'P50Ms']: p50, [name + 'P95Ms']: p95, [name + 'P99Ms']: p99, [name + 'MaxMs']: max });
}

function stream(adapter) {
  const costs = [];
  for (let i = 0; i < config.tokens; i++) {
    const start = performance.now();
    adapter.recordDisplayEvent('agent:token', token);
    costs.push(performance.now() - start);
  }
  return costs;
}

function seed() {
  const display = Array.from({ length: config.rows }, (_, i) => ({
    id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'message ' + i + ' ' + 'a'.repeat(config.textBytes),
    createdAt: 1, finishedAt: 2, ...(i % 10 === 0 ? { host: true } : {})
  }));
  for (const id of ['q1', 'q2']) display.push({ id, role: 'user', queued: true, createdAt: 3, content: id });
  const adapter = open('w', { display, api: [] });
  adapter.close();
  fs.copyFileSync(api.schedulerSqlitePath(dir, adapter.sessionId), seedPath, fs.constants.COPYFILE_EXCL);
  return hash(display);
}

async function scheduler() {
  const db = api.schedulerSqlitePath(dir, api.schedulerSessionId('w'));
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.copyFileSync(seedPath, db, fs.constants.COPYFILE_EXCL);
  await sleep(300);
  const initial = process.memoryUsage();
  let adapter;
  try {
    const saved = time('restore', () => {
      adapter = open('w');
      return adapter.snapshot();
    });
    assert.equal(saved.display.length, config.rows + 2);
    const bucket = { display: saved.display, schedulerSession: adapter };
    const pages = [];
    const host = { ensureBucket: () => bucket, emit: (_, page) => { pages.push(page); } };
    await sleep(config.settleMs);
    const restored = process.memoryUsage();
    metrics.rssBytes = restored.rss;
    metrics.heapBytes = restored.heapUsed;
    metrics.rssChangeBytes = restored.rss - initial.rss;
    metrics.heapChangeBytes = restored.heapUsed - initial.heapUsed;
    bucket.display.push(live);
    time('append', () => adapter.recordMessage(live));
    tail('token', time('stream', () => stream(adapter)));
    live.content = token.token.repeat(config.tokens);
    live.parts = [{ kind: 'text', text: live.content }];
    const edit = command => api.commitDisplayEdit(host, 'w', command);
    time('reorder', () => edit({ moveToTail: ['q2', 'q1'] }));
    time('cancel', () => edit({ removeIds: ['q2'] }));
    time('insert', () => edit({ upsert: [{ message: { id: 'notice', role: 'user', content: 'notice', createdAt: 3, host: true }, index: config.rows }] }));
    assert.equal(pages.length, 2);
    assert.ok(pages.every(page => page.messages.length === 120));
    adapter.close();
    adapter = open('w');
    const disk = adapter.snapshot();
    assert.deepEqual(disk.display.map(m => m.id), bucket.display.map(m => m.id));
    assert.deepEqual(disk.display.slice(-3).map(m => m.id), ['notice', 'live', 'q1']);
    assert.equal(disk.display.at(-2).content, live.content);
    const long = bucket.display.map((m, i) => i % 2 ? { ...m, parts: [{ kind: 'thinking', text: 'hi' }, { kind: 'text', text: m.content }] } : m);
    for (let i = 0; i < 5; i++) api.schedulerForegroundHistoryPage(long);
    time('page30', () => { for (let i = 0; i < 30; i++) api.schedulerForegroundHistoryPage(long); });
    return hash({ disk, revision: adapter.revision, pages, tail: api.schedulerForegroundHistoryPage(long) });
  } finally { adapter?.close(); }
}

function files() {
  const file = path.join(dir, 'fixture.txt');
  const writes = [], reads = [];
  const payload = 'a'.repeat(config.textBytes);
  for (let i = 0; i < config.iterations; i++) {
    const text = i + payload;
    const start = performance.now();
    api.writeTextAtomicSync(file, text);
    const written = performance.now();
    const read = fs.readFileSync(file, 'utf8');
    reads.push(performance.now() - written);
    writes.push(written - start);
    assert.equal(read, text);
  }
  tail('write', writes);
  tail('read', reads);
  return hash(fs.readFileSync(file, 'utf8'));
}

async function runWorker() {
  const adapter = open(workerData);
  try {
    adapter.recordMessage(live);
    parentPort.postMessage('ready');
    await once(parentPort, 'message');
    const costs = stream(adapter);
    const saved = adapter.snapshot();
    assert.equal(saved.display[0].content, token.token.repeat(config.tokens));
    parentPort.postMessage({ costs, witness: hash(saved) });
    await once(parentPort, 'message');
  } finally { adapter.close(); }
}

async function workers() {
  const witnesses = [];
  for (const count of config.workers) {
    const key = 'workers' + count;
    const initial = process.memoryUsage.rss();
    const group = [];
    try {
      for (let i = 0; i < count; i++) {
        group.push(new Worker(new URL(import.meta.url), { workerData: key + '-' + i, argv: process.argv.slice(2) }));
      }
      const ready = await Promise.all(group.map(w => once(w, 'message')));
      assert.ok(ready.every(([value]) => value === 'ready'));
      await sleep(config.settleMs);
      metrics[key + 'ReadyRssChangeBytes'] = process.memoryUsage.rss() - initial;
      const completed = Promise.all(group.map(w => once(w, 'message')));
      const start = performance.now();
      group.forEach(w => w.postMessage('start'));
      const results = await completed;
      metrics[key + 'BatchMs'] = performance.now() - start;
      tail(key + 'Token', results.flatMap(([r]) => r.costs));
      witnesses.push(results.map(([r]) => r.witness));
      metrics[key + 'LiveRssBytes'] = process.memoryUsage.rss();
      const exits = Promise.all(group.map(w => once(w, 'exit')));
      group.forEach(w => w.postMessage('close'));
      assert.ok((await exits).every(([code]) => code === 0));
      await sleep(config.settleMs);
      metrics[key + 'AfterExitRssChangeBytes'] = process.memoryUsage.rss() - initial;
    } finally {
      await Promise.all(group.filter(w => w.threadId !== -1).map(w => w.terminate()));
    }
  }
  return hash(witnesses);
}

if (!isMainThread) await runWorker();
else {
  const run = label === 'seed' ? seed : { scheduler, files, workers }[config.kind];
  const witness = await run();
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ metrics, witness }), { flag: 'wx' });
}
