import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import { sqliteFilePath } from '../sqliteFilePath';
import { isOrchEventKind, ORCH_WAKE_DEFAULTS, type OrchEvent } from '../../shared/notifyQueue';

/** Internal delivery metadata. None of this is an event-log subscription payload. */
export type Alert = OrchEvent & {
  guard?: { key: string; basis: number };
  workflow?: { runId: string; trigger: string; askId?: string };
  phaseSince?: number;
  routeAttempt?: number;
  occurrence?: string;
};

export type AlertBatch = {
  key: string;
  events: Alert[];
  digest: OrchEvent[];
  text: string;
};

export type FiredGuard = { key: string; id: string; at: number; basis: number };

export function eventBatchKey(events: readonly OrchEvent[], digest: readonly OrchEvent[]): string {
  return 'event-batch:' + createHash('sha256').update(JSON.stringify([events, digest])).digest('hex');
}

/** A transient failure has no ongoing state to coalesce. Keep its own identity
 * without changing the semantic key observed by the subscription machinery. */
export function pendingAlertKey(event: Alert): string {
  if (event.kind === 'turn_error' || event.kind === 'session_event_write_failed' ||
      (event.kind === 'phase' && event.key.endsWith(':error'))) return JSON.stringify([event.key, event.id]);
  return event.key;
}

function validEvent(event: Alert, ws: string): boolean {
  return !!event && event.workspaceId === ws && isOrchEventKind(event.kind) && typeof event.id === 'string' &&
    typeof event.key === 'string' && Number.isFinite(event.ts) &&
    (event.sessionId === undefined || typeof event.sessionId === 'string') &&
    (event.guard === undefined || (event.guard?.key === event.key && Number.isFinite(event.guard.basis))) &&
    (event.occurrence === undefined || typeof event.occurrence === 'string') &&
    (event.detail === undefined || typeof event.detail === 'string') &&
    (event.sessionName === undefined || typeof event.sessionName === 'string');
}

/**
 * One writer per pump. A durable event moves from the pending table into a frozen
 * per-workspace batch in one transaction. Never hold SQLite over mailbox IO.
 * The public event cursor, 72 h retention and the wait store are independent.
 */
