import fs from 'node:fs/promises';
import path from 'node:path';
import { SKIP_DIR_NAMES } from './workspaceSkipDirs';
import { resolveRealPathInsideRoot } from './workspacePaths';
import { scoreFuzzyPath } from '../shared/fuzzyPathMatch';
import type { RgResult } from './workspaceRg';

export interface IndexedPath { path: string; isDirectory: boolean }
type Entry = { controller: AbortController; promise: Promise<RgResult<IndexedPath>>; used: number; created: number; paths: number; bytes: number;
  consumers: number; settled: boolean; handoff?: ReturnType<typeof setTimeout>; timer: ReturnType<typeof setTimeout> };
const MAX_ENTRIES = 12;
const MAX_PATHS = 200_000;
const IDLE_MS = 60_000;
const TIMEOUT_MS = 20_000;
const PRIVATE_NAMES = new Set(['.muster']);
const isPrivate = (name: string): boolean => PRIVATE_NAMES.has(name.toLowerCase());
interface IndexLimits { maxEntries: number; maxPaths: number; idleMs: number; timeoutMs: number; maxAgeMs: number; maxTotalPaths: number; maxTotalBytes: number; handoffMs: number }
const DEFAULT_LIMITS: IndexLimits = { maxEntries: MAX_ENTRIES, maxPaths: MAX_PATHS, idleMs: IDLE_MS, timeoutMs: TIMEOUT_MS,
  maxAgeMs: 30_000, maxTotalPaths: 200_000, maxTotalBytes: 24 * 1024 * 1024, handoffMs: 150 };

/** Disposable, memory-only inventory. Never follows directory/file links. */
export class WorkspacePathIndex {
  private entries = new Map<string, Entry>();
  private readonly limits: IndexLimits;
  constructor(private readonly listFiles: (root: string, options: { max: number; signal: AbortSignal; excludeDirs: string[]; includeHidden?: boolean; includeIgnored?: boolean; pathQuery?: string; maxPathBytes?: number }) => Promise<RgResult<string>>,
    limits: Partial<IndexLimits> = {}) { this.limits = { ...DEFAULT_LIMITS, ...limits }; }

  /** UTF-16 path payload upper bound, independent of V8 string representation. */
  cacheStats(): { scopes: number; paths: number; pathBytes: number } {
    let paths = 0, pathBytes = 0;
    for (const entry of this.entries.values()) { paths += entry.paths; pathBytes += entry.bytes; }
    return { scopes: this.entries.size, paths, pathBytes };
  }

  invalidate(root?: string): void {
    for (const key of this.entries.keys()) if (!root || JSON.parse(key)[0] === root) {
      this.evict(key);
    }
  }

