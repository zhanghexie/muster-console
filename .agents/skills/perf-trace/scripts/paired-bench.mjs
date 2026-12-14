// Isolated workloads only. Each observation gets a fresh process and directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { paired, regressions, validateLimits } from './statistics.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');

export function validate(config) {
  const { kind } = config;
  if (!['scheduler', 'files', 'ipc', 'workers'].includes(kind)) throw new Error('Unknown isolated workload');
  const fields = { pairs: [3, 20] };
  if (kind === 'scheduler' || kind === 'ipc') fields.rows = [120, 100000];
  if (kind !== 'workers') fields.textBytes = [1, 1048576];
  if (kind === 'scheduler' || kind === 'workers') {
    fields.tokens = [1, 10000];
    fields.settleMs = [0, 10000];
  } else fields.iterations = [3, 10000];
  for (const [key, [min, max]] of Object.entries(fields)) {
    if (!Number.isSafeInteger(config[key]) || config[key] < min || config[key] > max) throw new Error('Invalid ' + key);
  }
  if (config.rows * config.textBytes > 128 * 1024 * 1024) throw new Error('Fixture exceeds 128 MiB');
  if (kind === 'workers' && (!Array.isArray(config.workers) || !config.workers.length ||
      config.workers.some(n => ![1, 4, 8].includes(n)) || new Set(config.workers).size !== config.workers.length)) throw new Error('Invalid workers');
  const allowed = new Set(['kind', ...Object.keys(fields), ...(kind === 'workers' ? ['workers'] : [])]);
  if (Object.keys(config).some(key => !allowed.has(key))) throw new Error('Unknown workload option');
}

export function order(i) { return i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']; }

export function aggregate(runs, pairs) {
  if (!runs.length || runs.length !== pairs * 2) throw new Error('Incomplete pairs');
  const keys = Object.keys(runs[0].metrics).sort();
  if (!keys.length || !runs[0].witness) throw new Error('No benchmark evidence');
  for (const [i, run] of runs.entries()) {
    if (run.side !== order(Math.floor(i / 2))[i % 2] || run.pair !== 1 + Math.floor(i / 2)) throw new Error('Pair order changed');
    if (run.witness !== runs[0].witness || JSON.stringify(Object.keys(run.metrics).sort()) !== JSON.stringify(keys)) {
      throw new Error('Output witness or metric set changed. No timing comparison.');
    }
  }
  const values = (side, key) => runs.filter(run => run.side === side).map(run => run.metrics[key]);
  return Object.fromEntries(keys.map(key => [key, paired(values('baseline', key), values('candidate', key))]));
}

function bundle(root, kind, outfile) {
  const modules = { files: ['main/atomicJson'], ipc: ['shared/schedulerForeground'],
    workers: ['main/runtimeKernel/schedulerSession'],
    scheduler: ['main/runtimeKernel/schedulerSession', 'main/runtimeKernel/schedulerSqlite', 'shared/schedulerForeground', 'main/agent/orchestrator/eventBus'] };
  const contents = modules[kind].map(name => "export * from './src/" + name + "';").join('\n');
  buildSync({ stdin: { contents, resolveDir: path.resolve(root) }, bundle: true, platform: 'node', format: 'cjs',
    nodePaths: [path.resolve(here, '../../../../node_modules')], outfile, logLevel: 'silent' });
  return digest(fs.readFileSync(outfile));
}

function execute(configPath, bundlePath, base, label, ipc) {
  const dir = fs.mkdtempSync(path.join(base, label + '-'));
  const executable = ipc ? createRequire(import.meta.url)('electron') : process.execPath;
  const args = ipc ? ['--user-data-dir=' + dir, path.join(here, 'ipc-fixture.cjs')] : [path.join(here, 'isolated-run.mjs')];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const child = spawnSync(executable, [...args, configPath, bundlePath, dir, label], {
    cwd: dir, env, timeout: 120000, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024
  });
  if (child.status !== 0 || child.error) {
    fs.writeFileSync(path.join(dir, 'failure.log'), child.stderr || child.error?.message || 'No child output', { mode: 0o600 });
    throw new Error('Isolated run ' + label + ' failed. Inspect its private failure.log' + (ipc ? ' and verify Electron display access.' : '.'));
  }
  const result = read(path.join(dir, 'result.json'));
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

function main() {
  const [scenario, baseline, candidate, output, limits] = process.argv.slice(2);
  if (!output) throw new Error('Usage: node paired-bench.mjs <scenario.json> <baseline-root> <candidate-root> <new-directory> [limits.json]');
  const config = read(scenario);
  validate(config);
  const base = path.resolve(output);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.mkdirSync(base, { mode: 0o700 });
  const configPath = path.join(base, 'scenario.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  const report = { schema: 1, status: 'incomplete', config, platform: process.platform, arch: process.arch,
    cpu: os.cpus()[0]?.model, node: process.version, startedAt: new Date().toISOString(), builds: {}, runs: [] };
  try {
    report.limits = limits ? read(limits) : null;
    if (limits) validateLimits(report.limits);
    const bundles = {};
    for (const [side, root] of Object.entries({ baseline, candidate })) {
      bundles[side] = path.join(base, side + '.cjs');
      report.builds[side] = bundle(root, config.kind, bundles[side]);
    }
    if (config.kind === 'scheduler') {
      const seed = execute(configPath, bundles.baseline, base, 'seed', false);
      report.seed = seed.witness;
    }
    for (let i = 0; i < config.pairs; i++) {
      for (const side of order(i)) {
        const label = (i + 1) + '-' + side;
        const data = execute(configPath, bundles[side], base, label, config.kind === 'ipc');
        const run = { pair: i + 1, side, ...data };
        report.runs.push(run);
        fs.appendFileSync(path.join(base, 'runs.jsonl'), JSON.stringify(run) + '\n', { mode: 0o600 });
        if (limits && report.runs.length === 1) validateLimits(report.limits, run.metrics);
        if (run.witness !== report.runs[0].witness) throw new Error('Output changed at ' + label + '. Comparison rejected.');
      }
    }
    report.metrics = aggregate(report.runs, config.pairs);
    report.failures = limits ? regressions(report.metrics, report.limits) : [];
    report.status = report.failures.length ? 'regression' : 'complete';
    if (report.failures.length) process.exitCode = 1;
    console.log(JSON.stringify({ status: report.status, identicalBuilds: report.builds.baseline === report.builds.candidate,
      metrics: report.metrics, failures: report.failures }, null, 2));
  } catch (error) { report.error = error.message; throw error; }
  finally {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(base, 'report.json'), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error('[paired-bench] ' + error.message); process.exitCode = 1; }
}
