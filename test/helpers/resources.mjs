/** Shared resource ceiling for offline tests, Vitest and type checking. */
export const FULL_SUITE_BUDGET_MS = 60 * 60_000;
export const FULL_TEST_CASE_BUDGET_MS = 5 * 60_000;

/** Full coverage includes real Git and browser tests; other suites stay bounded. */
export function suiteBudgetMs(scope) {
  return scope === 'full' ? FULL_SUITE_BUDGET_MS : 175_000;
}

/** One wedged offline process must not consume the whole full-suite deadline. */
export function testCaseBudgetMs(scope, remainingMs) {
  return scope === 'full' ? Math.min(remainingMs, FULL_TEST_CASE_BUDGET_MS) : remainingMs;
}

export function testJobs(env = process.env) {
  const requested = Number(env.TEST_JOBS);
  return Number.isInteger(requested) && requested > 0 ? Math.min(requested, 4) : 2;
}

/** Give the largest daily file an early start if its duration is still unknown.
 * Otherwise use measured durations, breaking ties with per-shard source length. */
export function orderOfflineTests(items, timings) {
  const largest = Math.max(0, ...items.map(item => item.size));
  const estimate = item => timings[item.key] ?? (largest && item.size === largest ? Infinity : 1000);
  return [...items].sort((a, b) => estimate(b) - estimate(a) || b.size - a.size);
}

export function testDeadline(capMs, env = process.env, started = Date.now()) {
  const requested = Number(env.TEST_BUDGET_MS);
  const budget = requested > 0 ? Math.min(requested, capMs) : capMs;
  const parent = Number(env.TEST_DEADLINE);
  return Math.min(started + budget, parent > 0 ? parent : Infinity);
}
