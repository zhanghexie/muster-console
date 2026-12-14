import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeSearchIndex } from '../apps/website/search-index.mjs';
import {
  copyInputs,
  jobPath,
  outputs,
  receipt,
  repo,
  sync,
  validateCatalog,
} from '../.agents/skills/muster-promo/scripts/media.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-promo-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { src: path.join(dir, 'source'), root: path.join(dir, 'repo') };
}
function write(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

test('all named exports resolve to bilingual website and README files', () => {
  validateCatalog();
  const files = outputs(['all']);
  assert.equal(new Set(files.map((item) => item.dst)).size, files.length);
  for (const { dst } of files) assert.ok(fs.statSync(path.join(repo, dst)).size > 0, dst);
  assert.throws(() => outputs(['web']), /Unknown export/);
  assert.throws(() => jobPath('../muster-promo'));
  assert.throws(() => jobPath('..'));
});

test('source import only promotes declared frame directories and stills', (t) => {
  const { src, root } = fixture(t);
  write(path.join(src, 'zh-browser/00000.png'), 'frame');
  write(path.join(src, 'zh-browser/debug.log'), 'invalid');
  write(path.join(src, 'zh-browser-home.png'), 'still');
  write(path.join(src, 'output/zh/demo.mp4'), 'old export');
  write(path.join(src, 'profile/notes.txt'), 'ignored');
  copyInputs(src, root, 'zh', undefined, true);
  assert.deepEqual(fs.readdirSync(root).sort(), ['zh-browser', 'zh-browser-home.png']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'zh-browser')), ['00000.png']);
  assert.throws(() => copyInputs(src, root, 'en', { takes: ['browser'], stills: [] }), /Missing take/);
});

test('preview and apply both reject partial builds and concurrent edits before any write', (t) => {
  const { src, root } = fixture(t);
  const targets = ['agent-browser'];
  const files = outputs(targets);
  assert.equal(files.length, 6);
  const original = path.join(root, files[0].dst);
  write(original, 'original');
  for (const { src: key } of files.slice(0, -1)) write(path.join(src, key), 'new');
  assert.throws(() => receipt(src, root, targets), /Missing output/);
  const final = path.join(src, files.at(-1).src);
  write(final, 'new');
  const plan = receipt(src, root, targets);
  assert.equal(sync(src, root, plan).length, 6);
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  write(final, 'corrupted');
  assert.throws(() => sync(src, root, plan, true), /Rebuild modified/);
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  write(final, 'new');
  const edited = path.join(root, files.at(-1).dst);
  write(edited, 'other edit');
  assert.throws(() => sync(src, root, plan, true), /Destination changed/);
  assert.equal(fs.readFileSync(original, 'utf8'), 'original');
  assert.equal(fs.readFileSync(edited, 'utf8'), 'other edit');
  fs.unlinkSync(edited);
  assert.equal(sync(src, root, plan, true).length, 6);
  assert.deepEqual(sync(src, root, plan, true), []);
  for (const { dst } of files) assert.equal(fs.readFileSync(path.join(root, dst), 'utf8'), 'new');
});

test('the recording setup actually assigns two workers to each demo project', async (t) => {
  const { src } = fixture(t);
  const { createTeam } = await import('../.agents/skills/muster-promo/assets/desktop/team.mjs');
  const owners = [];
  const api = {
    workspaces: { open: async ({ name }) => ({ ok: true, activeWorkspaceId: name }), update: async () => {} },
    sessions: { create: async ({ workspaceId }) => ({ id: 'w' + owners.push(workspaceId) }) },
    agentSession: { setMode: async () => {} },
  };
  const old = globalThis.window;
  t.after(() => {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  });
  globalThis.window = { api };
  const team = await createTeam({
    page: { evaluate: (fn, data) => fn(data) },
    project: path.join(src, 'schedule'),
    primary: 'schedule',
    stories: [['schedule'], ['map'], ['tickets']],
    t: (_, english) => english,
    sleep: async () => {},
  });
  assert.deepEqual(team.works, ['schedule', 'map', 'tickets']);
  assert.deepEqual(owners, ['schedule', 'schedule', 'map', 'map', 'tickets', 'tickets']);
  assert.deepEqual(team.workers, ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']);
});

test('a clean site build writes both crawler files before any assets exist', (t) => {
  const { root } = fixture(t);
  const dist = path.join(root, 'dist');
  assert.equal(fs.existsSync(dist), false);
  const site = 'https://muster.example';
  writeSearchIndex(dist, site);
  const read = file => fs.readFileSync(path.join(dist, file), 'utf8');
  assert.match(read('robots.txt'), /^Sitemap: https:\/\/muster\.example\/sitemap\.xml$/m);
  assert.deepEqual([...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]),
    ['/', '/en/', '/hosting', '/en/hosting'].map(route => site + route));
  writeSearchIndex(dist, 'https://updated.example');
  assert.doesNotMatch(read('sitemap.xml') + read('robots.txt'), /muster\.example/);
});
