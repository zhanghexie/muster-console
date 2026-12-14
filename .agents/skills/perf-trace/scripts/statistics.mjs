// Per-run summaries are equally weighted. Never pool raw timings across builds.
export function distribution(values) {
  if (!values.length || !values.every(Number.isFinite)) throw new Error('Missing or invalid sample');
  const median = list => {
    const sorted = [...list].sort((a, b) => a - b);
    const i = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
  };
  const mid = median(values);
  return { n: values.length, median: mid, mad: median(values.map(x => Math.abs(x - mid))), min: Math.min(...values), max: Math.max(...values) };
}

export function paired(before, after) {
  if (before.length !== after.length) throw new Error('Unpaired samples');
  const a = distribution(before), b = distribution(after);
  return { before: a, after: b, pairedChange: distribution(after.map((v, i) => v - before[i])),
    percent: a.median > 0 ? (b.median / a.median - 1) * 100 : null };
}

// An explicit, per-metric noise allowance. Do not invent universal thresholds.
export function validateLimits(limits, available) {
  if (!limits || Array.isArray(limits) || typeof limits !== 'object' || !Object.keys(limits).length) throw new Error('Expected nonempty limits');
  for (const [key, rule] of Object.entries(limits)) {
    if (!rule || Object.keys(rule).length !== 2 || ![rule.absolute, rule.percent].every(v => Number.isFinite(v) && v >= 0)) {
      throw new Error('Invalid absolute/percent budget: ' + key);
    }
    if (available && !Object.hasOwn(available, key)) throw new Error('Unmeasured budget metric: ' + key);
  }
}

export function regressions(metrics, limits) {
  validateLimits(limits, metrics);
  const failures = [];
  for (const [key, rule] of Object.entries(limits)) {
    const metric = metrics[key];
    if (!metric?.before || metric.before.n < 3) throw new Error('Budget requires a measured metric with at least 3 pairs: ' + key);
    const increase = metric.after.median - metric.before.median;
    const allowance = Math.max(rule.absolute, Math.abs(metric.before.median) * rule.percent / 100);
    if (increase > allowance) failures.push({ key, increase, allowance });
  }
  return failures;
}
