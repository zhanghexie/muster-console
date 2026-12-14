#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { timeline } from '../../../../apps/website/film/timeline.mjs';
import { checkMacFilm, checkClipCorners, checkPhoneFilm } from '../../../../apps/website/capture-check.mjs';
import { groups, languages } from './scenes.mjs';
import {
  copy,
  copyInputs,
  desktop,
  fail,
  film,
  jobPath,
  outputs,
  receipt,
  repo,
  sync,
  targets,
  validateCatalog,
} from './media.mjs';

const cli = `Run node .agents/skills/muster-promo/scripts/promo.mjs <command>
  list                              show available capture groups and exports
  init JOB [BACKUP_OR_SOURCE]       create .tmp/muster-promo/JOB (no overwrite)
  shoot JOB GROUP...                capture both languages, one desktop at a time
  prepare-phone JOB                 create an isolated Android demo project
  phone JOB --record|FOLDER         record on dedicated emulator or import both takes
  stills JOB                        render both storyboards in the job
  build JOB film|EXPORT...|all      generate both languages, including audio for film
  sync JOB [--apply]                preview or apply only the latest build
  check                             verify the local website, films and README
  archive JOB NEW_PATH              save only approved input frames for future edits`;
const [command, id, ...args] = process.argv.slice(2);
const run = (exe, ...params) => execFileSync(exe, params, { cwd: repo, stdio: 'inherit' });
const node = (...params) => run(process.execPath, ...params);
const ffmpeg = () => execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

async function capture(source, job, keys) {
  if (process.platform !== 'darwin')
    fail('This recorder uses ScreenCaptureKit. Record on macOS or init from a source archive.');
  if (!keys.length || keys.some((key) => !Object.hasOwn(groups, key)))
    fail('Select capture groups with list.');
  if (!fs.existsSync(path.join(repo, 'out/main/index.js'))) fail('Run npm run build at the repo root first.');
  const scratch = fs.mkdtempSync(path.join(job, 'shoot-'));
  const ready = path.join(scratch, 'ready');
  const camera = path.join(scratch, 'capture');
  run('swiftc', '-parse-as-library', path.join(desktop, 'Capture.swift'), '-o', camera);
  for (const key of keys) {
    const g = groups[key];
    for (const lang of languages) {
      const studio = fs.mkdtempSync(path.join(scratch, lang + '-' + key + '-'));
      copy(camera, path.join(studio, 'capture'));
      if (g.needs) {
        const png = lang + '-' + g.needs + '.png';
        copy(path.join(fs.existsSync(path.join(ready, png)) ? ready : source, png), path.join(studio, png));
      }
      console.log('Recording', key, lang, studio);
      node(path.join(desktop, 'shoot.cjs'), lang, key, studio);
      copyInputs(studio, ready, lang, g);
    }
  }
  replaceTakes(ready, source);
}

// Each run uses fresh timestamps. Never merge two recording directories.
function replaceTakes(ready, source) {
  const old = fs.mkdtempSync(path.join(path.dirname(source), 'prior-takes-'));
  function move(name) {
    const to = path.join(source, name),
      previous = path.join(old, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(previous), { recursive: true });
      fs.renameSync(to, previous);
    }
    fs.renameSync(path.join(ready, name), to);
  }
  for (const name of fs.readdirSync(ready)) {
    if (name === 'readme') {
      for (const lang of languages)
        for (const key of fs.readdirSync(path.join(ready, name, lang))) move(path.join(name, lang, key));
    } else move(name);
  }
}

async function compile(source, plan) {
  const selection = args.length === 1 && args[0] === 'all' ? targets : args;
  const files = outputs(selection);
  if (selection.some((n) => n !== 'mobile')) ffmpeg();
  const exports = selection.filter((n) => !['mobile', 'film'].includes(n));
  if (selection.includes('film')) {
    for (const lang of languages) node(path.join(film, 'render.mjs'), source, lang, 'stills');
    write(path.join(source, 'timeline.json'), timeline);
    run(
      process.env.PYTHON || 'python3',
      path.join(import.meta.dirname, 'score.py'),
      path.join(source, 'timeline.json')
    );
  }
  // Invalidate the requested outputs first. A failed encoder cannot leave a publishable stale cut.
  for (const { src } of files)
    if (!src.includes('/mobile-')) fs.rmSync(path.join(source, src), { force: true });
  for (const lang of languages) {
    if (exports.length) node(path.join(film, 'export.mjs'), source, lang, ...exports);
    if (selection.includes('film')) {
      node(path.join(film, 'render.mjs'), source, lang);
      const movie = path.join(source, 'output', lang, 'demo.mp4');
      await checkMacFilm(movie);
      await checkPhoneFilm(movie, path.join(source, 'readme', lang, 'mobile-answer.png'));
    }
  }
  for (const { src } of files)
    if (src.endsWith('.mp4') && !src.endsWith('/demo.mp4')) await checkClipCorners(path.join(source, src));
  write(plan, receipt(source, repo, selection));
  console.log('Staged', files.length, 'files in', source, '\nReview before sync.');
}

