import assert from 'node:assert/strict';
import fs from 'node:fs';
import { aggregate, order, validate } from '../.agents/skills/perf-trace/scripts/paired-bench.mjs';
import { distribution, regressions, validateLimits } from '../.agents/skills/perf-trace/scripts/statistics.mjs';
import { validateScenario } from '../.agents/skills/perf-trace/scripts/real-bench.mjs';

for (const name of ['scheduler', 'workers', 'ipc', 'files', 'idle', 'scroll']) {
  const url = new URL('../.agents/skills/perf-trace/scenarios/' + name + '.json', import.meta.url);
  const config = JSON.parse(fs.readFileSync(url, 'utf8'));
  if (config.steps) validateScenario(config);
  else {
    validate(config);
    assert.throws(() => validate({ ...config, pairs: 2 }));
    assert.throws(() => validate({ ...config, arbitrary: true }));
    if (config.workers) assert.throws(() => validate({ ...config, workers: [1, 128] }));
  }
}
assert.deepEqual(distribution([10, 11, 12, 200]), { n: 4, median: 11.5, mad: 1, min: 10, max: 200 });
assert.throws(() => distribution([]));
const runs = [0, 1, 2].flatMap(i => order(i).map(side =>
  ({ pair: i + 1, side, metrics: { task: (side === 'baseline' ? 10 : 15) + i }, witness: 'same' })));
assert.deepEqual(runs.map(r => r.side[0]).join(''), 'bccbbc');
const metrics = aggregate(runs, 3);
assert.equal(metrics.task.pairedChange.median, 5);
assert.equal(regressions(metrics, { task: { absolute: 1, percent: 15 } }).length, 1);
assert.equal(regressions(metrics, { task: { absolute: 6, percent: 15 } }).length, 0);
assert.throws(() => validateLimits({ task: { absolute: 1 } }), /Invalid/);
assert.throws(() => validateLimits({ typo: { absolute: 1, percent: 1 } }, runs[0].metrics), /Unmeasured/);
assert.throws(() => regressions(metrics, { typo: {} }));
assert.throws(() => regressions(metrics, { task: { absolute: -1, percent: 1 } }));
assert.throws(() => aggregate(runs.slice(1), 3));
for (const change of [{ witness: 'changed' }, { metrics: { task: null } }, { side: 'candidate' }, { metrics: {} }]) {
  assert.throws(() => aggregate([{ ...runs[0], ...change }, ...runs.slice(1)], 3));
}
console.log('Paired evidence, dispersion, budgets, workload validation and ordering passed');
