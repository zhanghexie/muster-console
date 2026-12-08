import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { writeTextAtomicSync } from '../atomicJson';
import type { ChatMessage } from '../../shared/types';
import { sanitizeRestoredAskQuestions } from '../../shared/orchestratorAskQuestion';
import { cloneOrchestratorForkMessage } from '../../shared/orchestratorFork';
import { schedulerConversationMessage } from '../../shared/schedulerForeground';
import { STALE_TURN_MS } from '../../shared/chatStaleTurn';
import { safeScopedKey, userDataStorage } from './storageRootResolver';
import { SchedulerSqliteStore, schedulerSqlitePath, type SchedulerSqliteSnapshot, type SchedulerHarnessCheckpoint } from './schedulerSqlite';
import type { SearchCursor } from '../chatHistorySearch';
import { CHAT_HISTORY_PAGE_SIZE } from '../../shared/chatHistory';
import type { SessionLogFactory } from './sessionManager';

export type SchedulerSessionSnapshot = SchedulerSqliteSnapshot;

export type SchedulerDisplayEdit = {
  upsert?: Array<{ message: ChatMessage; index?: number }>;
  removeIds?: string[];
  moveToTail?: string[];
};

/** Structural commands carry changed messages/IDs, never historical bodies. */
export function applySchedulerDisplayEdit(display: ChatMessage[], edit: SchedulerDisplayEdit): ChatMessage[] {
  const removed = new Set(edit.removeIds ?? []);
  const moved = new Set(edit.moveToTail ?? []);
  let next = removed.size ? display.filter(message => !removed.has(message.id)) : [...display];
  const indexes = new Map(next.map((message, index) => [message.id, index]));
  for (const { message, index } of edit.upsert ?? []) {
    const existing = indexes.get(message.id);
    if (existing !== undefined) next[existing] = message;
    else {
      next.splice(index === undefined ? next.length : Math.max(0, Math.min(index, next.length)), 0, message);
      indexes.clear(); next.forEach((item, slot) => indexes.set(item.id, slot));
    }
  }
  if (moved.size) {
    const byId = new Map(next.filter(message => moved.has(message.id)).map(message => [message.id, message]));
    next = [...next.filter(message => !moved.has(message.id)), ...[...moved].flatMap(id => byId.has(id) ? [byId.get(id)!] : [])];
  }
  return next;
}

function messageMetaKey(message: ChatMessage): string {
  const { parts: _parts, ...meta } = message;
  return JSON.stringify(meta);
}

function messagePartsChanged(previous: ChatMessage, next: ChatMessage): boolean {
  if (previous.content !== next.content || previous.thinking || previous.toolCalls?.length || previous.archivedTools?.length) return true;
  const parts = (message: ChatMessage) => message.parts?.length ? message.parts
    : message.content ? [{ kind: 'text' as const, text: message.content }] : [];
  const left = parts(previous), right = parts(next);
  if (left.length !== right.length) return true;
  return left.some((part, index) => {
    const other = right[index];
    return !other || part.kind !== 'text' || other.kind !== 'text' || part.text !== other.text;
  });
}

function schedulerPointerPath(rootDir: string, workspaceId: string): string {
  return userDataStorage(rootDir).scopedPath('workspace', 'scheduler-sessions', workspaceId || 'default', id => `${schedulerSessionId(id)}.active.json`);
}

export function schedulerSessionId(workspaceId: string): string {
  const safe = safeScopedKey(workspaceId || 'default', 80);
  return `workspace-${safe}`;
}

/** A malformed active reference must never silently reopen the pre-fork branch. */
export function resolveSchedulerSessionId(rootDir: string, workspaceId: string): string {
  const base = schedulerSessionId(workspaceId);
  let raw: string;
  let fd: number;
  try { fd = fs.openSync(schedulerPointerPath(rootDir, workspaceId), 'r'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return base; throw error; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 1 || size > 1024) throw new Error('Invalid scheduler active session pointer size');
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = fs.readSync(fd, bytes, offset, size - offset, offset);
      if (!count) throw new Error('Truncated scheduler active session pointer');
      offset += count;
    }
    raw = bytes.toString('utf8');
  } finally { fs.closeSync(fd); }
  const pointer = JSON.parse(raw) as { version?: number; workspaceId?: string; sessionId?: string };
  if (pointer.version !== 1 || pointer.workspaceId !== workspaceId || typeof pointer.sessionId !== 'string' ||
      !pointer.sessionId.startsWith(`${base}-fork-`) || !/^[a-zA-Z0-9_-]+$/.test(pointer.sessionId)) {
    throw new Error('Invalid scheduler active session pointer');
  }
  if (!fs.existsSync(schedulerSqlitePath(rootDir, pointer.sessionId))) throw new Error('Scheduler active session database is missing');
  return pointer.sessionId;
}

