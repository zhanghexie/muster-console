import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createExtensionAtomicRenamer } from './extensionAtomicRename';
import { validateExtensionManifest } from '../../shared/extensionManifest';
import type { ExtensionManifest } from '../../shared/extensionManifest';
import type { ExtensionCenterPackageArtifact } from '../../shared/extensionCenter';
import { localizeExtensionReason } from '../../shared/extensionReason';
import { t } from '../../shared/i18n';

const EXCLUDED_ROOT_NAMES = new Set(['data', 'cache', '.git']);
const MAX_FILES = 20_000;
const MAX_BYTES = 256 * 1024 * 1024;

export interface ExtensionPackageFile { path: string; bytes: Buffer; executable: boolean }
export interface ExtensionPackageSnapshot {
  fingerprint: string;
  directories: string[];
  files: ExtensionPackageFile[];
  /** Excluded entries are never copied or discarded by a directory replacement. */
  excluded: string[];
}

export function encodeExtensionPackage(extensionId: string, snapshot: ExtensionPackageSnapshot): Buffer {
  const artifact: ExtensionCenterPackageArtifact = {
    schemaVersion: 1, extensionId, fingerprint: snapshot.fingerprint, directories: snapshot.directories,
    files: snapshot.files.map(file => ({ path: file.path, bytesBase64: file.bytes.toString('base64'), ...(file.executable ? { executable: true } : {}) })),
  };
  return Buffer.from(JSON.stringify(artifact));
}

/** Match the module loader's interpretation using only captured package bytes. */
export function createExtensionModuleFormatResolver(snapshot: ExtensionPackageSnapshot): (relative: string) => 'module' | 'commonjs' | 'json' {
  const key = (value: string): string => process.platform === 'win32' ? value.toLowerCase() : value;
  const sources = new Map(snapshot.files.map(file => [key(file.path), file.bytes]));
  return relative => {
    assertExtensionPackagePath(relative);
    const extension = path.posix.extname(relative).toLowerCase();
    if (extension === '.mjs') return 'module';
    if (extension === '.cjs') return 'commonjs';
    if (extension === '.json') return 'json';
    if (extension !== '.js') throw new Error('This module type cannot be bound to reviewed bytes');
    let parent = path.posix.dirname(relative);
    for (;;) {
      const file = parent === '.' ? 'package.json' : `${parent}/package.json`;
      const bytes = sources.get(key(file));
      if (bytes) {
        let parsed: { type?: unknown };
        try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(`Invalid package.json in approved extension: ${file}`); }
        return parsed.type === 'module' ? 'module' : 'commonjs';
      }
      if (parent === '.') break;
      parent = path.posix.dirname(parent);
    }
    return 'commonjs';
  };
}

function hashString(hash: ReturnType<typeof createHash>, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  const length = Buffer.allocUnsafe(4); length.writeUInt32BE(bytes.length);
  hash.update(length).update(bytes);
}

