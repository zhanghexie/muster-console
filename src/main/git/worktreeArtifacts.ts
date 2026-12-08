import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { realpath } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathKey } from '../pathKey';

// Exact repository-relative directories, verified against Git's current ignore
// rules and index. The desktop build directory and sandbox profiles contain source/data.
const artifactPaths = ['node_modules', 'out', 'dist', '.tmp', 'apps/mobile/node_modules',
  'apps/mobile/.build', 'apps/mobile/dist', 'apps/mobile/coverage'] as const;
const realpathNative = promisify(realpath.native);

async function hasPhysicalPath(file: string): Promise<boolean> {
  const resolved = await realpathNative(file);
  return process.platform === 'win32' ? pathKey(resolved) === pathKey(file) : resolved === file;
}

function within(relative: string, root: string): boolean {
  return relative === root || relative.startsWith(`${root}/`);
}

/** Only an entirely ignored, untracked allowlisted directory or link can be removed. */
export async function worktreeArtifactPaths(
  tree: string,
  children: string[],
  mayReclaim: boolean,
  git: (args: string[]) => Promise<string>
): Promise<string[]> {
  let artifacts: string[] = [];
  if (mayReclaim) {
    const existing: string[] = [];
    for (const name of artifactPaths) {
      if (children.some(child => within(child, name) || within(name, child))) continue;
      const stat = await lstatIfPresent(path.join(tree, name));
      if (stat?.isDirectory() || stat?.isSymbolicLink()) existing.push(name);
    }
    if (existing.length) {
      const ignored = await git(['check-ignore', '--no-index', '--', ...existing]).catch(error => {
        if ((error as { code?: unknown }).code === 1) return '';
        throw error;
      });
      const ignoredRoots = new Set(ignored.split(/\r?\n/));
      const tracked = (await git(['ls-files', '--cached', '-z', '--', ...existing.map(name => `:(literal)${name}`)])).split('\0');
      artifacts = existing.filter(name => ignoredRoots.has(name) && !tracked.some(file => within(file, name)));
    }
  }
  // Keep the full semantics of Git ignore, including info/exclude and global ignores.
  // Exclude only the exact approved subtrees and the separately managed child checkouts.
  const outside = await git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', '.',
    ...[...children, ...artifacts].map(name => `:(exclude,literal)${name}`)]);
  // Git can still emit an ignored embedded repository as "path/" despite its
  // exclude pathspec. Only an explicitly owned checkout may be skipped here.
  const childKeys = process.platform === 'win32' ? children.map(child => child.toLowerCase()) : children;
  const unknown = outside.split('\0').find(file => file && !childKeys.some(child =>
    within(process.platform === 'win32' ? file.toLowerCase() : file, child)));
  if (unknown) throw new Error(`task checkout has ignored files: ${JSON.stringify(unknown)}`);
  return artifacts;
}

async function lstatIfPresent(file: string): Promise<Stats | undefined> {
  try { return await fs.lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

interface ArtifactEntry { file: string; stat: Stats; children?: ArtifactEntry[] }

export interface WorktreeArtifactPlan {
  path: string;
  bytes: number;
  links: number;
  entry: ArtifactEntry;
}

/** Inventory real entries without following symlinks, Junctions or other mounted volumes. */
export async function planWorktreeArtifacts(tree: string, roots: string[]): Promise<WorktreeArtifactPlan[]> {
  if (!roots.length) return [];
  const device = (await fs.lstat(tree)).dev;
  const plans: WorktreeArtifactPlan[] = [];
  for (const relative of roots) {
    let bytes = 0, links = 0;
    const inspect = async (file: string): Promise<ArtifactEntry> => {
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink()) { links++; return { file, stat }; }
      if (stat.dev !== device) throw new Error(`artifact crosses a filesystem boundary: ${file}`);
      if (stat.isFile()) { bytes += stat.size; return { file, stat }; }
      if (!stat.isDirectory() || !await hasPhysicalPath(file)) {
        throw new Error(`unrecognized artifact directory entry: ${file}`);
      }
      const names = await fs.readdir(file);
      if (names.some(name => name.toLowerCase() === '.git') ||
        (names.includes('HEAD') && (names.includes('objects') || names.includes('commondir')))) {
        throw new Error(`artifact contains another Git repository: ${file}`);
      }
      const children: ArtifactEntry[] = [];
      for (const name of names) children.push(await inspect(path.join(file, name)));
      return { file, stat, children };
    };
    const file = path.join(tree, relative);
    // The parent may be an intermediate directory (e.g. apps/mobile).
    if (!await hasPhysicalPath(path.dirname(file))) {
      throw new Error(`artifact parent directory changed: ${file}`);
    }
    const entry = await inspect(file);
    if (!entry.stat.isDirectory() && !entry.stat.isSymbolicLink()) throw new Error(`artifact directory changed: ${file}`);
    plans.push({ path: relative, bytes, links, entry });
  }
  return plans;
}

/** Unlink leaf entries explicitly. rmdir refuses unknown content written after the inventory. */
export async function removeWorktreeArtifact(plan: WorktreeArtifactPlan): Promise<void> {
  const assertEntry = async (entry: ArtifactEntry, afterChildren = false) => {
    const live = await fs.lstat(entry.file);
    if (live.dev !== entry.stat.dev || live.ino !== entry.stat.ino ||
      live.isSymbolicLink() !== entry.stat.isSymbolicLink() || live.isDirectory() !== entry.stat.isDirectory() ||
      (!afterChildren && (live.mtimeMs !== entry.stat.mtimeMs || live.ctimeMs !== entry.stat.ctimeMs))) {
      throw new Error(`artifact changed after inventory: ${entry.file}`);
    }
  };
  const remove = async (entry: ArtifactEntry) => {
    const parent = path.dirname(entry.file);
    if (!await hasPhysicalPath(parent)) throw new Error(`artifact parent directory changed: ${parent}`);
    await assertEntry(entry);
    if (entry.children) {
      if (!await hasPhysicalPath(entry.file)) throw new Error(`artifact directory changed: ${entry.file}`);
      for (const child of entry.children) await remove(child);
      await assertEntry(entry, true);
      await fs.rmdir(entry.file);
    } else {
      // Node lstat reports Windows Junctions as links. unlink removes only the entry.
      await fs.unlink(entry.file);
    }
  };
  await remove(plan.entry);
}