export class AlertOutbox {
  private readonly db: DatabaseSync;

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true });
    this.db = new DatabaseSync(sqliteFilePath(userDataStorage(userDataDir).file('event-log')));
    try {
      this.db.exec(`PRAGMA busy_timeout=100; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS orch_alert_pending (
          workspace_id TEXT NOT NULL, event_key TEXT NOT NULL, first_at INTEGER NOT NULL,
          last_at INTEGER NOT NULL, event_json TEXT NOT NULL, PRIMARY KEY(workspace_id,event_key)
        );
        CREATE INDEX IF NOT EXISTS orch_alert_order ON orch_alert_pending(workspace_id,first_at);
        CREATE INDEX IF NOT EXISTS orch_alert_latest ON orch_alert_pending(workspace_id,last_at);
        CREATE TABLE IF NOT EXISTS orch_alert_batch (
          workspace_id TEXT PRIMARY KEY, batch_key TEXT UNIQUE NOT NULL, batch_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS orch_alert_quarantine (
          workspace_id TEXT NOT NULL, source TEXT NOT NULL, item_key TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS orch_alert_guard (
          guard_key TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, event_id TEXT NOT NULL,
          fired_at INTEGER NOT NULL, basis INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS orch_alert_receipt (
          workspace_id TEXT NOT NULL, occurrence TEXT NOT NULL, stored_at INTEGER NOT NULL,
          PRIMARY KEY(workspace_id,occurrence)
        );
        CREATE INDEX IF NOT EXISTS orch_alert_expiry ON orch_alert_receipt(stored_at);`);
    } catch (error) { this.db.close(); throw error; }
  }

  close(): void { this.db.close(); }

  private write<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  /** Retain closed workspaces, but remove state for permanently deleted owners. */
  restore(owners: ReadonlySet<string>, now: number): { guards: FiredGuard[]; workspaces: string[] } {
    return this.write(() => {
      this.db.prepare('DELETE FROM orch_alert_receipt WHERE stored_at<?').run(now - 7 * 86_400_000);
      const active = new Set<string>();
      for (const table of ['orch_alert_pending', 'orch_alert_batch', 'orch_alert_guard', 'orch_alert_receipt', 'orch_alert_quarantine']) {
        for (const row of this.db.prepare('SELECT DISTINCT workspace_id AS ws FROM ' + table).all()) {
          const ws = String(row.ws);
          if (!owners.has(ws)) this.db.prepare('DELETE FROM ' + table + ' WHERE workspace_id=?').run(ws);
          else if (table === 'orch_alert_pending' || table === 'orch_alert_batch') active.add(ws);
        }
      }
      const guards = this.db.prepare('SELECT guard_key AS key,event_id AS id,fired_at AS at,basis FROM orch_alert_guard').all() as FiredGuard[];
      return { guards, workspaces: [...active] };
    });
  }

  /** A guard is never marked fired without accepting the corresponding wake. */
  accept(event: Alert, wake: boolean): void {
    const ws = event.workspaceId;
    this.write(() => {
      if (event.guard) {
        this.db.prepare(`INSERT INTO orch_alert_guard(guard_key,workspace_id,event_id,fired_at,basis)
          VALUES(?,?,?,?,?) ON CONFLICT(guard_key) DO UPDATE SET event_id=excluded.event_id,
          fired_at=excluded.fired_at,basis=excluded.basis`).run(event.guard.key, ws, event.id, event.ts, event.guard.basis);
      }
      if (!wake) return;
      if (event.occurrence && (
        this.db.prepare('SELECT 1 FROM orch_alert_receipt WHERE workspace_id=? AND occurrence=?').get(ws, event.occurrence) ||
        this.batch(ws)?.events.some(item => item.occurrence === event.occurrence)
      )) return;
      const key = pendingAlertKey(event);
      const prior = this.db.prepare('SELECT event_json FROM orch_alert_pending WHERE workspace_id=? AND event_key=?')
        .get(ws, key);
      if (prior && !event.guard) {
        const previous = this.readPending(ws, key, String(prior.event_json));
        if (previous && event.occurrence === previous.occurrence) event = { ...previous, ...event, id: previous.id };
      }
      this.db.prepare(`INSERT INTO orch_alert_pending(workspace_id,event_key,first_at,last_at,event_json)
        VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,event_key) DO UPDATE SET
          last_at=excluded.last_at,event_json=excluded.event_json`).run(ws, key, event.ts, event.ts, JSON.stringify(event));
    });
  }

  disarm(keys: readonly string[]): void {
    if (!keys.length) return;
    this.write(() => {
      const discard = this.db.prepare(`DELETE FROM orch_alert_pending WHERE event_key=? AND workspace_id=(
        SELECT workspace_id FROM orch_alert_guard WHERE guard_key=?)`);
      const reset = this.db.prepare('DELETE FROM orch_alert_guard WHERE guard_key=?');
      for (const key of keys) {
        discard.run(key, key);
        reset.run(key);
      }
    });
  }

  timing(ws: string): { firstAt: number; lastAt: number } | undefined {
    if (this.db.prepare('SELECT 1 FROM orch_alert_batch WHERE workspace_id=?').get(ws)) return { firstAt: 0, lastAt: 0 };
    const row = this.db.prepare(`SELECT min(first_at) AS firstAt,
      (SELECT max(last_at) FROM orch_alert_pending WHERE workspace_id=?) AS lastAt
      FROM orch_alert_pending WHERE workspace_id=?`).get(ws, ws);
    return row && row.firstAt != null ? { firstAt: Number(row.firstAt), lastAt: Number(row.lastAt) } : undefined;
  }

  /** Preserve damaged source rows for diagnosis without blocking an unrelated
   * workspace or the next valid page. Never print an alert body to diagnostics. */
  private quarantine(ws: string, source: 'pending' | 'batch', key: string, payload: string): void {
    const move = () => {
      const sql = source === 'pending'
        ? 'DELETE FROM orch_alert_pending WHERE workspace_id=? AND event_key=? AND event_json=?'
        : 'DELETE FROM orch_alert_batch WHERE workspace_id=? AND batch_key=? AND batch_json=?';
      if (!this.db.prepare(sql).run(ws, key, payload).changes) throw new Error('Alert changed during isolation');
      this.db.prepare('INSERT INTO orch_alert_quarantine(workspace_id,source,item_key,payload) VALUES(?,?,?,?)')
        .run(ws, source, key, payload);
    };
    if (this.db.isTransaction) move();
    else this.write(move);
    console.error('[orch-events] quarantined invalid orchestration alert', ws, source, key);
  }

  private readPending(ws: string, key: string, payload: string): Alert | undefined {
    try {
      const event = JSON.parse(payload) as Alert;
      if (validEvent(event, ws) && pendingAlertKey(event) === key) return event;
    } catch { /* isolate below */ }
    this.quarantine(ws, 'pending', key, payload);
  }

  pending(ws: string): Alert[] {
    const rows = this.db.prepare(`SELECT event_key,event_json FROM orch_alert_pending WHERE workspace_id=?
      ORDER BY first_at,rowid LIMIT ?`).all(ws, ORCH_WAKE_DEFAULTS.maxEvents);
    return rows.flatMap(row => this.readPending(ws, String(row.event_key), String(row.event_json)) ?? []);
  }

  batch(ws: string): AlertBatch | undefined {
    const row = this.db.prepare('SELECT batch_key,batch_json FROM orch_alert_batch WHERE workspace_id=?').get(ws);
    if (!row) return;
    try {
      const batch = JSON.parse(String(row.batch_json)) as AlertBatch;
      if (batch.key === row.batch_key && Array.isArray(batch.events) && batch.events.length &&
          Array.isArray(batch.digest) && typeof batch.text === 'string' && batch.text.trim() &&
          [...batch.events, ...batch.digest].every(event => validEvent(event, ws)) &&
          eventBatchKey(batch.events, batch.digest) === batch.key) return batch;
    } catch { /* isolate below */ }
    this.quarantine(ws, 'batch', String(row.batch_key), String(row.batch_json));
  }

  /** Keep the old batch intact until its absence in the mailbox is certain. */
  seal(ws: string, pending: readonly Alert[], next?: AlertBatch, replacing?: string): void {
    this.write(() => {
      const discard = this.db.prepare('DELETE FROM orch_alert_pending WHERE workspace_id=? AND event_key=?');
      for (const event of pending) discard.run(ws, pendingAlertKey(event));
      if (replacing) this.removeBatch(ws, replacing);
      if (next) this.db.prepare('INSERT INTO orch_alert_batch(workspace_id,batch_key,batch_json) VALUES(?,?,?)')
        .run(ws, next.key, JSON.stringify(next));
    });
  }

  private removeBatch(ws: string, key: string): void {
    const result = this.db.prepare('DELETE FROM orch_alert_batch WHERE workspace_id=? AND batch_key=?').run(ws, key);
    if (!result.changes) throw new Error('Orchestration batch changed before confirmation');
  }

  acknowledge(ws: string, batch: AlertBatch, now: number): void {
    this.write(() => {
      this.removeBatch(ws, batch.key);
      const received = this.db.prepare('INSERT OR REPLACE INTO orch_alert_receipt(workspace_id,occurrence,stored_at) VALUES(?,?,?)');
      for (const event of batch.events) if (event.occurrence) received.run(ws, event.occurrence, now);
    });
  }
}
