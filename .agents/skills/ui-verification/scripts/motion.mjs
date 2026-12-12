// UI probes are diagnostic only. Use perf-trace on separate uninstrumented runs for timing claims.
import { summarize, summarizeFrames } from '../../perf-trace/scripts/metrics.mjs';

export async function trackMotion(page, label, selector, action, options = {}) {
  const { tailFrames = 12, continuous, maxJump, intermediate, reduced, maxGapMs } = options;
  if (
    typeof action !== 'function' ||
    !label ||
    !selector ||
    !Number.isInteger(tailFrames) ||
    tailFrames < 2 ||
    tailFrames > 180 ||
    Object.keys(options).some(
      (k) => !['tailFrames', 'continuous', 'maxJump', 'intermediate', 'reduced', 'maxGapMs'].includes(k)
    ) ||
    [maxJump, maxGapMs].some((x) => x !== undefined && (!Number.isFinite(x) || x < 0)) ||
    [continuous, intermediate, reduced].some((x) => x !== undefined && typeof x !== 'boolean')
  )
    throw new Error('Invalid motion options');
  const probe = await page.evaluateHandle(async (selector) => {
    const samples = [],
      times = [],
      inputs = [];
    const frames = (n) =>
      new Promise((resolve) => {
        const tick = (now) => {
          times.push(now);
          if (--n) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
    await frames(13);
    const calibration = times.slice(1).map((t, i) => t - times[i]);
    let raf,
      active = true;
    const input = (event) => {
      const received = performance.now(),
        record = { type: event.type, delay: received - event.timeStamp };
      inputs.push(record);
      requestAnimationFrame(() => {
        if (active) record.nextRaf = performance.now() - received;
      });
    };
    const events = ['pointerdown', 'keydown', 'wheel'];
    const tick = (now) => {
      const nodes = document.querySelectorAll(selector);
      const el = nodes[0],
        rect = el?.getBoundingClientRect(),
        css = el && getComputedStyle(el);
      const visible = !!(rect?.width && rect.height && css.visibility === 'visible' && Number(css.opacity) > 0);
      samples.push({
        now,
        count: nodes.length,
        visible,
        opacity: css ? Number(css.opacity) : null,
        x: rect?.x,
        y: rect?.y,
        width: rect?.width,
        height: rect?.height,
        animating: !!el?.getAnimations().some((a) => a.playState === 'running')
      });
      if (samples.length < 1200) raf = requestAnimationFrame(tick);
    };
    tick(performance.now());
    for (const type of events) addEventListener(type, input, true);
    return {
      async stop(tailFrames) {
        if (tailFrames) await frames(tailFrames);
        active = false;
        cancelAnimationFrame(raf);
        for (const type of events) removeEventListener(type, input, true);
        return { samples, inputs, calibration };
      }
    };
  }, selector);
  let data;
  try {
    await action();
    data = await probe.evaluate((p, n) => p.stop(n), tailFrames);
  } finally {
    if (!data) await probe.evaluate((p) => p.stop(0)).catch(() => {});
    await probe.dispose();
  }
  const { samples, inputs, calibration } = data;
  const budget = summarize(calibration).p50;
  const gaps = samples.slice(2).map((s, i) => s.now - samples[i + 1].now);
  const jumps = samples
    .slice(1)
    .map((s, i) =>
      s.visible && samples[i].visible
        ? Math.max(...['x', 'y', 'width', 'height'].map((k) => Math.abs(s[k] - samples[i][k])))
        : 0
    );
  const jump = Math.max(...jumps);
  const errors = [];
  if (
    samples.length < 3 ||
    samples.length >= 1200 ||
    !samples.some((s) => s.count === 1) ||
    samples.some((s) => s.count > 1)
  )
    errors.push('missing, ambiguous or incomplete motion samples');
  if (continuous && samples.some((s) => !s.visible)) errors.push('unexpected hidden frame');
  if (intermediate && !samples.some((s) => s.opacity > 0 && s.opacity < 1)) errors.push('no intermediate opacity');
  if (reduced && samples.some((s) => s.animating)) errors.push('animation still running');
  if (jump > maxJump) errors.push('geometry jump exceeded budget');
  if (Math.max(...gaps) > maxGapMs) errors.push('frame gap exceeded budget');
  return {
    label,
    selector,
    options,
    samples,
    jump,
    frames: summarizeFrames(gaps, budget),
    inputs,
    inputToRaf: summarize(inputs.map((e) => e.nextRaf)),
    errors
  };
}
