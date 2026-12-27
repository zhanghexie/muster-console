import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sqliteFilePath } from '../sqliteFilePath';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import type { DelegateState, DelegateStep, DelegateIssue } from '../../shared/delegation';
import type { DelegateTaskInput } from './delegate';
import { delegateDigest, type DelegatePrincipal, type DelegateRequest } from './delegateIdentity';

export type DelegateRecord = DelegatePrincipal & {
  queueId: string;
  workspaceId: string;
  creationKey: string;
  previousQueueId?: string;
  replacementRequestId?: string;
  fingerprint: string;
  reservedId: string;
  queueRevision: number;
  state: DelegateState;
  step: DelegateStep;
  attempts: number;
  enqueuedAt: number;
  at: number;
  issue?: DelegateIssue;
  sessionId?: string;
  registrationHash?: string;
};

type QueueUpdate = Pick<DelegateRecord, 'state' | 'step'> & { keepPosition?: boolean } &
  Partial<Pick<DelegateRecord, 'sessionId' | 'issue' | 'attempts' | 'replacementRequestId' | 'registrationHash'>>;

export function canReplaceDelegation(row: DelegateRecord): boolean {
  return ['cancelled', 'failed', 'blocked'].includes(row.state) && !row.replacementRequestId && !row.sessionId &&
    (row.step === 'waiting' || row.step === 'claimed') && row.issue !== 'resource_unknown' &&
    row.issue !== 'delivery_unknown' && row.issue !== 'workspace_removed';
}
type FileMeta = { id: string; mimeType: string; name?: string; size: number; digest: string };
interface QueueSnapshot {
  version: 1;
  binding: string;
  input: DelegateTaskInput;
  files: FileMeta[];
}

const week = 7 * 24 * 60 * 60 * 1000;

/** Explicitly enumerate what may cross a process lifetime. Do not serialize host objects or launch environments. */
function snapshot(input: DelegateTaskInput, binding: string): { payload: string; files: Buffer[] } {
  const kept: DelegateTaskInput = { isolate: input.isolate, task: input.task };
  for (const key of ['extensionMeta', 'desktopUserInstruction', 'previousQueueId', 'target', 'inherit', 'acpPresetId',
    'capturedRoute', 'routingCallerSessionId', 'reservedSessionId', 'cliLaunchOptions', 'creationKey', 'force', 'runtime',
    'workspaceId', 'rootId', 'cwd', 'capturedSource', 'name', 'parentSessionId', 'characterId', 'notifyOrchestrator',
    'configurePermissions', 'guiMode', 'nativeConfig', 'piModeId', 'model', 'thinking', 'modelParameters', 'repoSet',
    'isolationGroups', 'defaultIsolationGroup', 'capturedIsolationSources', 'skipCharacterSelection', 'skipConcurrencyQueue'] as const) {
    if (input[key] !== undefined) Object.assign(kept, { [key]: input[key] });
  }
  const files: Buffer[] = [];
  let remaining = 256 * 1024 * 1024;
  const metadata = (input.attachments ?? []).map(attachment => {
    if (attachment.sourcePath || typeof attachment.data !== 'string' || files.length >= 32 ||
        Buffer.byteLength(attachment.data, 'base64') > remaining) {
      throw new Error('The queued attachment needs a bounded byte snapshot. Reattach it and submit the task again.');
    }
    const bytes = Buffer.from(attachment.data, 'base64');
    if (bytes.toString('base64') !== attachment.data) throw new Error('Invalid queued attachment. Reattach it and submit the task again.');
    remaining -= bytes.length;
    files.push(bytes);
    return { id: attachment.id, mimeType: attachment.mimeType, name: attachment.name, size: bytes.length, digest: delegateDigest(bytes) };
  });
  const payload = JSON.stringify({ version: 1, input: kept, files: metadata, binding } satisfies QueueSnapshot, (key, value) => {
    if (/^(?:authorization|accessToken|token|secret|password|apiKey|credentials|environment|env|statusToken|__proto__|constructor)$/i.test(key)) {
      throw new Error('Unsupported credential or environment in queued task. Choose a saved launch profile.');
    }
    return value;
  });
  if (Buffer.byteLength(payload) > 4 * 1024 * 1024) throw new Error('Task is too large to queue safely. Attach large documents separately.');
  return { payload, files };
}

function checksum(row: DelegateRecord, payload: string): string {
  return delegateDigest(JSON.stringify([row.queueId, row.workspaceId, row.creationKey, row.fingerprint, row.reservedId,
    row.owner, row.callerSessionId, row.schedulerSessionId, row.remote, row.remoteScope, payload]));
}