  async query(root: string, excludeDirs: string[], query: string, limit: number, signal: AbortSignal,
    options: { includeHidden?: boolean; includeIgnored?: boolean; includeDirectories?: boolean }): Promise<RgResult<IndexedPath>> {
    if (root.split(/[\\/]/).some(isPrivate)) throw new Error('private storage is outside query scope');
    const inputPath = query.replace(/\\/g, '/');
    const rootDirectory = inputPath === './';
    const normalized = inputPath.replace(/^\.\//, '');
    if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.split('/').some(p => p === '..' || isPrivate(p))) throw new Error('invalid workspace query path');
    const slash = normalized.lastIndexOf('/');
    const directory = slash >= 0 ? normalized.slice(0, slash) : '';
    const needle = slash >= 0 ? normalized.slice(slash + 1) : normalized;
    const directOnly = normalized.endsWith('/') || rootDirectory;
    const key = JSON.stringify([root, excludeDirs, !!options.includeHidden, !!options.includeIgnored]);
    const safe = (rel: string) => !rel.split('/').some(isPrivate) && !excludeDirs.some(p => rel === p || rel.startsWith(`${p}/`));
    let direct: Iterable<IndexedPath> = [];
    if (slash < 0 && normalized && safe(normalized) && (options.includeHidden || !normalized.startsWith('.'))) {
      const cached = this.entries.get(key);
      if (!cached?.settled || Date.now() - cached.created > this.limits.maxAgeMs) {
        // Root-level literals have no directory separator to enter the branch
        // below. A single metadata lookup keeps them usable on the cold path.
        try {
          if ((await fs.lstat(path.join(root, normalized))).isFile()) {
            signal.throwIfAborted();
            return { items: [{ path: normalized, isDirectory: false }], truncated: true, timedOut: false, cancelled: false };
          }
        } catch (error) { if (signal.aborted) throw error; /* Missing literal: continue fuzzy search. */ }
      }
    }
    if (slash >= 0 || rootDirectory) {
      let ancestor = root;
      for (const part of directory.split('/').filter(Boolean)) {
        ancestor = path.join(ancestor, part);
        if ((await fs.lstat(ancestor)).isSymbolicLink()) throw new Error('directory links are outside query scope');
      }
      const absolute = await resolveRealPathInsideRoot(root, directory || '.');
      signal.throwIfAborted();
      if (!safe(directory)) throw new Error('directory is outside query scope');
      const contents = await fs.readdir(absolute, { withFileTypes: true });
      direct = (function* (): Generator<IndexedPath> {
        for (const item of contents) {
          const rel = directory ? `${directory}/${item.name}` : item.name;
          if (!safe(rel) || (!item.isDirectory() && !item.isFile()) || (!options.includeHidden && item.name.startsWith('.'))) continue;
          if (!options.includeDirectories && item.isDirectory()) continue;
          yield { path: rel, isDirectory: item.isDirectory() };
        }
      })();
      // Exact directory navigation is independent of global indexing and skip-name policy.
      if (directOnly) return { items: (await this.select(direct, directory, '', limit, undefined, signal)).items,
        truncated: false, timedOut: false, cancelled: signal.aborted };
      const exactFile = contents.some(item => item.isFile() &&
        (item.name === needle || process.platform === 'win32' && item.name.toLowerCase() === needle.toLowerCase()) &&
        safe(directory ? `${directory}/${item.name}` : item.name) && (options.includeHidden || !item.name.startsWith('.')));
      const cached = this.entries.get(key);
      if (exactFile && (!cached?.settled || Date.now() - cached.created > this.limits.maxAgeMs)) {
        // A verified literal remains usable even when inventory construction is
        // cold or unavailable. Siblings are ranked normally; subtree coverage
        // remains explicitly incomplete because it has not been enumerated.
        return { items: (await this.select(direct, directory, needle, limit, undefined, signal)).items,
          truncated: true, timedOut: false, cancelled: signal.aborted };
      }
    }
    let entry = this.entries.get(key);
    if (entry && Date.now() - entry.created > this.limits.maxAgeMs) { this.evict(key); entry = undefined; }
    if (!entry) {
      while (this.entries.size >= this.limits.maxEntries) {
        const oldest = [...this.entries].sort((a, b) => a[1].used - b[1].used)[0];
        this.evict(oldest[0]);
      }
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(new Error('workspace path index timed out')), this.limits.timeoutMs); deadline.unref?.();
      const promise = this.build(root, excludeDirs, controller.signal, options).then(result => {
        const current = this.entries.get(key);
        if (current?.controller === controller) {
          current.settled = true; clearTimeout(current.handoff); current.handoff = undefined;
          current.paths = result.items.length;
          current.bytes = result.items.reduce((sum, item) => sum + item.path.length * 2, 0);
          this.trimRetained(key);
        }
        return result;
      }).finally(() => clearTimeout(deadline));
      // Abort/eviction can race the caller; always observe rejection.
      void promise.catch(() => undefined);
      entry = { controller, promise, used: Date.now(), created: Date.now(), paths: 0, bytes: 0, consumers: 0, settled: false,
        timer: setTimeout(() => this.evict(key), this.limits.idleMs) };
      entry.timer.unref?.(); this.entries.set(key, entry);
      void promise.catch(() => { if (this.entries.get(key)?.controller === controller) this.evict(key); });
    }
    entry.used = Date.now(); clearTimeout(entry.timer);
    clearTimeout(entry.handoff); entry.handoff = undefined; entry.consumers++;
    entry.timer = setTimeout(() => this.evict(key), this.limits.idleMs); entry.timer.unref?.();
    // A cancelled caller stops waiting without poisoning an inventory shared by other queries.
    const subscribed = entry;
    const result = await new Promise<RgResult<IndexedPath>>((resolve, reject) => {
      const aborted = () => { cleanup(); reject(signal.reason ?? new Error('query cancelled')); };
      const cleanup = () => signal.removeEventListener('abort', aborted);
      signal.addEventListener('abort', aborted, { once: true });
      entry!.promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      if (signal.aborted) aborted();
    }).finally(() => {
      subscribed.consumers--;
      if (!subscribed.consumers && !subscribed.settled && this.entries.get(key) === subscribed) {
        subscribed.handoff = setTimeout(() => { if (!subscribed.consumers && this.entries.get(key) === subscribed) this.evict(key); }, this.limits.handoffMs);
        subscribed.handoff.unref?.();
      }
    });
    let coverage = result;
    if (result.truncated && needle) {
      // A bounded retained inventory must not hide a late file forever. Search
      // paths before applying the result budget when that inventory is incomplete.
      const extra = await this.build(root, excludeDirs, signal, options, normalized);
      coverage = extra;
    }
    function* candidates(): Generator<IndexedPath> {
      yield* direct;
      yield* coverage.items;
    }
    const selected = await this.select(candidates(), directory, needle, limit, item => safe(item.path) && (options.includeDirectories || !item.isDirectory) &&
      (!directory || item.path.startsWith(`${directory}/`)), signal);
    return { ...coverage, items: selected.items };
  }

  private evict(key: string): void {
    const entry = this.entries.get(key); if (!entry) return;
    entry.controller.abort(); clearTimeout(entry.timer); clearTimeout(entry.handoff); this.entries.delete(key);
  }

  private trimRetained(keep: string): void {
    while (true) {
      const stats = this.cacheStats();
      if (stats.paths <= this.limits.maxTotalPaths && stats.pathBytes <= this.limits.maxTotalBytes) return;
      let oldest: [string, Entry] | undefined;
      for (const candidate of this.entries) if (candidate[0] !== keep && candidate[1].paths && (!oldest || candidate[1].used < oldest[1].used)) oldest = candidate;
      if (!oldest) return; // A single build is bounded by the same aggregate limits.
      this.evict(oldest[0]);
    }
  }

  private async select(items: Iterable<IndexedPath>, directory: string, needle: string, limit: number,
    accept: (item: IndexedPath) => boolean = () => true, signal?: AbortSignal): Promise<{ items: IndexedPath[]; limited: boolean }> {
    const prefix = directory ? `${directory}/` : '';
    const top: Array<{ item: IndexedPath; relative: string; score: number; nested: number }> = [];
    const topPaths = new Set<string>();
    let matched = 0, scanned = 0;
    const compare = (a: { relative: string; score: number; nested: number }, b: { relative: string; score: number; nested: number }) =>
      a.nested - b.nested || b.score - a.score || a.relative.localeCompare(b.relative);
    for (const item of items) {
      if ((++scanned & 2047) === 0) { await new Promise<void>(resolve => setImmediate(resolve)); signal?.throwIfAborted(); }
      if (topPaths.has(item.path) || !accept(item)) continue;
      const relative = prefix ? item.path.slice(prefix.length) : item.path;
      const score = scoreFuzzyPath(relative, needle);
      if (score < 0) continue;
      matched++;
      const nested = Number(relative.includes('/'));
      if (top.length === limit) {
        const last = top[top.length - 1];
        if ((nested - last.nested || last.score - score || relative.localeCompare(last.relative)) >= 0) continue;
      }
      const candidate = { item, relative, score, nested };
      let low = 0, high = top.length;
      while (low < high) { const mid = (low + high) >>> 1; if (compare(candidate, top[mid]) < 0) high = mid; else low = mid + 1; }
      top.splice(low, 0, candidate);
      topPaths.add(item.path);
      if (top.length > limit) topPaths.delete(top.pop()!.item.path);
    }
    return { items: top.map(value => value.item), limited: matched > limit };
  }

  private async build(root: string, excludeDirs: string[], signal: AbortSignal,
    options: { includeHidden?: boolean; includeIgnored?: boolean }, pathQuery?: string): Promise<RgResult<IndexedPath>> {
    const pathLimit = Math.min(this.limits.maxPaths, this.limits.maxTotalPaths);
    const files = await this.listFiles(root, { ...options, max: pathLimit, maxPathBytes: this.limits.maxTotalBytes,
      signal, excludeDirs: [...excludeDirs, '.muster'], ...(pathQuery ? { pathQuery } : {}) });
    const output: IndexedPath[] = [];
    let retainedBytes = 0, clipped = false;
    const retain = (item: IndexedPath): void => {
      const bytes = item.path.length * 2;
      if (output.length >= pathLimit || retainedBytes + bytes > this.limits.maxTotalBytes) { clipped = true; return; }
      retainedBytes += bytes; output.push(item);
    };
    const retainedFiles = pathQuery ? files.items : files.items.slice(0, Math.floor(pathLimit / 2));
    for (let offset = 0; offset < retainedFiles.length && !clipped; offset += 32) {
      signal.throwIfAborted();
      const batch = await Promise.all(retainedFiles.slice(offset, offset + 32).map(async rel => {
        if (rel.split('/').some(isPrivate)) return undefined;
        // rg may return file links: do not let the inventory grant link reads.
        try { return (await fs.lstat(path.join(root, rel))).isFile() ? { path: rel, isDirectory: false } : undefined; }
        catch { return undefined; }
      }));
      for (const item of batch) if (item) retain(item);
    }
    if (!options.includeIgnored) files.items.sort();
    const hasEligibleDescendant = (directory: string): boolean => {
      const prefix = `${directory}/`;
      let low = 0, high = files.items.length;
      while (low < high) { const mid = (low + high) >>> 1; if (files.items[mid] < prefix) low = mid + 1; else high = mid; }
      return files.items[low]?.startsWith(prefix) ?? false;
    };
    const pending = [''];
    while (pending.length && output.length < pathLimit && !clipped) {
      signal.throwIfAborted();
      const relative = pending.pop()!;
      let entries;
      try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); } catch { continue; }
      for (const item of entries) {
        signal.throwIfAborted();
        if (!item.isDirectory() || SKIP_DIR_NAMES.has(item.name) || isPrivate(item.name) || (!options.includeHidden && item.name.startsWith('.'))) continue;
        const rel = relative ? `${relative}/${item.name}` : item.name;
        if (excludeDirs.some(p => rel === p || rel.startsWith(`${p}/`))) continue;
        // With ignore rules enabled, only expose proven eligible directory ancestors.
        if (!options.includeIgnored && !hasEligibleDescendant(rel)) continue;
        if (!pathQuery || scoreFuzzyPath(rel, pathQuery) >= 0) retain({ path: rel, isDirectory: true });
        pending.push(rel);
        if (output.length >= pathLimit || clipped) break;
      }
    }
    return { items: output, truncated: clipped || files.truncated || retainedFiles.length < files.items.length || pending.length > 0, timedOut: files.timedOut, cancelled: files.cancelled };
  }
}