function assertSnapshotPaths(snapshot: Pick<ExtensionPackageSnapshot, 'directories' | 'files'>): void {
  const seen = new Set<string>();
  for (const rel of [...snapshot.directories, ...snapshot.files.map(file => file.path)]) {
    assertExtensionPackagePath(rel);
    const key = rel.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate extension package path: ${rel}`);
    seen.add(key);
  }
}

export function assertExtensionPackagePath(rel: string): void {
  if (typeof rel !== 'string' || !rel || rel.length > 4096 || rel.includes('\\') || rel.includes('\0') || path.posix.isAbsolute(rel)
    || rel.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[<>:"|?*]/.test(segment) || /[. ]$/.test(segment)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(segment))
    || EXCLUDED_ROOT_NAMES.has(rel.split('/')[0].toLowerCase())) throw new Error(`Invalid extension package path: ${rel}`);
}

/** Hashes the bytes themselves, paths, empty directories and executable flags. */
export function fingerprintExtensionSnapshot(snapshot: Pick<ExtensionPackageSnapshot, 'directories' | 'files'>): string {
  assertSnapshotPaths(snapshot);
  const hash = createHash('sha256').update('muster-extension\0');
  for (const directory of [...snapshot.directories].sort()) { hash.update('d'); hashString(hash, directory); }
  for (const file of [...snapshot.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    hash.update('f'); hashString(hash, file.path); hash.update(file.executable ? '1' : '0');
    const length = Buffer.allocUnsafe(8); length.writeBigUInt64BE(BigInt(file.bytes.length));
    hash.update(length).update(file.bytes);
  }
  return `package-extension:${hash.digest('hex')}`;
}

/** Hash private captured buffers in bounded chunks so large packages yield to the event loop. */
export async function fingerprintExtensionSnapshotAsync(snapshot: Pick<ExtensionPackageSnapshot, 'directories' | 'files'>): Promise<string> {
  assertSnapshotPaths(snapshot);
  const hash = createHash('sha256').update('muster-extension\0');
  let entries = 0;
  for (const directory of [...snapshot.directories].sort()) {
    hash.update('d'); hashString(hash, directory);
    if (++entries % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  for (const file of [...snapshot.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    hash.update('f'); hashString(hash, file.path); hash.update(file.executable ? '1' : '0');
    const length = Buffer.allocUnsafe(8); length.writeBigUInt64BE(BigInt(file.bytes.length)); hash.update(length);
    for (let offset = 0; offset < file.bytes.length; offset += 4 * 1024 * 1024) {
      hash.update(file.bytes.subarray(offset, offset + 4 * 1024 * 1024));
      if (offset + 4 * 1024 * 1024 < file.bytes.length) await new Promise<void>(resolve => setImmediate(resolve));
    }
    if (++entries % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  return `package-extension:${hash.digest('hex')}`;
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.mode === b.mode;
}

/** Read files without importing, evaluating or following a package symlink. */
export function captureExtensionPackage(dir: string): ExtensionPackageSnapshot {
  const rootStat = fs.lstatSync(dir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Extension package root must be a real directory');
  const directories: string[] = [];
  const files: ExtensionPackageFile[] = [];
  const excluded: string[] = [];
  let bytes = 0;
  const walk = (relative: string): void => {
    const absolute = path.join(dir, ...relative.split('/').filter(Boolean));
    const before = fs.lstatSync(absolute);
    if (!before.isDirectory() || before.isSymbolicLink()) throw new Error('Extension directory changed during capture');
    const names = fs.readdirSync(absolute).sort();
    for (const name of names) {
      if (!relative && EXCLUDED_ROOT_NAMES.has(name.toLowerCase())) { excluded.push(name); continue; }
      const rel = relative ? `${relative}/${name}` : name;
      const file = path.join(absolute, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error(`Extension package contains a symbolic link: ${rel}`);
      if (stat.isDirectory()) { directories.push(rel); walk(rel); continue; }
      if (!stat.isFile() || files.length + 1 > MAX_FILES || (bytes += stat.size) > MAX_BYTES) throw new Error('Extension package exceeds capture limits');
      // open + fstat catches replacement between lstat and read. On Unix O_NOFOLLOW
      // also closes the symlink race; Windows checks the opened identity below.
      const flags = fs.constants.O_RDONLY | (process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW ?? 0));
      const fd = fs.openSync(file, flags);
      try {
        const opened = fs.fstatSync(fd);
        if (!sameFile(stat, opened) || !opened.isFile()) throw new Error(`Extension file changed during capture: ${rel}`);
        const content = fs.readFileSync(fd);
        const after = fs.fstatSync(fd);
        if (!sameFile(opened, after) || content.length !== opened.size || !sameFile(after, fs.lstatSync(file))) throw new Error(`Extension file changed during capture: ${rel}`);
        files.push({ path: rel, bytes: content, executable: (stat.mode & 0o111) !== 0 });
      } finally { fs.closeSync(fd); }
    }
    const after = fs.lstatSync(absolute);
    if (!after.isDirectory() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) throw new Error('Extension directory changed during capture');
  };
  walk('');
  if (!files.some(file => file.path === 'extension.json')) throw new Error('扩展包根目录缺少 extension.json');
  const snapshot = { directories, files, excluded, fingerprint: '' };
  snapshot.fingerprint = fingerprintExtensionSnapshot(snapshot);
  return snapshot;
}

/** The same complete-byte capture as above, with filesystem waits off the main loop. */
export async function captureExtensionPackageAsync(dir: string): Promise<ExtensionPackageSnapshot> {
  const rootStat = await fs.promises.lstat(dir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Extension package root must be a real directory');
  const directories: string[] = [], files: ExtensionPackageFile[] = [], excluded: string[] = [];
  let bytes = 0;
  const walk = async (relative: string): Promise<void> => {
    const absolute = path.join(dir, ...relative.split('/').filter(Boolean));
    const before = await fs.promises.lstat(absolute);
    if (!before.isDirectory() || before.isSymbolicLink()) throw new Error('Extension directory changed during capture');
    const names = (await fs.promises.readdir(absolute)).sort();
    for (const name of names) {
      if (!relative && EXCLUDED_ROOT_NAMES.has(name.toLowerCase())) { excluded.push(name); continue; }
      const rel = relative ? `${relative}/${name}` : name;
      const file = path.join(absolute, name);
      const stat = await fs.promises.lstat(file);
      if (stat.isSymbolicLink()) throw new Error(`Extension package contains a symbolic link: ${rel}`);
      if (stat.isDirectory()) { directories.push(rel); await walk(rel); continue; }
      if (!stat.isFile() || files.length + 1 > MAX_FILES || (bytes += stat.size) > MAX_BYTES) throw new Error('Extension package exceeds capture limits');
      const flags = fs.constants.O_RDONLY | (process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW ?? 0));
      const handle = await fs.promises.open(file, flags);
      try {
        const opened = await handle.stat();
        if (!sameFile(stat, opened) || !opened.isFile()) throw new Error(`Extension file changed during capture: ${rel}`);
        const content = await handle.readFile();
        const after = await handle.stat();
        if (!sameFile(opened, after) || content.length !== opened.size || !sameFile(after, await fs.promises.lstat(file))) throw new Error(`Extension file changed during capture: ${rel}`);
        files.push({ path: rel, bytes: content, executable: (stat.mode & 0o111) !== 0 });
      } finally { await handle.close(); }
    }
    const after = await fs.promises.lstat(absolute);
    if (!after.isDirectory() || after.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) throw new Error('Extension directory changed during capture');
  };
  await walk('');
  if (!files.some(file => file.path === 'extension.json')) throw new Error('扩展包根目录缺少 extension.json');
  const snapshot = { directories, files, excluded, fingerprint: '' };
  snapshot.fingerprint = await fingerprintExtensionSnapshotAsync(snapshot);
  return snapshot;
}

/** Validate identity and every declared entry against the same captured bytes. */
export function validateExtensionPackage(snapshot: ExtensionPackageSnapshot, id: string): ExtensionManifest {
  if (fingerprintExtensionSnapshot(snapshot) !== snapshot.fingerprint) throw new Error('Extension snapshot was modified');
  const source = snapshot.files.find(file => file.path === 'extension.json');
  if (!source) throw new Error('扩展包根目录缺少 extension.json');
  if (source.bytes.length > 64 * 1024) throw new Error('extension.json 超过 64 KiB');
  let raw: unknown;
  try { raw = JSON.parse(source.bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('extension.json 不是有效的 JSON'); }
  const validated = validateExtensionManifest(raw, id);
  if (!validated.ok) {
    const reason = localizeExtensionReason(validated.error);
    throw new Error(reason.startsWith('extension.json') ? reason : t('extension.json 校验失败（{{error}}）', { error: reason }));
  }
  const manifest = validated.manifest;
  const entries = [
    ['surface.entry', manifest.surface.entry],
    ['domain.entry', manifest.domain?.entry],
    ['commandEntry', manifest.commandEntry],
    ['agent.systemPrompt', manifest.agent?.systemPrompt],
    ...(manifest.agent?.skills ?? []).map((file, index) => [`agent.skills[${index}]`, file]),
    ...(manifest.agent?.mcp ?? []).map((file, index) => [`agent.mcp[${index}]`, file])
  ];
  const files = new Set(snapshot.files.map(file => file.path));
  for (const [field, file] of entries) {
    if (field && file && !files.has(file)) throw new Error(t('extension.json 的 {{field}} 指向不存在的包内文件 {{file}}', { field, file }));
  }
  return manifest;
}

/** Materialize only captured content in a new directory; never merge or overwrite. */
export function writeExtensionPackageDirectory(destination: string, snapshot: ExtensionPackageSnapshot): void {
  if (fingerprintExtensionSnapshot(snapshot) !== snapshot.fingerprint) throw new Error('Extension snapshot was modified');
  let created = false;
  try {
    fs.mkdirSync(destination); created = true;
    for (const directory of snapshot.directories) fs.mkdirSync(path.join(destination, ...directory.split('/')), { recursive: true });
    for (const file of snapshot.files) {
      const dest = path.join(destination, ...file.path.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.bytes, { flag: 'wx', mode: file.executable ? 0o755 : 0o644 });
      if (process.platform !== 'win32') fs.chmodSync(dest, file.executable ? 0o755 : 0o644);
    }
    if (captureExtensionPackage(destination).fingerprint !== snapshot.fingerprint) throw new Error('Staged extension snapshot does not match the captured package');
  } catch (error) {
    if (created && fs.existsSync(destination)) fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}

export async function writeExtensionPackageDirectoryAsync(destination: string, snapshot: ExtensionPackageSnapshot): Promise<void> {
  if (fingerprintExtensionSnapshot(snapshot) !== snapshot.fingerprint) throw new Error('Extension snapshot was modified');
  let created = false;
  try {
    await fs.promises.mkdir(destination); created = true;
    for (const directory of snapshot.directories) await fs.promises.mkdir(path.join(destination, ...directory.split('/')), { recursive: true });
    for (const file of snapshot.files) {
      const dest = path.join(destination, ...file.path.split('/'));
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.writeFile(dest, file.bytes, { flag: 'wx', mode: file.executable ? 0o755 : 0o644 });
      if (process.platform !== 'win32') await fs.promises.chmod(dest, file.executable ? 0o755 : 0o644);
    }
    if ((await captureExtensionPackageAsync(destination)).fingerprint !== snapshot.fingerprint) throw new Error('Staged extension snapshot does not match the captured package');
  } catch (error) {
    if (created) await fs.promises.rm(destination, { recursive: true, force: true });
    throw error;
  }
}

export class ExtensionPublishConflict extends Error {}

/** Only descend through actual directories beneath the host-selected root. */
function checkPublishParent(root: string, parent: string, create: boolean): void {
  const relative = path.relative(root, parent);
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('Extension publish path escaped its source root');
  let directory = root;
  for (const segment of ['', ...relative.split(path.sep).filter(Boolean)]) {
    directory = path.join(directory, segment);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(directory); }
    catch (error) {
      if (!create || !segment || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      fs.mkdirSync(directory);
      stat = fs.lstatSync(directory);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Extension publish parent must be a real directory');
  }
}

export async function publishExtensionPackageDirectory(target: string, snapshot: ExtensionPackageSnapshot, options: {
  root: string;
  expectedFingerprint?: string;
  rename?: (from: string, to: string) => void;
  privateRename?: (from: string, to: string) => void;
  isCurrent?: () => boolean;
}): Promise<void> {
  if (!path.isAbsolute(target) || !path.isAbsolute(options.root)) throw new Error('Extension publish paths must be absolute');
  const parent = path.dirname(target);
  checkPublishParent(options.root, parent, true);
  const rename = options.rename ?? createExtensionAtomicRenamer();
  const privateRename = options.privateRename ?? createExtensionAtomicRenamer(undefined, undefined, undefined, true);
  const transaction = randomUUID();
  const stage = path.join(parent, `.extension-stage-${transaction}`);
  const previous = path.join(parent, `.extension-previous-${transaction}`);
  const moved: string[] = [];
  let displaced = false;
  await writeExtensionPackageDirectoryAsync(stage, snapshot);
  try {
    // Keep the installed path available while hashing. There is no await
    // between the final baseline check, private-entry moves and activation.
    checkPublishParent(options.root, parent, false);
    if (options.expectedFingerprint) {
      if (!fs.existsSync(target)) throw new ExtensionPublishConflict('Extension was removed while editing');
      const old = await captureExtensionPackageAsync(target);
      if (old.fingerprint !== options.expectedFingerprint) throw new ExtensionPublishConflict('Extension changed while editing');
      checkPublishParent(options.root, parent, false);
      rename(target, previous);
      displaced = true;
      for (const name of old.excluded) {
        privateRename(path.join(previous, name), path.join(stage, name));
        moved.push(name);
      }
    } else if (fs.existsSync(target)) throw new ExtensionPublishConflict('Extension already exists');
    if (options.isCurrent && !options.isCurrent()) throw new ExtensionPublishConflict('Extension publish target changed before activation');
    rename(stage, target);
  } catch (error) {
    try {
      checkPublishParent(options.root, parent, false);
      for (const name of moved.reverse()) privateRename(path.join(stage, name), path.join(previous, name));
      if (displaced) rename(previous, target);
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], `Extension rollback failed; recovery directories: ${previous}, ${stage}`);
    }
    await fs.promises.rm(stage, { recursive: true, force: true });
    throw error;
  }
  if (displaced) await fs.promises.rm(previous, { recursive: true });
}