/** Private tables share the event-log file, never the public event sequence or its pruning horizon. */
export class DelegateStore {
  private readonly db: DatabaseSync;

  constructor(userDataDir: string) {
    mkdirSync(userDataDir, { recursive: true });
    this.db = new DatabaseSync(sqliteFilePath(userDataStorage(userDataDir).file('event-log')));
    try {
      this.db.exec(`PRAGMA busy_timeout=500; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS delegate_queue (
          queue_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, creation_key TEXT NOT NULL, position INTEGER NOT NULL,
          revision INTEGER NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL,
          receipt TEXT NOT NULL, payload TEXT, checksum TEXT, byte_count INTEGER NOT NULL,
          UNIQUE (workspace_id, creation_key)
        );
        CREATE INDEX IF NOT EXISTS delegate_queue_pending ON delegate_queue(state, workspace_id, position);
        CREATE INDEX IF NOT EXISTS delegate_queue_cleanup ON delegate_queue(updated_at);
        CREATE TABLE IF NOT EXISTS delegate_queue_files (
          queue_id TEXT NOT NULL, ordinal INTEGER NOT NULL, bytes BLOB NOT NULL,
          PRIMARY KEY(queue_id, ordinal)
        );`);
      this.prune();
    } catch (error) { this.db.close(); throw error; }
  }

  close(): void { this.db.close(); }

  private transaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private prune(): void {
    this.db.prepare("DELETE FROM delegate_queue WHERE updated_at < ? AND state IN ('handedOff','cancelled','failed')")
      .run(Date.now() - week);
  }

  private parse(row: Record<string, unknown> | undefined): DelegateRecord | undefined {
    if (!row) return;
    const receipt: DelegateRecord = JSON.parse(String(row.receipt));
    if (!receipt || row.queue_id !== receipt.queueId || row.workspace_id !== receipt.workspaceId ||
        row.creation_key !== receipt.creationKey || row.revision !== receipt.queueRevision || row.state !== receipt.state ||
        !['scheduler', 'worker', 'desktop', 'host'].includes(receipt.owner) || !receipt.reservedId ||
        !['waiting', 'claimed', 'creating', 'registered', 'gui', 'pty'].includes(receipt.step) ||
        !Number.isSafeInteger(receipt.attempts)) throw new Error('Invalid delegation receipt.');
    return receipt;
  }

  get(queueId: string): DelegateRecord | undefined {
    return this.parse(this.db.prepare('SELECT queue_id, workspace_id, creation_key, revision, state, receipt FROM delegate_queue WHERE queue_id=?').get(queueId));
  }

  find(workspaceId: string, creationKey: string): DelegateRecord | undefined {
    return this.parse(this.db.prepare('SELECT queue_id, workspace_id, creation_key, revision, state, receipt FROM delegate_queue WHERE workspace_id=? AND creation_key=?')
      .get(workspaceId, creationKey));
  }

  pending(): DelegateRecord[] {
    const rows = this.db.prepare(`SELECT queue_id, workspace_id, creation_key, revision, state, receipt FROM delegate_queue
      WHERE state IN ('queued','launching','blocked','failed') ORDER BY position`).all();
    const result: DelegateRecord[] = [];
    for (const row of rows) {
      try { result.push(this.parse(row)!); }
      catch (error) {
        // Keep the original row quarantined so its creation key cannot be reused.
        console.error('[delegate-queue] invalid receipt, manual reconciliation required', row.queue_id, error);
      }
    }
    return result;
  }

