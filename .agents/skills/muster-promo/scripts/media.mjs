import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { clips, stills, photos, takeNames } from '../../../../apps/website/film/assets.mjs';
import { timeline } from '../../../../apps/website/film/timeline.mjs';
import { groups, languages, mobile } from './scenes.mjs';

export const repo = fileURLToPath(new URL('../../../../', import.meta.url));
export const film = path.join(repo, 'apps/website/film');
export const desktop = path.resolve(import.meta.dirname, '../assets/desktop');
export const targets = [
  ...new Set(['film', ...Object.keys(clips), ...Object.keys(stills), ...photos, 'extensions', 'mobile']),
];
export const framePattern = /^\d{5,}\.png$/;
export const fail = (message) => {
  throw Error(message);
};
const valid = (name) => /^[a-z0-9][a-z0-9_-]*$/.test(name);
const movieTakes = (shot) => {
  switch (shot.layout) {
    case 'title':
    case 'bridge':
    case 'end':
      return [];
    case 'quad':
      return ['daily', 'cube', 'animation', 'media'];
    default:
      return shot.id === 'details' ? ['report', 'interactive'] : [takeNames[shot.id] ?? shot.id];
  }
};
export const takes = [
  ...new Set(
    Object.values(groups)
      .flatMap((g) => g.takes)
      .concat('phone')
  ),
];
export const images = [...new Set(Object.values(groups).flatMap((g) => g.stills))];
export function validateCatalog() {
  const ids = new Set();
  for (const shot of timeline) {
    if (!valid(shot.id) || ids.has(shot.id) || !(shot.duration > 0) || !Number.isInteger(shot.duration * 30))
      fail('Invalid shot: ' + shot.id);
    ids.add(shot.id);
    for (const take of movieTakes(shot)) if (!takes.includes(take)) fail('No capture group for ' + take);
  }
  for (const [key, g] of Object.entries(groups)) {
    for (const step of g.steps)
      if (!valid(step) || !fs.existsSync(path.join(desktop, step + '.mjs')))
        fail(key + ' missing step ' + step);
  }
  for (const name of [...targets, ...images, ...takes]) if (!valid(name)) fail('Unsafe name: ' + name);
  for (const [name, parts] of Object.entries(clips))
    for (const [take, ms] of parts) {
      if (!(ms > 0) || (!takes.includes(take) && !images.includes(take)))
        fail(name + ' missing source ' + take);
    }
  for (const image of [...Object.values(stills), ...photos, 'daily', 'cube', 'animation', 'media']) {
    if (!images.includes(image)) fail('No still: ' + image);
  }
}

// Published files are generated from named exports, never by walking a recording directory.
export function outputs(names) {
  if (!names.length) fail('Choose export names with list, or use all');
  if (names.length === 1 && names[0] === 'all') names = targets;
  const files = [];
  for (const name of new Set(names)) {
    if (!targets.includes(name)) fail('Unknown export: ' + name);
    if (name === 'film') files.push('output/demo.mp4', 'output/demo.vtt');
    if (name === 'mobile') for (const key of mobile) files.push('readme/' + key + '.png');
    if (Object.hasOwn(clips, name)) {
      files.push('output/' + name + '.mp4');
      if (name !== 'terminal') files.push('readme/' + name + '.gif');
    }
    if (Object.hasOwn(stills, name)) files.push((name === 'preview' ? 'output/' : 'readme/') + name + '.png');
    if (photos.includes(name) || name === 'extensions') files.push('readme/' + name + '.jpg');
  }
  return languages.flatMap((lang) =>
    files.map((file) => {
      const [area, base] = file.split('/');
      const to = area === 'output' ? 'apps/website/media' : 'docs/media/readme';
      return { src: area + '/' + lang + '/' + base, dst: to + '/' + lang + '/' + base };
    })
  );
}

export function fileHash(file) {
  if (!fs.existsSync(file)) return null;
  const info = fs.lstatSync(file);
  if (!info.isFile() || !info.size) fail('Expected a nonempty file: ' + file);
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
}

export function frames(dir) {
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) fail('Missing take: ' + dir);
  const names = fs
    .readdirSync(dir)
    .filter((n) => framePattern.test(n))
    .sort();
  if (!names.length || Number.parseInt(names[0]) !== 0) fail('Expected 00000.png in ' + dir);
  return names;
}

// Only copy recorded PNGs. Never clone a backup's previous exports, credentials, logs or Electron profile.
export function copyInputs(src, dst, lang, selection = { takes, stills: images }, partial = false) {
  const prefix = lang + '-';
  function transfer(name) {
    const from = path.join(src, name);
    if (partial && !fs.existsSync(from)) return;
    if (!fs.lstatSync(from).isFile()) fail('Expected a regular file: ' + from);
    copy(from, path.join(dst, name));
  }
  for (const take of selection.takes) {
    const folder = prefix + take,
      from = path.join(src, folder);
    if (partial && !fs.existsSync(from)) continue;
    for (const f of frames(from)) transfer(path.join(folder, f));
  }
  for (const name of selection.stills) transfer(prefix + name + '.png');
  if (selection.takes.includes('phone'))
    for (const name of mobile) transfer('readme/' + lang + '/' + name + '.png');
}

export function jobPath(name) {
  if (!name || !valid(name) || name.length > 64) fail('Use a short lowercase job ID, e.g. feature-12');
  return path.join(repo, '.tmp', 'muster-promo', name);
}

// A receipt describes exactly one complete bilingual build. Check both languages
// and all destinations before replacing even one file. Keep a copy for rollback.
export function receipt(src, root, names) {
  const files = outputs(names).map(({ src: key, dst }) => {
    const hash = fileHash(path.join(src, key));
    if (!hash) fail('Missing output: ' + key);
    return { hash, previous: fileHash(path.join(root, dst)) };
  });
  return { names, files, timeline: JSON.stringify(timeline) };
}
export function sync(src, root, plan, apply = false) {
  const files = outputs(plan.names);
  if (plan.timeline !== JSON.stringify(timeline) || files.length !== plan.files.length)
    fail('Timeline or exports changed. Rebuild.');
  const changes = [];
  for (const [i, { src: key, dst }] of files.entries()) {
    const from = path.join(src, key),
      to = path.join(root, dst);
    const { hash, previous } = plan.files[i];
    if (!hash || hash !== fileHash(from)) fail('Rebuild modified output: ' + key);
    const now = fileHash(to);
    if (now === hash) continue;
    if (now !== previous) fail('Destination changed since build: ' + dst);
    changes.push({ from, to, dst, previous });
  }
  if (apply && changes.length) {
    const rollback = fs.mkdtempSync(path.join(path.dirname(src), 'previous-'));
    console.log('Previous files:', rollback);
    for (const item of changes) if (item.previous) copy(item.to, path.join(rollback, item.dst));
    for (const item of changes) {
      fs.mkdirSync(path.dirname(item.to), { recursive: true });
      const temp = path.join(rollback, 'new', item.dst);
      copy(item.from, temp);
      fs.renameSync(temp, item.to);
    }
  }
  return changes.map((c) => c.dst);
}