function seed(from, to) {
  for (const lang of languages) copyInputs(from, to, lang, undefined, true);
  if (!fs.readdirSync(to).length) fail('No recognized source frames in ' + from);
}

async function main() {
  validateCatalog();
  if (!command || command === '--help') return console.log(cli);
  if (command === 'list') {
    for (const [name, g] of Object.entries(groups)) console.log(name + ' → ' + g.takes.join(' '));
    return console.log('Exports:', targets.join(' '));
  }
  if (command === 'check') {
    node('apps/website/build.mjs');
    node('test/website-capture.mjs');
    node('apps/website/check.mjs', '--video');
    node('apps/website/check-browser.mjs');
    return;
  }
  const job = jobPath(id),
    source = path.join(job, 'source'),
    plan = path.join(job, 'pending.json');
  if (command === 'init') {
    if (args.length > 1) fail(cli);
    fs.mkdirSync(path.dirname(job), { recursive: true });
    if (fs.existsSync(job)) fail('Choose a new job ID. Already exists: ' + job);
    const stage = fs.mkdtempSync(path.join(path.dirname(job), 'init-'));
    try {
      fs.mkdirSync(path.join(stage, 'source'));
      if (args.length) {
        const from = path.resolve(args[0]);
        seed(
          fs.existsSync(path.join(from, 'source')) ? path.join(from, 'source') : from,
          path.join(stage, 'source')
        );
      }
      fs.renameSync(stage, job);
    } catch (error) {
      fs.rmSync(stage, { recursive: true, force: true });
      throw error;
    }
    return console.log('Ready:', source);
  }
  if (!fs.existsSync(source) || fs.realpathSync(source) !== source)
    fail('Initialize a new job with init first.');
  if (command === 'prepare-phone') {
    const { preparePhone } = await import('./phone.mjs');
    return preparePhone(job);
  }
  if (command === 'archive') {
    if (args.length !== 1) fail(cli);
    const target = path.resolve(args[0]);
    if (fs.existsSync(target)) fail('Archive destination must be new.');
    const parent = fs.realpathSync(path.dirname(target));
    if (parent === path.resolve(repo) || parent.startsWith(repo)) fail('Save raw archives outside the checkout.');
    const stage = fs.mkdtempSync(path.join(parent, '.promo-archive-'));
    try {
      const dest = path.join(stage, 'source');
      fs.mkdirSync(dest);
      for (const lang of languages) copyInputs(source, dest, lang);
      write(path.join(stage, 'timeline.json'), timeline);
      fs.cpSync(film, path.join(stage, 'film'), { recursive: true });
      fs.cpSync(path.resolve(import.meta.dirname, '..'), path.join(stage, 'skill'), { recursive: true });
      fs.renameSync(stage, target);
    } catch (error) {
      fs.rmSync(stage, { recursive: true, force: true });
      throw error;
    }
    return console.log('Archived sources, skill and film scripts:', target);
  }
  if (command === 'sync') {
    if (args.length && !(args.length === 1 && args[0] === '--apply')) fail(cli);
    if (!fs.existsSync(plan)) fail('Build a complete bilingual batch first.');
    const changes = sync(source, repo, JSON.parse(fs.readFileSync(plan, 'utf8')), args[0] === '--apply');
    console.log(args.length ? 'Updated:' : 'Preview only:', changes.length, changes.join('\n'));
    return;
  }
  if (!['shoot', 'phone', 'stills', 'build'].includes(command)) fail(cli);
  fs.rmSync(plan, { force: true });
  if (command === 'shoot') return capture(source, job, args);
  if (command === 'phone') {
    if (args.length !== 1) fail(cli);
    const { phone } = await import('./phone.mjs');
    return replaceTakes(await phone(job, args[0]), source);
  }
  if (command === 'stills') {
    for (const lang of languages) node(path.join(film, 'render.mjs'), source, lang, 'stills');
    return console.log('Storyboards:', path.join(source, 'output'));
  }
  return compile(source, plan);
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
