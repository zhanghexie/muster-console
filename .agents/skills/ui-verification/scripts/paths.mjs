import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const skill = fileURLToPath(new URL('../', import.meta.url));
export const root = path.resolve(skill, '../../..');
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function contained(base, target) {
  const rel = path.relative(base, target);
  return !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

// Resolve components before opening inputs or creating directories. No symlink hops.
export async function checked(file, temporary = false) {
  const target = path.resolve(file);
  const allowed = temporary ? path.join(root, '.tmp') : root;
  if (!contained(allowed, target) || target === allowed)
    throw new Error('Use a repo path and place outputs under .tmp/');
  let current = root;
  const parts = path.relative(root, target).split(path.sep);
  if (
    /^(?:\.muster|\.metaagent|local)$/i.test(parts[0]) ||
    /^docs[\\/]journal$/i.test(parts.slice(0, 2).join('/')) ||
    /^(?:USER\.md|runtime\.json)$/i.test(parts.at(-1))
  )
    throw new Error('Private storage is not a UI fixture');
  for (const part of parts) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isSymbolicLink()) throw new Error('Symlinks are not supported in fixture paths');
    if (!stat) break;
  }
  return target;
}

export async function newOutput(dir) {
  const out = await checked(dir, true);
  await fs.mkdir(out, { recursive: true, mode: 0o700 });
  // Fixed --out dirs in existing test entrypoints may contain evidence from an earlier run.
  if ((await fs.readdir(out)).length) return fs.mkdtemp(path.join(out, 'run-'));
  await fs.writeFile(path.join(out, '.ui-run'), String(process.pid), { flag: 'wx', mode: 0o600 });
  return out;
}
