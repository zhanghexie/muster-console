// Exercise the public tool with local TTF assets, no external services or app data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execute } from './helpers/execute.mjs';

const root = path.resolve(import.meta.dirname, '..');
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const dir = fs.mkdtempSync(path.join(root, '.tmp/ui-contract-'));
const fixture = path.join(dir, 'fixture.tsx');
const css = path.join(dir, 'variation.css');
fs.writeFileSync(fixture, "import '../../test/fixtures/ui-verification-ttf.tsx'; import './variation.css';");
fs.writeFileSync(css, ':root { --x: 0px }');
const script = (name) => path.join(root, '.agents/skills/ui-verification/scripts', name + '.mjs');
const read = (file) => JSON.parse(fs.readFileSync(file));
async function run(name, args, code) {
  const result = await execute(process.execPath, [script(name), ...args], { cwd: root, timeoutMs: 30000 });
  assert.equal(result.code, code, result.out);
  assert.ok(!result.timedOut);
}
async function capture(name, body, code, ...options) {
  const scenario = path.join(dir, 'case.mjs');
  fs.writeFileSync(
    scenario,
    'export default async function({page, capture, assert, check, motion}) {\n' + body + '\n}'
  );
  const out = path.join(dir, name);
  await run(
    'capture-component',
    [
      '--fixture',
      fixture,
      '--scenario',
      scenario,
      '--font',
      'Fixture TTF',
      '--target',
      '.ttf-fixture',
      '--styles',
      'base',
      '--out',
      out,
      '--themes',
      'light',
      '--widths',
      '390',
      ...options
    ],
    code
  );
  return read(path.join(out, 'manifest.json'));
}
try {
  const noop = await capture('noop', '', 1);
  assert.match(noop.cases[0].errors.join(' '), /assertion/);
  assert.equal((await capture('only', '', 0, '--capture-only')).behavior, 'not-run');
  const bad = await capture(
    'negative',
    `
    assert.ok(true);
    await capture('visible');
    await page.evaluate(() => {
      window.__uiFixture = {unmocked:['unhandled']};
      document.querySelector('.ttf-fixture').style.fontFamily = 'monospace';
    });
    await capture('wrong-font');
    await page.evaluate(() => document.querySelector('.ttf-fixture').style.display = 'none');
    await capture('hidden');
  `,
    1,
    '--strict'
  );
  const reasons = bad.cases[0].errors.join(' ');
  for (const issue of [/wrong-font.*font/i, /hidden.*visible/i, /unhandled/]) assert.match(reasons, issue);
  assert.equal(bad.cases[0].screenshots.length, 3);
  const scenario = `
    const selector = '.ttf-fixture';
    await page.evaluate(() => {
      const e = document.querySelector('.ttf-fixture');
      e.style.cssText = 'width:120px;height:50px;position:relative;left:var(--x,0px);background:rgb(0,0,255)';
      e.style.setProperty('--blue','rgb(0,0,255)');
      e.tabIndex = 0;
    });
    await page.keyboard.press('Tab');
    await check(selector,{focused:true,clickable:true,styles:{backgroundColor:'var(--blue)'}});
    await motion('steady', selector, async () => { await page.mouse.move(10,10); }, {maxJump:1, continuous:true});
    await capture('visible');
    await page.locator(selector).evaluate(e=>e.style.display='none');
    await capture('closed',{expect:{visible:false}});
  `;
  const ok = await capture('before', scenario, 0);
  assert.equal(ok.behavior, 'passed');
  assert.equal(ok.visualReview, 'pending');
  assert.ok(ok.cases[0].motion[0].samples.length >= 3);
  assert.ok(ok.cases[0].screenshots[0].metrics.platformFonts.some((f) => f.glyphCount > 0));
  await capture('after', scenario, 0);
  const compare = async (name, code, ...options) => {
    await run(
      'compare-ui',
      [path.join(dir, 'before'), path.join(dir, 'after'), path.join(dir, name), ...options],
      code
    );
    return read(path.join(dir, name, 'comparison.json'));
  };
  assert.equal((await compare('same', 0)).status, 'identical');
  const review = path.join(dir, 'after', 'review.json');
  await run('review-ui', [path.dirname(review)], 1);
  const rows = read(review).map((r) => ({ ...r, verdict: 'passed', note: 'synthetic review validator test' }));
  fs.writeFileSync(review, JSON.stringify(rows));
  await run('review-ui', [path.dirname(review)], 0);
  const image = path.join(dir, 'after', ok.cases[0].screenshots[0].file);
  fs.appendFileSync(image, 'changed');
  assert.equal((await compare('tampered', 1)).status, 'incomparable');
  await run('review-ui', [path.dirname(review)], 1);
  fs.writeFileSync(css, ':root { --x: 10px }');
  await capture('shifted', scenario, 0);
  await run('compare-ui', ['before', 'shifted', 'shift-diff'].map((n) => path.join(dir, n)).concat(['0', '0']), 1);
  const shifted = read(path.join(dir, 'shift-diff/comparison.json'));
  assert.equal(shifted.status, 'over-budget');
  assert.ok(shifted.rows[0].changed > 0);
  assert.equal(shifted.rows[0].delta.x, 10);
  assert.equal(shifted.rows[1].changed, 0);
  await capture(
    'zoom',
    `
    await page.evaluate(()=>{
      const host=document.querySelector('#root');
      host.style.cssText='overflow:hidden;width:200px;height:60px';
      host.firstElementChild.style.cssText='width:200px;height:60px';
    });
    await check('.ttf-fixture',{inside:true});
  `,
    0,
    '--zoom',
    '1.1',
    '--strict'
  );
  const cssOrder = await capture('order', 'assert.ok(true)', 0, '--styles', 'chat,dialogs,base,chrome,split');
  assert.deepEqual(cssOrder.styles, ['base', 'chrome', 'dialogs', 'chat', 'split']);
  const animation = await capture(
    'jump',
    `
    assert.ok(true);
    await motion('move','.ttf-fixture',()=>page.locator('.ttf-fixture').evaluate(el=>el.style.transform='translateX(20px)'),{maxJump:1});
  `,
    1
  );
  assert.match(animation.cases[0].errors.join(' '), /geometry jump/);
  const layout = await capture(
    'geometry',
    `
    const selector='.ttf-fixture';
    await page.evaluate(()=>{
      document.querySelector('.ttf-fixture').style.cssText='position:absolute;left:-5px;width:100px;height:32px;top:0';
      const cover=document.createElement('div');
      cover.id='cover';cover.style.cssText='position:absolute;inset:0;background:red';document.body.append(cover);
    });
    await capture('covered',{expect:{clickable:true,inside:true,avoid:'#cover'}});
    await check(selector,{styles:{color:'var(--missing-ui-token)'},gap:{selector:'#cover',side:'left',px:8},
      align:{selector:'#cover',edge:'left'},font:'Nonexistent test family'});
  `,
    1
  );
  const errors = layout.cases[0].errors.join(' ');
  for (const issue of [
    /overlap/i,
    /clipped/i,
    /hit test/i,
    /missing-ui-token/,
    /gap mismatch/,
    /alignment mismatch/,
    /rendered glyphs/
  ])
    assert.match(errors, issue);
  console.log(
    'UI verification: blank scenario, font, visibility, API, geometry, motion and comparison guards passed'
  );
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