/** Scheduler-facing current-state adapter. SQLite is the sole durable display store. */
export class SchedulerSessionAdapter {
  readonly sessionId: string;
  private readonly store: SchedulerSqliteStore;
  private state: SchedulerSessionSnapshot;
  private readonly loadedFromStore: boolean;
  private forkSourceRevisionValue: number;

  constructor(private readonly rootDir: string, private readonly workspaceId: string, initial: SchedulerSessionSnapshot, _factory?: SessionLogFactory, forkSessionId?: string) {
    this.sessionId = forkSessionId ?? resolveSchedulerSessionId(rootDir, workspaceId);
    this.store = new SchedulerSqliteStore(rootDir, this.sessionId);
    try {
      this.loadedFromStore = this.store.hasData;
      if (!this.loadedFromStore && (initial.display.length || initial.api.length || initial.piSessionFile)) {
        this.store.writeMessages(initial.display.map(schedulerConversationMessage), initial.api, initial.piSessionFile, initial.fork);
      }
      this.store.archiveExpired(Date.now() - STALE_TURN_MS);
      this.state = this.store.snapshot();
      this.forkSourceRevisionValue = this.store.revision;
    } catch (error) {
      this.store.close();
      throw error;
    }
  }

  get revision(): number { return this.store.revision; }
  get forkSourceRevision(): number { return this.forkSourceRevisionValue; }
  get hasPersistedEvents(): boolean { return this.loadedFromStore; }
  hasMessage(id: string): boolean { return this.state.display.some(message => message.id === id); }

  private archiveExpired(): void {
    const result = this.store.archiveExpired(Date.now() - STALE_TURN_MS);
    if (result.ids.length) this.state = this.store.snapshot();
  }

  private replaceState(next: SchedulerSessionSnapshot, forkSource = true): void {
    const normalized = structuredClone({ ...next, display: next.display.map(schedulerConversationMessage) });
    this.store.writeMessages(normalized.display, normalized.api, normalized.piSessionFile, normalized.fork);
    this.state = normalized;
    if (forkSource) this.forkSourceRevisionValue = this.store.revision;
    this.archiveExpired();
  }

  async prepareFork(messages: Iterable<ChatMessage>, piSessionFile: string, uptoMessageId?: string): Promise<SchedulerSessionAdapter> {
    await this.flush('fork-parent');
    const id = `${schedulerSessionId(this.workspaceId)}-fork-${randomUUID()}`;
    let child: SchedulerSessionAdapter | undefined;
    try {
      child = new SchedulerSessionAdapter(this.rootDir, this.workspaceId, { display: [], api: [] }, undefined, id);
      let count = 0;
      let lastId = '';
      for (const message of messages) {
        child.recordMessage(cloneOrchestratorForkMessage(message));
        lastId = message.id;
        if (++count % 256 === 0) await child.flush('fork-batch');
      }
      child.store.writeFork({ parentSessionId: this.sessionId, atSeq: this.revision, uptoMessageId: uptoMessageId ?? lastId });
      child.persistMetadata([], piSessionFile);
      await child.flush('fork-ready');
      return child;
    } catch (error) {
      if (child) await child.discardFork();
      else fs.rmSync(schedulerSqlitePath(this.rootDir, id), { force: true });
      throw error;
    }
  }

  publishFork(): void {
    if (!this.sessionId.startsWith(`${schedulerSessionId(this.workspaceId)}-fork-`)) throw new Error('Scheduler fork is not publishable');
    writeTextAtomicSync(schedulerPointerPath(this.rootDir, this.workspaceId), JSON.stringify({ version: 1, workspaceId: this.workspaceId, sessionId: this.sessionId }));
  }