  admit(workspaceId: string, input: DelegateTaskInput, request: DelegateRequest, binding: string): DelegateRecord {
    if (!input.creationKey || input.workspaceId !== workspaceId) throw new Error('Delegation identity missing.');
    const now = Date.now();
    const row: DelegateRecord = { queueId: randomUUID(), workspaceId, creationKey: input.creationKey, ...request.principal,
      fingerprint: request.fingerprint, previousQueueId: input.previousQueueId, reservedId: input.reservedSessionId ?? randomUUID(),
      queueRevision: 1, state: 'queued', step: 'waiting', attempts: 0, enqueuedAt: now, at: now };
    const { payload, files } = snapshot(input, binding);
    const size = files.reduce((sum, item) => sum + item.length, Buffer.byteLength(payload));
    return this.transaction(() => {
      this.prune();
      const pending = this.db.prepare(`SELECT count(*) AS n, coalesce(sum(byte_count),0) AS bytes
        FROM delegate_queue WHERE state IN ('queued','launching','blocked','failed')`).get()!;
      if (Number(pending.n) >= 1024 || Number(pending.bytes) + size > 1024 ** 3) throw new Error('The delegation queue is full. Cancel a pending request or wait for a Worker slot.');
      this.db.prepare(`INSERT INTO delegate_queue(queue_id, workspace_id, creation_key, position, revision, state, updated_at, receipt, payload, checksum, byte_count)
        VALUES(?,?,?,(SELECT coalesce(max(position),0)+1 FROM delegate_queue),1,'queued',?,?,?,?,?)`)
        .run(row.queueId, workspaceId, row.creationKey, row.at, JSON.stringify(row), payload, checksum(row, payload), size);
      const insert = this.db.prepare('INSERT INTO delegate_queue_files(queue_id,ordinal,bytes) VALUES (?,?,?)');
      files.forEach((file, index) => insert.run(row.queueId, index, file));
      if (row.previousQueueId) this.linkReplacement(row.previousQueueId, workspaceId, row.creationKey);
      return row;
    });
  }

  /** Boot only needs source references. Load the attachment blobs when the item reaches the front. */
  restore(row: DelegateRecord, withFiles: boolean): QueueSnapshot {
    const stored = this.db.prepare('SELECT payload,checksum FROM delegate_queue WHERE queue_id=? AND revision=?')
      .get(row.queueId, row.queueRevision);
    if (!stored || typeof stored.payload !== 'string' || stored.checksum !== checksum(row, stored.payload)) {
      throw new Error('Queued task snapshot unavailable.');
    }
    const data = JSON.parse(stored.payload) as QueueSnapshot;
    if (data.version !== 1 || data.input?.workspaceId !== row.workspaceId || data.input.creationKey !== row.creationKey ||
        !data.input.capturedSource || typeof data.input.task !== 'string' || typeof data.input.isolate !== 'boolean' ||
        !Array.isArray(data.files) || !data.binding) throw new Error('Invalid queued task snapshot.');
    if (withFiles && data.files.length) {
      const read = this.db.prepare('SELECT bytes FROM delegate_queue_files WHERE queue_id=? AND ordinal=?');
      data.input.attachments = data.files.map(({ id, mimeType, size, name, digest }, index) => {
        const bytes = read.get(row.queueId, index)?.bytes;
        if (!(bytes instanceof Uint8Array) || bytes.length !== size || delegateDigest(bytes) !== digest)
          throw new Error('Queued attachment unavailable.');
        return { id, mimeType, name, size, data: Buffer.from(bytes).toString('base64') };
      });
    }
    return data;
  }

  /** One compare-and-set per irreversible boundary. Only a committed revision is exposed to the runner. */
  update(row: DelegateRecord, update: QueueUpdate): DelegateRecord {
    return this.transaction(() => this.applyUpdate(row, update));
  }

  linkDirectReplacement(queueId: string, workspaceId: string, requestId: string): void {
    this.transaction(() => this.linkReplacement(queueId, workspaceId, requestId));
  }

  private linkReplacement(queueId: string, workspaceId: string, requestId: string): void {
    const old = this.get(queueId);
    if (!old || old.workspaceId !== workspaceId || !canReplaceDelegation(old)) {
      throw new Error('The original delegation is no longer eligible for replacement.');
    }
    this.applyUpdate(old, { state: 'cancelled', issue: old.issue, step: old.step, replacementRequestId: requestId });
  }

  private applyUpdate(row: DelegateRecord, update: QueueUpdate): DelegateRecord {
    const { keepPosition, ...fields } = update;
    const next = { ...row, issue: undefined, ...fields, queueRevision: row.queueRevision + 1, at: Date.now() };
    const terminal = next.state !== 'queued' && next.state !== 'launching';
    const result = this.db.prepare(`UPDATE delegate_queue SET revision=?,state=?,updated_at=?,receipt=?
        ${next.state === 'queued' && !keepPosition ? ',position=(SELECT coalesce(max(position),0)+1 FROM delegate_queue)' : ''}
        ${terminal ? ',payload=NULL,checksum=NULL,byte_count=0' : ''}
        WHERE queue_id=? AND revision=? AND state=?`)
        .run(next.queueRevision, next.state, next.at, JSON.stringify(next), row.queueId, row.queueRevision, row.state);
    if (!result.changes) throw new Error('Delegation revision changed. Refresh the queue before retrying.');
    if (terminal) this.db.prepare('DELETE FROM delegate_queue_files WHERE queue_id=?').run(row.queueId);
    return next;
  }
}
