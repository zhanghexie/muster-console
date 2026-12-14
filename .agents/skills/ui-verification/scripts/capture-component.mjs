/** Build and capture a scoped production component fixture. Run from anywhere in this repo. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { viteFixtureAssets } from './vite-fixture-assets.mjs';
import {
  closeFixtureServer,
  launchFixtureChromium,
  listenFixtureServer,
  prepareFixtureFonts
} from './chromium-fixture.mjs';

import { root, checked, contained, hash, newOutput } from './paths.mjs';
import { presets } from './scenarios.mjs';
import { acquireTestLease } from '../../../../test/helpers/lease.mjs';
import { runCase } from './run-case.mjs';
const styleDir = path.join(root, 'src/renderer/src/styles');
const defaultFont = 'OPPO Sans';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const opt = {
  ...presets.composer,
  styles: [],
  out: path.join(root, '.tmp/ui-captures', `verification-${stamp}-${process.pid}`),
  themes: ['light', 'dark'],
  widths: [780, 390],
  height: 900,
  captureOnly: false,
  strict: false,
  locale: 'zh-CN',
  scale: 1,
  zoom: 1,
  container: 0,
  motion: 'no-preference',
  allowedApi: [],
  font: defaultFont,
  chrome: '',
  allowFallback: false,
  showScrollbars: false
};

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
function parse(argv) {
  if (argv.includes('--preset')) {
    const name = argv[argv.indexOf('--preset') + 1];
    if (!Object.hasOwn(presets, name)) throw new Error('Unknown preset: ' + name);
    Object.assign(opt, presets[name]);
  }
  const flags = new Set([
    'preset',
    'fixture',
    'scenario',
    'out',
    'themes',
    'widths',
    'height',
    'styles',
    'target',
    'font',
    'chrome',
    'locale',
    'scale',
    'zoom',
    'container',
    'motion',
    'allow-api'
  ]);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help') {
      console.log(
        'capture-component.mjs [--preset NAME] [--fixture TSX] [--scenario MJS] [--out DIR] [--themes light,dark] [--widths 780,390] [--height 900] [--styles base,float,agent-chat,markdown,chat] [--target CSS] [--font "OPPO Sans"] [--chrome EXE] [--allow-fallback-font] [--show-scrollbars] [--strict] [--capture-only] [--allow-api route,route] [--locale zh-CN|en] [--zoom 1] [--scale 1] [--container 360] [--motion reduce|no-preference]'
      );
      return false;
    }
    if (argv[i] === '--allow-fallback-font') {
      opt.allowFallback = true;
      continue;
    }
    if (argv[i] === '--show-scrollbars') {
      opt.showScrollbars = true;
      continue;
    }
    if (argv[i] === '--capture-only') {
      opt.captureOnly = true;
      continue;
    }
    if (argv[i] === '--strict') {
      opt.strict = true;
      continue;
    }
    const key = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !flags.has(key) || !argv[i + 1] || argv[i + 1].startsWith('--'))
      throw new Error(`Unknown or missing argument: ${argv[i]}`);
    opt[key] = argv[++i];
  }
  for (const key of ['fixture', 'scenario', 'out']) opt[key] = path.resolve(opt[key]);
  if (typeof opt.themes === 'string') opt.themes = opt.themes.split(',');
  if (typeof opt.widths === 'string') opt.widths = opt.widths.split(',').map(Number);
  if (typeof opt.styles === 'string') opt.styles = opt.styles.split(',');
  opt.height = Number(opt.height);
  if (!opt.themes.length || opt.themes.some((t) => !['light', 'dark'].includes(t)))
    throw new Error('Themes must be light/dark');
  if (
    !opt.widths.length ||
    opt.widths.some((w) => !Number.isInteger(w) || w < 200 || w > 4000) ||
    !Number.isInteger(opt.height) ||
    opt.height < 200 ||
    opt.height > 4000
  )
    throw new Error('Viewport sizes must be integers in 200..4000');
  if (opt.styles.some((s) => !/^[a-zA-Z0-9-]+$/.test(s))) throw new Error('Styles must name production CSS files');
  for (const list of [opt.themes, opt.widths, opt.styles])
    if (new Set(list).size !== list.length) throw new Error('Duplicate matrix value');
  for (const key of ['scale', 'zoom', 'container']) opt[key] = Number(opt[key]);
  if (
    ![opt.scale, opt.zoom].every((n) => n >= 0.5 && n <= 3) ||
    !Number.isInteger(opt.container) ||
    (opt.container !== 0 && (opt.container < 100 || opt.container > 4000)) ||
    Math.max(...opt.widths) * opt.height * opt.scale ** 2 > 20000000
  )
    throw new Error('Invalid zoom, scale, container or oversized image');
  if (!['zh-CN', 'en'].includes(opt.locale) || !['reduce', 'no-preference'].includes(opt.motion))
    throw new Error('Invalid locale or motion');
  if (opt['allow-api']) opt.allowedApi = opt['allow-api'].split(',');
  return true;
}

async function fontEvidence(page) {
  return page.evaluate(async (family) => {
    let timer;
    let loadError;
    try {
      await Promise.race([
        Promise.all(
          [400, 500].map((weight) =>
            document.fonts.load(`${weight} 14px "${family.replaceAll('"', '\\"')}"`, '中文测试Abc123')
          )
        ),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Font loading exceeded 8000ms')), 8000);
        })
      ]);
    } catch (error) {
      loadError = String(error);
    } finally {
      clearTimeout(timer);
    }
    const clean = (value) => value.replace(/^["']|["']$/g, '');
    const faces = [...document.fonts]
      .filter((face) => clean(face.family) === family)
      .map((face) => ({ family: face.family, weight: face.weight, status: face.status }));
    const matches = (value, weight) => {
      if (value === 'normal') return weight === 400;
      if (value === 'bold') return weight === 700;
      const range = value.trim().split(/\s+/).map(Number);
      return range.every(Number.isFinite) && weight >= range[0] && weight <= (range[1] ?? range[0]);
    };
    return {
      requested: family,
      faces,
      loadError,
      loaded:
        !loadError &&
        [400, 500].every((weight) =>
          faces.some((face) => matches(face.weight, weight) && face.status === 'loaded')
        )
    };
  }, opt.font);
}

async function main() {
  if (!parse(process.argv.slice(2))) return;
  await fs.access(path.join(root, 'package.json'));
  for (const key of ['fixture', 'scenario']) await checked(opt[key]);
  opt.out = await newOutput(opt.out);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ma-ui-verification-'));
  const report = {
    schema: 2,
    platform: process.platform,
    arch: process.arch,
    settings: Object.fromEntries(
      [
        'themes',
        'widths',
        'height',
        'target',
        'font',
        'strict',
        'allowedApi',
        'showScrollbars',
        'allowFallback',
        'captureOnly',
        'locale',
        'scale',
        'zoom',
        'container',
        'motion'
      ].map((k) => [k, opt[k]])
    ),
    mode: 'production-component-with-mocked-ipc',
    visualReview: 'pending',
    fixture: opt.fixture,
    scenario: opt.scenario,
    startedAt: new Date().toISOString(),
    cases: []
  };
  let browser, server;
  try {
    const scenario = (await import(pathToFileURL(opt.scenario).href)).default;
    if (typeof scenario !== 'function') throw new Error('Scenario must export a default async function');
    const sheet = await fs.readFile(path.join(styleDir, '../styles.css'), 'utf8');
    const order = [...sheet.matchAll(/@import\s+['"]\.\/styles\/([\w-]+)\.css/g)].map((m) => m[1]);
    if (!order.length || order.length !== (sheet.match(/@import\s+/g) ?? []).length)
      throw new Error('Review unsupported styles.css import syntax');
    if (!opt.styles.length) opt.styles = order.slice();
    const rank = (name) => (order.includes(name) ? order.indexOf(name) : Infinity);
    report.styles = opt.styles.sort((a, b) => rank(a) - rank(b));
    report.scenarioHash = hash(await fs.readFile(opt.scenario));
    report.fixtureHash = hash(await fs.readFile(opt.fixture));
    const styles = opt.styles.map((style) => path.join(styleDir, `${style}.css`));
    await Promise.all(styles.map((style) => fs.access(style)));
    await build({
      entryPoints: [opt.fixture],
      outfile: path.join(tmp, 'fixture.js'),
      bundle: true,
      format: 'esm',
      alias: { '@workbench': root },
      define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
      jsx: 'automatic',
      loader: {
        '.woff2': 'file',
        '.woff': 'file',
        '.ttf': 'file',
        '.png': 'file',
        '.svg': 'file',
        '.webp': 'file',
        '.jpg': 'file',
        '.jpeg': 'file',
        '.gif': 'file'
      },
      plugins: [viteFixtureAssets]
    });
    const hasCss = await fs.access(path.join(tmp, 'fixture.css')).then(
      () => true,
      () => false
    );
    const sheets = await Promise.all(styles.map((file) => fs.readFile(file, 'utf8')));
    const css =
      sheets.join('\n') +
      '\nhtml{zoom:' +
      opt.zoom +
      '}' +
      (opt.container ? '#root{width:' + opt.container + 'px}' : '');
    report.bundleHash = hash(
      Buffer.concat([
        await fs.readFile(path.join(tmp, 'fixture.js')),
        Buffer.from(css),
        hasCss ? await fs.readFile(path.join(tmp, 'fixture.css')) : Buffer.alloc(0)
      ])
    );
    server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/favicon.ico') {
        res.statusCode = 204;
        res.end();
        return;
      }
      if (url.pathname === '/production.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end(css);
        return;
      }
      if (url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          `<!doctype html><html lang="${opt.locale}"><head><meta name="viewport" content="width=device-width, initial-scale=1">${hasCss ? '<link rel="stylesheet" href="/fixture.css">' : ''}<link rel="stylesheet" href="/production.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`
        );
        return;
      }
      try {
        const assetPath = decodeURIComponent(url.pathname);
        const base = assetPath.startsWith('/assets/harness-brands/')
          ? path.join(root, 'src', 'renderer', 'src')
          : tmp;
        const requested = path.resolve(base, '.' + assetPath);
        const allowed = base === tmp ? tmp : path.join(base, 'assets', 'harness-brands');
        if (!contained(allowed, requested)) throw new Error('Outside fixture assets');
        const types = {
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.woff2': 'font/woff2',
          '.woff': 'font/woff',
          '.ttf': 'font/ttf',
          '.png': 'image/png',
          '.svg': 'image/svg+xml'
        };
        res.setHeader('Content-Type', types[path.extname(requested)] ?? 'application/octet-stream');
        res.end(await fs.readFile(requested));
      } catch {
        res.statusCode = 404;
        res.end('Not found');
      }
    });
    const installFontRoutes =
      opt.font === defaultFont && opt.styles.includes('base')
        ? await prepareFixtureFonts(path.join(styleDir, 'base.css'), { allowFallback: opt.allowFallback })
        : undefined;
    const origin = await listenFixtureServer(server);
    browser = await launchFixtureChromium({
      executablePath: opt.chrome || undefined,
      showScrollbars: opt.showScrollbars
    });
    report.origin = origin;
    report.browserVersion = browser.version();
    for (const theme of opt.themes)
      for (const width of opt.widths) {
        const page = await browser.newPage({
          viewport: { width, height: opt.height },
          locale: opt.locale,
          deviceScaleFactor: opt.scale,
          colorScheme: theme,
          reducedMotion: opt.motion
        });
        const item = {
          theme,
          width,
          height: opt.height,
          status: 'incomplete',
          assertions: 0,
          checks: [],
          motion: [],
          screenshots: [],
          errors: [],
          warnings: [],
          failedRequests: []
        };
        report.cases.push(item);
        await runCase({ page, item, opt, scenario, origin, installFontRoutes, fontEvidence });
      }
  } catch (error) {
    report.setupError = error.stack ?? String(error);
  } finally {
    const cleanup = await Promise.allSettled([browser?.close(), closeFixtureServer(server)]);
    const names = ['Chromium', 'fixture server'];
    report.cleanupErrors = cleanup.flatMap((result, index) =>
      result.status === 'rejected' ? [`${names[index]} cleanup: ${result.reason.stack ?? result.reason}`] : []
    );
    try {
      assert(contained(path.resolve(os.tmpdir()), tmp) && path.basename(tmp).startsWith('ma-ui-verification-'));
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      report.cleanupErrors.push(`Temporary fixture cleanup: ${error.stack ?? error}`);
    }
  }
  const failed =
    !!report.setupError ||
    report.cleanupErrors.length > 0 ||
    report.cases.some((item) => item.status === 'failed');
  report.status = failed ? 'failed' : 'complete';
  report.behavior = opt.captureOnly ? 'not-run' : failed ? 'failed' : 'passed';
  report.finishedAt = new Date().toISOString();
  const review = report.cases.flatMap((c) =>
    c.screenshots.map(({ file, sha256 }) => ({ file, sha256, verdict: 'pending', note: '' }))
  );
  await fs.writeFile(path.join(opt.out, 'review.json'), JSON.stringify(review, null, 2));
  await fs.writeFile(path.join(opt.out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
  const cards = report.cases
    .flatMap((item) =>
      [
        ...item.screenshots,
        ...(item.failureScreenshot ? [{ label: 'failure', file: item.failureScreenshot }] : [])
      ].map(
        (shot) =>
          `<article><h2>${escapeHtml(`${item.theme} ${item.width}px / ${shot.label}`)}</h2><p>${escapeHtml(item.status)} · assertions: ${item.assertions} · font loaded: ${shot.fonts?.loaded ?? false}</p><pre>${escapeHtml([...item.errors, ...item.warnings].join('\n'))}</pre><a href="${escapeHtml(shot.file)}"><img loading="lazy" src="${escapeHtml(shot.file)}" alt="${escapeHtml(shot.label)}"></a></article>`
      )
    )
    .join('\n');
  await fs.writeFile(
    path.join(opt.out, 'index.html'),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>UI verification</title><style>body{font:14px system-ui;margin:24px}pre{white-space:pre-wrap;overflow-wrap:anywhere}article{display:inline-block;vertical-align:top;width:380px;margin:8px;border:1px solid #ccc;padding:12px}img{width:100%}h2{font-size:16px}</style><h1>截图采集记录</h1><p>Behavior: ${report.behavior}. Mocked IPC. <a href="manifest.json">诊断清单</a> · <a href="review.json">逐图复核记录</a>（使用 review-ui.mjs 核验）</p>${report.setupError ? `<pre>${escapeHtml(report.setupError)}</pre>` : ''}${cards}</html>`
  );
  for (const item of report.cases)
    if (item.warnings.length)
      console.warn(item.theme + '/' + item.width + ' warnings: ' + item.warnings.join(' | '));
  console.log(
    `${failed ? 'FAILED' : opt.captureOnly ? 'Captured only, behavior not tested' : 'Behavior checks passed'}; visual review pending: ${opt.out}`
  );
  if (failed) {
    for (const item of report.cases.filter((item) => item.errors.length))
      console.error(`${item.theme}/${item.width}: ${item.errors.join('\n')}`);
    if (report.setupError) console.error(report.setupError);
    for (const error of report.cleanupErrors) console.error(error);
    process.exitCode = 1;
  }
}
const release = acquireTestLease(root);
try {
  await main();
} catch (error) {
  console.error(error.stack ?? error);
  process.exitCode = 1;
} finally {
  release();
}
