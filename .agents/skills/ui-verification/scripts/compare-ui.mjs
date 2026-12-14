// Compare two local runs, preserving both originals. Pixel changes require visual review.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { checked, newOutput, hash } from './paths.mjs';

async function load(dir) {
  await checked(dir, true);
  const report = JSON.parse(await fs.readFile(await checked(path.join(dir, 'manifest.json'), true), 'utf8'));
  const {
    schema,
    status,
    platform,
    arch,
    browserVersion,
    settings,
    styles,
    fixtureHash,
    scenarioHash,
    cases,
    bundleHash
  } = report;
  if (
    schema !== 2 ||
    status !== 'complete' ||
    !browserVersion ||
    !fixtureHash ||
    !scenarioHash ||
    !bundleHash ||
    !cases?.length ||
    cases.length !== settings.themes.length * settings.widths.length
  )
    throw new Error('Incomplete UI report');
  if (settings.allowFallback) throw new Error('Font fallback allowed. Recapture with verified fonts.');
  const shots = new Map(),
    seen = new Set();
  for (const c of cases) {
    const id = c.theme + '-' + c.width;
    if (
      seen.has(id) ||
      !settings.themes.includes(c.theme) ||
      !settings.widths.includes(c.width) ||
      c.height !== settings.height ||
      c.status !== (settings.captureOnly ? 'captured' : 'passed') ||
      c.errors.length ||
      !c.screenshots.length ||
      (!settings.captureOnly && !c.assertions && !c.checks.length)
    )
      throw new Error('Invalid case: ' + id);
    seen.add(id);
    for (const shot of c.screenshots) {
      const key = id + '-' + shot.label;
      if (
        shots.has(key) ||
        !/^[a-z0-9-]+$/.test(key) ||
        !/^[a-z0-9-]+\.png$/.test(shot.file) ||
        (shot.metrics.visible && !shot.fonts?.loaded)
      )
        throw new Error('Invalid screenshot ' + key);
      const { target, viewport, reducedMotion, forcedColors, theme } = shot.metrics;
      const identity = {
        target,
        viewport,
        reducedMotion,
        forcedColors,
        theme,
        expect: shot.expect,
        index: shot.index,
        animations: shot.animations,
        caret: shot.caret
      };
      shots.set(key, { ...shot, identity, path: await checked(path.join(dir, shot.file), true) });
    }
  }
  return {
    settings,
    shots,
    bundleHash,
    warnings: cases.flatMap((c) => c.warnings),
    identity: { platform, arch, browserVersion, settings, styles, fixtureHash, scenarioHash }
  };
}
async function pixels(shot) {
  const png = await fs.readFile(shot.path);
  if (hash(png) !== shot.sha256) throw new Error('Screenshot digest mismatch: ' + shot.file);
  return sharp(png, { limitInputPixels: 21000000 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
async function diff(a, b, dir, key, tolerance) {
  const left = await pixels(a),
    right = await pixels(b);
  const { width, height, channels } = left.info;
  if (width !== right.info.width || height !== right.info.height || channels !== 4 || right.info.channels !== 4)
    throw new Error('Inconsistent PNG dimensions');
  const mask = Buffer.alloc(width * height * 3);
  let changed = 0,
    x1 = width,
    x2 = 0,
    y1 = height,
    y2 = 0;
  for (let p = 0; p < width * height; p++) {
    const i = p * 4,
      j = p * 3;
    let distance = 0;
    for (let k = 0; k < 4; k++) distance = Math.max(distance, Math.abs(left.data[i + k] - right.data[i + k]));
    if (distance > tolerance) {
      changed++;
      const x = p % width,
        y = Math.floor(p / width);
      x1 = Math.min(x, x1);
      y1 = Math.min(y, y1);
      x2 = Math.max(x, x2);
      y2 = Math.max(y, y2);
      mask[j] = 237;
      mask[j + 1] = 35;
      mask[j + 2] = 80;
    } else mask.fill(190 + Math.floor(left.data[i + 1] / 4), j, j + 3);
  }
  const file = key + '-diff.png';
  await sharp(mask, { raw: { width, height, channels: 3 } })
    .png()
    .toFile(path.join(dir, file));
  const delta = {};
  for (const field of ['x', 'y', 'width', 'height']) {
    if (a.metrics.bounds && b.metrics.bounds) delta[field] = b.metrics.bounds[field] - a.metrics.bounds[field];
  }
  const styleChanges = {};
  for (const k of [
    'fontFamily',
    'fontSize',
    'fontWeight',
    'lineHeight',
    'color',
    'background',
    'border',
    'radius',
    'padding',
    'gap',
    'platformFonts',
    'focusWithin',
    'scrollWidth',
    'scrollHeight'
  ]) {
    if (JSON.stringify(a.metrics[k]) !== JSON.stringify(b.metrics[k]))
      styleChanges[k] = [a.metrics[k], b.metrics[k]];
  }
  return {
    key,
    changed,
    percent: (100 * changed) / (width * height),
    region: changed ? { x1, y1, x2, y2 } : null,
    delta,
    styleChanges,
    file
  };
}

async function main() {
  const [baseline, candidate, dest, t = '0', budget, ...rest] = process.argv.slice(2);
  const tolerance = Number(t),
    maxPercent = budget === undefined ? null : Number(budget);
  if (
    !dest ||
    rest.length ||
    !Number.isInteger(tolerance) ||
    tolerance < 0 ||
    tolerance > 254 ||
    (maxPercent !== null && (!Number.isFinite(maxPercent) || maxPercent < 0 || maxPercent > 100))
  )
    throw new Error(
      'compare-ui.mjs <before-dir> <after-dir> <new-dir> [channel-tolerance 0..254] [max-changed-percent 0..100]'
    );
  const dir = await newOutput(dest);
  const result = {
    schema: 1,
    status: 'incomparable',
    visualReview: 'pending',
    baseline,
    candidate,
    tolerance,
    maxPercent
  };
  try {
    const a = await load(baseline),
      b = await load(candidate);
    if (JSON.stringify(a.identity) !== JSON.stringify(b.identity) || a.shots.size !== b.shots.size)
      throw new Error('Environment, scenario, fixture or matrix changed');
    const rows = [],
      cards = [];
    for (const [key, shot] of a.shots) {
      const other = b.shots.get(key);
      if (JSON.stringify(shot.identity) !== JSON.stringify(other?.identity))
        throw new Error('Different or missing state: ' + key);
      const row = await diff(shot, other, dir, key, tolerance);
      rows.push(row);
      const url = (file) => path.relative(dir, file).split(path.sep).map(encodeURIComponent).join('/');
      const images = [url(shot.path), url(other.path), row.file]
        .map((src) => '<a href="' + src + '"><img src="' + src + '"></a>')
        .join('');
      cards.push(
        '<h2>' +
          key +
          ' · ' +
          row.percent.toFixed(3) +
          '% · Δ CSS px ' +
          JSON.stringify(row.delta) +
          '</h2>' +
          images
      );
    }
    const status = rows.some((r) => maxPercent !== null && r.percent > maxPercent)
      ? 'over-budget'
      : rows.some((r) => r.changed || Object.values(r.delta).some(Boolean) || Object.keys(r.styleChanges).length)
        ? 'changed'
        : tolerance
          ? 'within-tolerance'
          : 'identical';
    await fs.writeFile(
      path.join(dir, 'index.html'),
      '<!doctype html><meta charset="utf-8"><style>body{font:14px system-ui}img{width:32%;vertical-align:top}</style><h1>基线 / 当前 / 差异 · 待复核</h1>' +
        cards.join('')
    );
    Object.assign(result, {
      status,
      rows,
      builds: [a.bundleHash, b.bundleHash],
      warnings: [...a.warnings, ...b.warnings]
    });
    if (status === 'over-budget') process.exitCode = 1;
  } catch (error) {
    result.error = error.message;
    console.error(error.message);
    process.exitCode = 1;
  }
  await fs.writeFile(path.join(dir, 'comparison.json'), JSON.stringify(result, null, 2));
  console.log(result.status, dir);
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
