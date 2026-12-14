// node compare.mjs baseline.json candidate.json [limits.json]
import fs from 'node:fs';
import { compareCompatibility, compareStepResults } from './metrics.mjs';
import { paired, regressions } from './statistics.mjs';

try {
  const [baselinePath, afterPath, limitsPath] = process.argv.slice(2);
  if (!baselinePath || !afterPath) throw new Error('Usage: node compare.mjs <baseline.json> <after.json> [limits.json]');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const baseline = read(baselinePath), after = read(afterPath);
  const reasons = compareCompatibility(baseline, after);
  if (reasons.length) throw new Error('Incomparable captures: ' + [...new Set(reasons)].join(', '));
  const readinessChanged = baseline.readinessPolicy !== after.readinessPolicy;
  const longTasksAvailable = [baseline, after].every(r => r.probe?.supported?.includes('longtask'));
  const rows = baseline.results.map((before, i) =>
    compareStepResults(before, after.results[i], { readinessChanged, longTasksAvailable }));
  const incomparable = rows.filter(row => !row.comparable).length;
  const metrics = Object.create(null);
  if (!incomparable) {
    for (const name of new Set(rows.map(r => r.name))) {
      const group = rows.filter(row => row.name === name);
      for (const key of Object.keys(group[0])) {
        if (group.every(row => Number.isFinite(row[key]?.delta))) {
          metrics[name + '.' + key] = paired(group.map(r => r[key].before), group.map(r => r[key].after));
        }
      }
    }
  }
  const failures = !incomparable && limitsPath ? regressions(metrics, read(limitsPath)) : [];
  const status = incomparable ? 'partially-incomparable' : failures.length ? 'regression' : 'comparable';
  console.log(JSON.stringify({ baseline: baseline.build, after: after.build, status, incomparableSteps: incomparable,
    warnings: [...new Set([...(baseline.warnings ?? []), ...(after.warnings ?? [])])],
    readinessChanged, longTasksAvailable, metrics, failures, rows }, null, 2));
  if (incomparable || failures.length) process.exitCode = 1;
} catch (error) { console.error('[compare] FAILED: ' + error.message); process.exitCode = 1; }
