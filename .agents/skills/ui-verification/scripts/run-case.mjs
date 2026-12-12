import assert from 'node:assert/strict';
import path from 'node:path';
import { hash } from './paths.mjs';
import { inspector } from './inspect-ui.mjs';
import { trackMotion } from './motion.mjs';

function countedAssert(item) {
  const wrap =
    (fn) =>
    (...args) => {
      item.assertions++;
      try {
        return fn(...args);
      } catch (error) {
        item.errors.push(error.message);
        throw error;
      }
    };
  return new Proxy(wrap(assert), {
    get(_, key) {
      const value = assert[key];
      return typeof value === 'function' && key !== 'AssertionError' ? wrap(value) : value;
    }
  });
}

export async function runCase({ page, item, opt, scenario, origin, installFontRoutes, fontEvidence }) {
  const { theme, width } = item;
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(15000);
  page.on('pageerror', (error) => item.errors.push(error.stack ?? error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const loc = message.location();
      const isFont = /\.(?:woff2?|ttf|otf)(?:\?|$)/i.test(loc.url);
      (opt.allowFallback && isFont ? item.warnings : item.errors).push(
        message.text() + ' [' + loc.url + ':' + loc.lineNumber + ']'
      );
    } else if (message.type() === 'warning') item.warnings.push(message.text());
  });
  page.on('requestfailed', (req) =>
    item.failedRequests.push({ url: req.url(), failure: req.failure()?.errorText })
  );
  page.on('response', (r) => {
    if (r.status() >= 400) item.failedRequests.push({ url: r.url(), status: r.status() });
  });
  const issue = (message) => (opt.strict ? item.errors : item.warnings).push(message);
  try {
    await installFontRoutes?.(page.context());
    await page.addInitScript((locale) => localStorage.setItem('muster.locale.cache.v1', locale), opt.locale);
    await page.goto(origin + '/?theme=' + theme + '&locale=' + opt.locale);
    await page.locator(opt.target).first().waitFor({ state: 'attached' });
    item.fonts = await fontEvidence(page);
    if (!item.fonts.loaded && !opt.allowFallback)
      item.errors.push(
        'Missing font faces: ' + opt.font + (item.fonts.loadError ? ' ' + item.fonts.loadError : '')
      );
    const inspect = await inspector(page);
    const evaluate = async (label, target, rules, index) => {
      const { metrics, errors, warnings } = await inspect(target, rules, index);
      for (const error of errors) item.errors.push(label + ': ' + error);
      for (const warning of warnings) issue(label + ': ' + warning);
      if (metrics.theme && metrics.theme !== theme) item.errors.push(label + ': wrong theme ' + metrics.theme);
      return metrics;
    };
    const capture = async (label, options = {}) => {
      const { animations = 'disabled', caret = 'hide', target = opt.target, expect = {}, index } = options;
      if (Object.keys(options).some((k) => !['animations', 'caret', 'target', 'expect', 'index'].includes(k)))
        throw new Error('Unknown capture option');
      if (!/^[a-z0-9][a-z0-9-]*$/.test(label) || item.screenshots.some((s) => s.label === label))
        throw new Error('Use unique lowercase capture labels');
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      const metrics = await evaluate(label, target, expect, index);
      const file = [theme, width, item.screenshots.length + 1, label].join('-') + '.png';
      const bytes = await page.screenshot({ path: path.join(opt.out, file), animations, caret });
      const shot = { label, file, sha256: hash(bytes), animations, caret, expect, index, metrics };
      item.screenshots.push(shot);
      if (metrics.visible) {
        const family = metrics.fontFamily
          .split(',')[0]
          .trim()
          .replace(/^["']|["']$/g, '');
        const fonts = await fontEvidence(page);
        shot.fonts = fonts;
        if (!fonts.loaded || family !== opt.font) {
          const message = label + ': expected loaded font ' + opt.font + ', computed ' + family;
          (opt.allowFallback ? item.warnings : item.errors).push(message);
        }
      }
      return metrics;
    };
    const check = async (target, expect, index) => {
      if (!expect || !Object.entries(expect).some(([k, v]) => v !== false || k === 'visible' || k === 'focused'))
        throw new Error('check needs explicit expectations');
      const metrics = await evaluate(target, target, expect, index);
      item.checks.push({ target, expect, index, metrics });
      return metrics;
    };
    const motion = async (...args) => {
      const trace = await trackMotion(page, ...args);
      item.motion.push(trace);
      item.errors.push(...trace.errors.map((msg) => trace.label + ': ' + msg));
      return trace;
    };
    let timer;
    try {
      await Promise.race([
        scenario({ page, theme, width, locale: opt.locale, capture, assert: countedAssert(item), check, motion }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Scenario exceeded 60 seconds')), 60000);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (!item.screenshots.length) await capture('current');
    if (!opt.captureOnly && !item.assertions && !item.checks.length)
      item.errors.push('No behavior assertion. Use assert/check or explicitly request --capture-only.');
  } catch (error) {
    item.errors.push(error.stack ?? String(error));
    const file = theme + '-' + width + '-failure.png';
    try {
      await page.screenshot({ path: path.join(opt.out, file), timeout: 2500 });
      item.failureScreenshot = file;
    } catch (e) {
      item.errors.push('Failure screenshot: ' + e.message);
    }
  } finally {
    try {
      item.unmocked = await page.evaluate(() => window.__uiFixture?.unmocked ?? []);
      for (const route of item.unmocked)
        if (!opt.allowedApi.includes(route)) item.errors.push('Unknown mock: ' + route);
    } catch (error) {
      item.errors.push('Mock inspection: ' + error.message);
    }
    try {
      await page.close();
    } catch (error) {
      item.errors.push('Closing page: ' + error.message);
    }
    for (const req of item.failedRequests) {
      if (opt.allowFallback && /\.(woff2?|ttf|otf)(?:\?|$)/i.test(req.url))
        item.warnings.push('Font request failed: ' + req.url);
      else issue('Request failed: ' + req.url);
    }
    item.status = item.errors.length ? 'failed' : opt.captureOnly ? 'captured' : 'passed';
  }
}