  async discardFork(): Promise<void> {
    if (!this.sessionId.startsWith(`${schedulerSessionId(this.workspaceId)}-fork-`)) throw new Error('Cannot discard scheduler parent');
    if (resolveSchedulerSessionId(this.rootDir, this.workspaceId) === this.sessionId) throw new Error('Cannot discard active scheduler fork');
    this.store.close();
    const file = schedulerSqlitePath(this.rootDir, this.sessionId);
    for (const candidate of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(candidate, { force: true });
  }

  snapshot(): SchedulerSessionSnapshot { return structuredClone(this.state); }

  persist(next: SchedulerSessionSnapshot): void { this.replaceState(next); }

  getHarnessCheckpoint(): SchedulerHarnessCheckpoint | undefined { return this.store.readHarnessCheckpoint(); }

  setHarnessCheckpoint(value: SchedulerHarnessCheckpoint | undefined): void {
    this.store.writeHarnessCheckpoint(value);
  }

  persistMetadata(api: unknown[], piSessionFile?: string, discardHarnessCheckpoint = false): void {
    if (!discardHarnessCheckpoint && JSON.stringify(api) === JSON.stringify(this.state.api) && piSessionFile === this.state.piSessionFile) return;
    this.store.writeMetadata(api, piSessionFile, discardHarnessCheckpoint);
    this.state.api = structuredClone(api);
    this.state.piSessionFile = piSessionFile;
  }

  recordEdit(edit: SchedulerDisplayEdit): void {
    const update = edit.upsert?.length === 1 ? edit.upsert[0].message : undefined;
    if (update?.role === 'user' && update.queued && !edit.removeIds?.length && !edit.moveToTail?.length) {
      const index = this.state.display.findIndex(item => item.id === update.id && item.role === 'user' && item.queued);
      if (index >= 0) {
        // An existing queued row keeps its ordinal and cannot be a legacy
        // mailbox wake. Leave all other rows (including archived tools) alone.
        const message = structuredClone(update);
        this.archiveExpired();
        const revision = this.store.replaceParts(message);
        this.state.display[index] = message;
        this.forkSourceRevisionValue = revision;
        return;
      }
    }
    this.replaceState({ ...this.state, display: applySchedulerDisplayEdit(this.state.display, edit) });
  }

  recordMessage(message: ChatMessage, index?: number): void {
    const normalized = structuredClone(schedulerConversationMessage(message));
    const at = this.state.display.findIndex(item => item.id === normalized.id);
    const previous = at >= 0 ? this.state.display[at] : undefined;
    const partsChanged = previous ? messagePartsChanged(previous, normalized) : false;
    if (previous && !partsChanged && messageMetaKey(previous) === messageMetaKey(normalized)) return;
    if (at < 0) {
      const next = [...this.state.display];
      next.splice(index === undefined ? next.length : Math.max(0, Math.min(index, next.length)), 0, normalized);
      this.store.writeMessage(normalized, index);
      this.state = { ...this.state, display: next };
      this.forkSourceRevisionValue = this.store.revision;
    } else {
      if (partsChanged) this.store.replaceParts(normalized);
      else this.store.patchMessage(normalized);
      this.state.display[at] = normalized;
      if (partsChanged || previous!.local !== normalized.local ||
          JSON.stringify(previous!.displayItems) !== JSON.stringify(normalized.displayItems)) {
        this.forkSourceRevisionValue = this.store.revision;
      }
    }
    this.archiveExpired();
  }

  recordDisplayEvent(channel: string, raw: Record<string, unknown>, insertionIndex?: number): void {
    if (channel === 'agent:message') {
      const { workspaceId: _workspaceId, ...message } = raw;
      this.recordMessage(message as unknown as ChatMessage, insertionIndex);
      return;
    }
    if (channel === 'agent:done' && raw.message) {
      this.recordMessage(raw.message as ChatMessage);
      return;
    }
    if (channel === 'agent:token' && typeof raw.messageId === 'string' && typeof raw.token === 'string') {
      const index = this.state.display.findIndex(message => message.id === raw.messageId);
      if (index < 0) throw new Error(`Scheduler event targets unknown message: ${raw.messageId}`);
      const message = this.state.display[index]!;
      const token = raw.token;
      const parts = message.parts ?? [];
      const tail = parts.at(-1);
      const extend = tail?.kind === 'text' && (raw.partIndex === undefined || raw.partIndex === parts.length - 1);
      this.store.writeDelta(message.id, token, extend);
      if (extend) tail.text += token;
      else parts.push({ kind: 'text', text: token });
      message.parts = parts;
      message.content += token;
      this.forkSourceRevisionValue = this.store.revision;
    }
  }

  async flush(_reason: string): Promise<void> {
    this.archiveExpired();
  }

  checkpointSync(): void {
    this.archiveExpired();
  }

  close(): void { this.store.close(); }
}

export function sanitizeRestoredSchedulerMessages(messages: ChatMessage[]): ChatMessage[] {
  const restored = sanitizeRestoredAskQuestions(messages);
  return restored.some(message => message.turnChanges?.state === 'collecting')
    ? restored.map(message => message.turnChanges?.state === 'collecting' ? {
      ...message,
      turnChanges: {
        ...message.turnChanges,
        state: 'error' as const,
        warnings: [...message.turnChanges.warnings, '上次改动采集中断，没有可用的回退快照']
      }
    } : message)
    : restored;
}

export function loadSchedulerSessionSnapshot(rootDir: string, workspaceId: string): SchedulerSessionSnapshot | null {
  const adapter = new SchedulerSessionAdapter(rootDir, workspaceId, { display: [], api: [] });
  try { return adapter.hasPersistedEvents ? adapter.snapshot() : null; }
  finally { adapter.close(); }
}

export function loadSchedulerHistoryRange(rootDir: string, workspaceId: string, before?: number, limit?: number, targetMessageId?: string,
  _factory?: SessionLogFactory, scope: import('../../shared/schedulerForeground').SchedulerHistoryScope = 'foreground'): import('../../shared/chatSurface').ChatHistoryPage {
  const sessionId = resolveSchedulerSessionId(rootDir, workspaceId);
  const file = schedulerSqlitePath(rootDir, sessionId);
  if (!fs.existsSync(file)) return { messages: [], before: 0, total: 0, hasEarlier: false };
  const store = new SchedulerSqliteStore(rootDir, sessionId);
  try {
    store.archiveExpired(Date.now() - STALE_TURN_MS);
    const page = store.page(before, limit, targetMessageId, scope);
    return { ...page, messages: sanitizeRestoredSchedulerMessages(page.messages) };
  } finally { store.close(); }
}

export function loadSchedulerQueuedConversationCount(rootDir: string, workspaceId: string): number {
  const sessionId = resolveSchedulerSessionId(rootDir, workspaceId);
  if (!fs.existsSync(schedulerSqlitePath(rootDir, sessionId))) return 0;
  const store = new SchedulerSqliteStore(rootDir, sessionId);
  try { return store.queuedConversationCount; }
  finally { store.close(); }
}

/** Own one connection per cold search. Keep no read transaction across yields
 * so a concurrent writer or checkpoint never waits for this search to resume. */
export function openColdSchedulerSearch(rootDir: string, workspaceId: string): SearchCursor {
  const sessionId = resolveSchedulerSessionId(rootDir, workspaceId);
  if (!fs.existsSync(schedulerSqlitePath(rootDir, sessionId))) return { next: () => null };
  const store = new SchedulerSqliteStore(rootDir, sessionId);
  try {
    store.archiveExpired(Date.now() - STALE_TURN_MS);
    const revision = store.historyEditRevision;
    const through = store.lastOrdinal;
    let after = -1, visibleCount = 0;
    return {
      next() {
        const page = after < through ? store.foregroundSearchPage(after, through, CHAT_HISTORY_PAGE_SIZE) : undefined;
        if (resolveSchedulerSessionId(rootDir, workspaceId) !== sessionId || store.historyEditRevision !== revision) {
          throw new Error('Conversation changed during search; retry the search');
        }
        if (page?.lastOrdinal === undefined) return null;
        after = page.lastOrdinal;
        const before = visibleCount;
        visibleCount += page.messages.length;
        return { before, messages: sanitizeRestoredSchedulerMessages(page.messages) };
      },
      close: () => store.close()
    };
  } catch (error) {
    store.close();
    throw error;
  }
}

export function loadSchedulerSessionMetadata(rootDir: string, workspaceId: string, _factory?: SessionLogFactory): { piSessionFile?: string } {
  const sessionId = resolveSchedulerSessionId(rootDir, workspaceId);
  const file = schedulerSqlitePath(rootDir, sessionId);
  if (!fs.existsSync(file)) return {};
  const store = new SchedulerSqliteStore(rootDir, sessionId);
  try {
    return store.metadata();
  } finally { store.close(); }
}
