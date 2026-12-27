import type { SessionMeta } from '../../shared/types';

const PAGE_SIZE = 256;
type Group = { rows: Map<string, SessionMeta>; ordered?: string[]; dirty: Set<string> };
export type DeliveryPageRequest = { remoteScope?: string; after?: string; waiting?: readonly string[]; selected?: readonly string[] };

function deliveryScope(row: SessionMeta): string | undefined {
  const origin = row.workerDelivery?.origin;
  if (!row.workspaceId || !origin?.schedulerSessionId || row.hidden ||
      row.retainedWorktreeOnly || row.expertFriend || row.parentSessionId) return;
  if (origin.remote ? !origin.remoteScope || !/^[a-f0-9]{64}$/.test(origin.remoteScope) : origin.remoteScope !== undefined) return;
  return JSON.stringify([row.workspaceId, origin.schedulerSessionId, origin.remoteScope]);
}

/** References to existing rows only. No projection, path resolution or mailbox reads. */
export class SchedulerDeliveryIndex {
  private readonly groups = new Map<string, Group>();
  private readonly scopeById = new Map<string, string>();
  private roster?: SessionMeta[];
  private size = 0;

  change(row: SessionMeta, dirty = true): void {
    const scope = deliveryScope(row);
    const prev = this.scopeById.get(row.id);
    if (prev && prev !== scope) {
      const old = this.groups.get(prev)!;
      old.rows.delete(row.id);
      old.dirty.delete(row.id);
      old.ordered = undefined;
      if (!old.rows.size) this.groups.delete(prev);
      this.scopeById.delete(row.id);
    }
    if (!scope) return;
    let group = this.groups.get(scope);
    if (!group) this.groups.set(scope, group = { rows: new Map(), dirty: new Set() });
    if (!group.rows.has(row.id)) group.ordered = undefined;
    group.rows.set(row.id, row);
    this.scopeById.set(row.id, scope);
    if (dirty) group.dirty.add(row.id);
  }

  /** Registry operations append to the roster or replace it on deletion/reload. */
  sync(roster: SessionMeta[]): void {
    if (this.roster !== roster || roster.length < this.size) {
      this.roster = roster;
      this.size = 0;
      this.groups.clear();
      this.scopeById.clear();
    }
    while (this.size < roster.length) this.change(roster[this.size++]!, false);
  }

  page(roster: SessionMeta[], workspaceId: string, branch: string,
    { remoteScope, after, waiting = [], selected: reread }: DeliveryPageRequest = {}): { rows: readonly SessionMeta[]; after?: string } {
    this.sync(roster);
    const scope = JSON.stringify([workspaceId, branch, remoteScope]);
    const group = this.groups.get(scope);
    if (!group) return { rows: [] };
    const selected = new Map<string, SessionMeta>();
    const add = (id: string) => {
      if (!reread) group.dirty.delete(id);
      const row = group.rows.get(id);
      if (row && deliveryScope(row) === scope) selected.set(id, row);
    };
    // Confirmation is an exact lookup. It never consumes the next turn's dirty IDs.
    if (reread) {
      for (const id of reread) add(id);
      return { rows: [...selected.values()] };
    }
    for (const id of group.dirty) {
      if (selected.size >= PAGE_SIZE / 4) break;
      add(id);
    }
    for (const id of waiting) {
      if (selected.size >= PAGE_SIZE / 2) break;
      add(id);
    }
    // Always leave room to advance the stable cursor, even under continuous changes.
    const ids = group.ordered ??= [...group.rows.keys()].sort();
    let lo = 0;
    if (after) {
      let hi = ids.length;
      while (lo < hi) {
        const mid = (hi + lo) >>> 1;
        if (ids[mid]! <= after) lo = mid + 1; else hi = mid;
      }
    }
    const stop = Math.min(ids.length, lo + PAGE_SIZE);
    while (lo < stop && selected.size < PAGE_SIZE) add(ids[lo++]!);
    return { rows: [...selected.values()], after: lo < ids.length ? ids[lo - 1] : undefined };
  }
}
