import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sqliteFilePath } from '../sqliteFilePath';
import { safeScopedKey, userDataStorage } from '../runtimeKernel/storageRootResolver';
import { coerceSourceAgentIdentity } from '../../shared/subagentCharacters';
import { isHostNotification } from '../../shared/hostNotification';
import {
  AGENT_MESSAGE_TEXT_MAX, AGENT_MESSAGE_PREVIEW_CHARS, agentMessageReplyToExists, appendAgentMessage,
  emptyAgentMessageLedger, isPendingInitialAssignment, markAgentMessagesRead, parseAgentMessageLedger,
  queryAgentMessageOutbox, type AgentMessageLedger, type AgentMessageLedgerEntry, type AgentMessageOutboxQuery,
  type AgentMessageOutboxResult, type AppendAgentMessageInput, type InitialAssignmentReceipt
} from '../../shared/agentMessage';

// Keep the partial index predicate identical in scans and targeted wake queries.
const PENDING_SQL = `json_extract(entry_json,'$.read') IS NOT 1
  AND json_extract(entry_json,'$.notifiedAt') IS NULL
  AND json_extract(entry_json,'$.wakePaused') IS NOT 1
  AND json_extract(entry_json,'$.initialAssignmentReceipt') IS NULL`;
const MAILBOX_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mailbox_delivery_stage (
    operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, draft TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mailbox_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS mailbox_message (
    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, entry_json TEXT NOT NULL, body_path TEXT
  );
  CREATE INDEX IF NOT EXISTS mailbox_recipient ON mailbox_message(json_extract(entry_json,'$.to'), sequence);
  CREATE INDEX IF NOT EXISTS mailbox_sender ON mailbox_message(json_extract(entry_json,'$.from'), sequence);
  CREATE INDEX IF NOT EXISTS mailbox_unread ON mailbox_message(json_extract(entry_json,'$.to'), sequence)
    WHERE json_extract(entry_json,'$.read') IS NOT 1;
  CREATE INDEX IF NOT EXISTS mailbox_pending ON mailbox_message(json_extract(entry_json,'$.to'), sequence) WHERE ${PENDING_SQL};
  CREATE INDEX IF NOT EXISTS mailbox_ask ON mailbox_message(json_extract(entry_json,'$.meta.askId'));
  CREATE TABLE IF NOT EXISTS mailbox_wake_failure (
    id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expired INTEGER NOT NULL DEFAULT 0,
    body_pending INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO mailbox_meta(key,value) VALUES ('schema','1'),('seq','0');
`;
export const AGENT_MESSAGES_DIR = 'agent-messages';
const USER_DATA_DIR_KEY = '__musterMessageStoreUserDataDir';
const writeChains = new Map<string, Promise<unknown>>();
const mailboxConnections = new Map<string, Opened>();
type AppendListener = (workspaceId: string, entry: AgentMessageLedgerEntry, body: string, inTranscript?: boolean) => void;
const appendListeners = new Set<AppendListener>();
const changeListeners = new Set<(workspaceId: string) => void>();
function globalStore(): Record<string, unknown> { return globalThis as unknown as Record<string, unknown>; }
export function setAgentMessagesUserDataDir(dir: string): void { globalStore()[USER_DATA_DIR_KEY] = path.resolve(dir); }
function userDataDir(): string { const value = globalStore()[USER_DATA_DIR_KEY]; if (typeof value !== 'string' || !value) throw new Error('[messageStore] userData 目录未注入（setAgentMessagesUserDataDir）'); return value; }
function workspaceFileKey(id: string): string { return safeScopedKey(id.trim() || 'default'); }
export function agentMessagesFilePath(workspaceId: string): string { return userDataStorage(userDataDir()).scopedPath('workspace', 'agent-messages', workspaceId.trim() || 'default', id => `${workspaceFileKey(id)}.sqlite`); }
/** Diagnostic-only legacy path. The SQLite store never reads it. */
export function legacyAgentMessagesFilePath(root: string): string { return path.join(root, '.muster', 'messages.json'); }
export function listAgentMessageWorkspaceIds(): string[] {
  try {
    const root = userDataStorage(userDataDir()).resolve('app', 'agent-messages');
    const known = new Map([...mailboxConnections.values()].map(item => [item.file, item.workspaceId]));
    return fs.readdirSync(root).filter(name => name.endsWith('.sqlite')).map(name => {
      const file = path.join(root, name);
      const cached = known.get(file);
      if (cached) return cached;
      try {
        const db = new DatabaseSync(sqliteFilePath(file));
        const value = (db.prepare("SELECT value FROM mailbox_meta WHERE key='workspace_id'").get() as { value?: string } | undefined)?.value;
        close(db);
        return value?.trim() || name.slice(0, -7);
      } catch { return name.slice(0, -7); }
    });
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
type Opened = { workspaceId: string; db: DatabaseSync; file: string; size: number; mtimeMs: number };
function openMailbox(workspaceId: string, create: boolean): Opened | undefined {
  const file = agentMessagesFilePath(workspaceId);
  const cached = mailboxConnections.get(file);
  if (cached) {
    try {
      const stat = fs.statSync(file);
      if (stat.size === cached.size && stat.mtimeMs === cached.mtimeMs) return cached;
      const header = Buffer.alloc(16);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
      if (header.toString('ascii') !== 'SQLite format 3\u0000') throw new Error('邮箱索引读取失败，已保留原文件：SQLite mailbox header is invalid');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try { cached.db.close(); } catch { /* already closed */ }
    mailboxConnections.delete(file);
  }
  if (!create && !fs.existsSync(file)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    if (fs.existsSync(file)) {
      const header = Buffer.alloc(16);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
      if (header.toString('ascii') !== 'SQLite format 3\u0000') throw new Error('SQLite mailbox header is invalid');
    }
    fs.mkdirSync(path.dirname(file), { recursive: true }); db = new DatabaseSync(sqliteFilePath(file));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;'); db.exec(MAILBOX_SCHEMA);
    const columns = db.prepare('PRAGMA table_info(mailbox_message)').all() as Array<{ name?: string }>;
    if (!columns.some(column => column.name === 'body_path')) throw new Error('邮箱 schema v1 不支持旧的内嵌正文列，请执行发布前 reset');
    db.prepare("INSERT OR IGNORE INTO mailbox_meta(key,value) VALUES ('workspace_id',?)").run(workspaceId);
    const pendingBodies = db.prepare(`SELECT failure.id FROM mailbox_wake_failure AS failure
      WHERE failure.expired=1 AND failure.body_pending=1
      AND NOT EXISTS (SELECT 1 FROM mailbox_message WHERE id=failure.id)`).all() as { id: string }[];
    removeExpiredMailBodies(db, workspaceId, pendingBodies.map(row => row.id));
    const stat = fs.statSync(file);
    const opened = { db, file, workspaceId, size: stat.size, mtimeMs: stat.mtimeMs }; mailboxConnections.set(file, opened); return opened;
  } catch (error) {
    if (db) close(db);
    throw new Error(`邮箱索引读取失败，已保留原文件：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
function close(db: DatabaseSync): void {
  const opened = [...mailboxConnections.values()].find(item => item.db === db);
  if (opened) {
    try { const stat = fs.statSync(opened.file); opened.size = stat.size; opened.mtimeMs = stat.mtimeMs; } catch { /* keep the connection for the next diagnostic */ }
    return;
  }
  try { db.close(); } catch { /* already closed */ }
}
function enqueue<T>(file: string, job: () => T): Promise<T> { const key = path.resolve(file), prev = writeChains.get(key) ?? Promise.resolve(); const next = prev.then(job, job); writeChains.set(key, next.catch(() => {})); return next; }
function tx<T>(db: DatabaseSync, job: () => T): T { db.exec('BEGIN IMMEDIATE'); try { const result = job(); db.exec('COMMIT'); return result; } catch (error) { try { db.exec('ROLLBACK'); } catch { /* preserve original */ } throw error; } }
function decode(raw: string): AgentMessageLedgerEntry { const parsed = parseAgentMessageLedger({ schemaVersion: 1, seq: 0, messages: [JSON.parse(raw)] }); if (!parsed.messages[0]) throw new Error('邮箱包含无效条目，需要修复原文件'); return parsed.messages[0]; }
function ledger(db: DatabaseSync): AgentMessageLedger {
  const seq = Number((db.prepare("SELECT value FROM mailbox_meta WHERE key='seq'").get() as { value?: string } | undefined)?.value ?? 0); if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('邮箱收件位置无效，需要修复原文件');
  const rows = db.prepare('SELECT sequence,entry_json FROM mailbox_message ORDER BY sequence').all() as Array<{ sequence: number; entry_json: string }>;
  const messages = rows.map(row => { const entry = decode(row.entry_json); if (entry.sequence !== row.sequence) throw new Error('邮箱收件位置无效，需要修复原文件'); return entry; });
  if (messages.some((m, i) => !Number.isSafeInteger(m.sequence) || m.sequence! <= (messages[i - 1]?.sequence ?? 0))) throw new Error('邮箱收件位置无效，需要修复原文件');
  return { schemaVersion: 1, seq: Math.max(seq, messages.at(-1)?.sequence ?? 0), messages };
}
export function readAgentMessageLedger(_root: string, workspaceId: string): AgentMessageLedger { const opened = openMailbox(workspaceId, false); if (!opened) return emptyAgentMessageLedger(); try { return ledger(opened.db); } catch (error) { throw new Error(`邮箱索引读取失败，已保留原文件：${error instanceof Error ? error.message : String(error)}`); } finally { close(opened.db); } }
export function mailboxEntries(workspaceId: string, query: {
  recipient?: string; sender?: string; askId?: string; pending?: boolean; unread?: boolean;
  deliveryScope?: string; deliveryRound?: number;
  after?: number;
}): AgentMessageLedgerEntry[] {
  const opened = openMailbox(workspaceId, false);
  if (!opened) return [];
  try {
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    if (query.recipient !== undefined) {
      const alias = query.recipient === `orchestrator:${workspaceId}`;
      conditions.push(`json_extract(entry_json,'$.to') IN (${alias ? '?,?' : '?'})`);
      values.push(query.recipient);
      if (alias) values.push('scheduler');
    }
    if (query.sender !== undefined) {
      conditions.push("json_extract(entry_json,'$.from')=?");
      values.push(query.sender);
    }
    if (query.askId !== undefined) {
      conditions.push("json_extract(entry_json,'$.meta.askId')=?");
      values.push(query.askId);
    }
    if (query.deliveryScope !== undefined) {
      conditions.push("json_extract(entry_json,'$.meta.deliveryScope')=?");
      values.push(query.deliveryScope);
    }
    if (query.deliveryRound !== undefined) {
      conditions.push("json_extract(entry_json,'$.meta.deliveryRound')=?");
      values.push(query.deliveryRound);
    }
    if (query.pending) conditions.push(PENDING_SQL);
    if (query.unread) conditions.push("json_extract(entry_json,'$.read') IS NOT 1");
    if (query.after !== undefined) {
      conditions.push("(sequence > ? OR json_extract(entry_json,'$.read') IS NOT 1)");
      values.push(query.after);
    }
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    const rows = opened.db.prepare('SELECT sequence,entry_json FROM mailbox_message' + where + ' ORDER BY sequence').all(...values);
    return rows.map(row => {
      const entry = decode(String(row.entry_json));
      if (entry.sequence !== row.sequence) throw new Error('邮箱收件位置无效，需要修复原文件');
      return entry;
    });
  } finally { close(opened.db); }
}

export function hasAgentMessageInStore(workspaceId: string, id: string): boolean {
  const opened = openMailbox(workspaceId, false);
  if (!opened) return false;
  try { return !!opened.db.prepare('SELECT 1 FROM mailbox_message WHERE id=?').get(id); }
  finally { close(opened.db); }
}
export function readAgentMessageEntry(workspaceId: string, id: string): AgentMessageLedgerEntry | undefined {
  const opened = openMailbox(workspaceId, false);
  if (!opened) return undefined;
  try {
    const row = opened.db.prepare('SELECT entry_json FROM mailbox_message WHERE id = ?').get(id) as { entry_json: string } | undefined;
    return row && decode(row.entry_json);
  } finally {
    close(opened.db);
  }
}
function emitChanged(workspaceId: string): void { for (const fn of changeListeners) { try { fn(workspaceId); } catch (error) { console.error('[messageStore] change listener failed', error); } } }
export function onAgentMessageAppended(fn: AppendListener): () => void { appendListeners.add(fn); return () => { appendListeners.delete(fn); }; }
export function onAgentMessagesChanged(fn: (workspaceId: string) => void): () => void { changeListeners.add(fn); return () => { changeListeners.delete(fn); }; }

/** A staged return is deliberately outside the mailbox ledger. Neither readers,
 * outbox pagination, nor an older wake scanner can consume it before activation. */
export function stageDeliveryMail(workspaceId: string, sessionId: string, operationId: string, draft: string): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const { db } = openMailbox(workspaceId, true)!;
    try {
      tx(db, () => {
        db.prepare('INSERT OR IGNORE INTO mailbox_delivery_stage(operation_id,session_id,draft) VALUES(?,?,?)')
          .run(operationId, sessionId, draft);
        const saved = db.prepare('SELECT draft FROM mailbox_delivery_stage WHERE operation_id=? AND session_id=?')
          .get(operationId, sessionId) as { draft: string } | undefined;
        if (saved?.draft !== draft) throw new Error('Conflicting delivery operation');
      });
    } finally { close(db); }
  });
}

export function stagedDeliveryMail(workspaceId: string, sessionId: string, operationId: string): string | undefined {
  const opened = openMailbox(workspaceId, false);
  if (!opened) return;
  try {
    return (opened.db.prepare('SELECT draft FROM mailbox_delivery_stage WHERE operation_id=? AND session_id=?')
      .get(operationId, sessionId) as { draft: string } | undefined)?.draft;
  } finally { close(opened.db); }
}

export function discardDeliveryMail(workspaceId: string, sessionId: string, operationId: string): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const opened = openMailbox(workspaceId, false);
    if (!opened) return;
    try {
      opened.db.prepare('DELETE FROM mailbox_delivery_stage WHERE operation_id=? AND session_id=?').run(operationId, sessionId);
    } finally { close(opened.db); }
  });
}

/** Remove only known terminal drafts, without loading their text or scanning the mailbox ledger. */
export function pruneDeliveryMail(workspaceId: string, discarded: (id: string, op: string) => boolean): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const opened = openMailbox(workspaceId, false);
    if (!opened) return;
    const { db } = opened;
    try {
      const items = db.prepare('SELECT session_id, operation_id FROM mailbox_delivery_stage').all() as
        { session_id: string; operation_id: string }[];
      const stale = items.filter(item => discarded(item.session_id, item.operation_id));
      if (stale.length) tx(db, () => {
        const drop = db.prepare('DELETE FROM mailbox_delivery_stage WHERE operation_id=? AND session_id=?');
        for (const item of stale) drop.run(item.operation_id, item.session_id);
      });
    } finally { close(db); }
  });
}
function updateEntry(db: DatabaseSync, id: string, update: (entry: AgentMessageLedgerEntry) => AgentMessageLedgerEntry): AgentMessageLedgerEntry | undefined { const row = db.prepare('SELECT entry_json FROM mailbox_message WHERE id=?').get(id) as { entry_json: string } | undefined; if (!row) return undefined; const next = update(decode(row.entry_json)); db.prepare('UPDATE mailbox_message SET entry_json=? WHERE id=?').run(JSON.stringify(next), id); return next; }
function messageBodyPath(workspaceId: string, messageId: string): string {
  const key = createHash('sha256').update(messageId, 'utf8').digest('hex');
  return path.join(userDataStorage(userDataDir()).scopedPath('workspace', 'agent-messages', workspaceId.trim() || 'default', id => `${workspaceFileKey(id)}-bodies`), `${key}.txt`);
}
export function agentMessageBodyPath(workspaceId: string, messageId: string): string { return messageBodyPath(workspaceId, messageId); }

function removeExpiredMailBodies(db: DatabaseSync, workspaceId: string, ids: readonly string[]): void {
  if (!ids.length) return;
  const complete = db.prepare('UPDATE mailbox_wake_failure SET body_pending=0 WHERE id=?');
  for (const id of ids) {
    try {
      fs.rmSync(messageBodyPath(workspaceId, id), { force: true });
      complete.run(id);
    } catch (error) {
      // Keep the cleanup marker for the next open, without retrying delivery.
      console.warn('[mailbox] 信件正文清理将在下次打开邮箱时重试', id, error);
    }
  }
}

function ensureImmutableBody(workspaceId: string, messageId: string, body: string): { file: string; created: boolean } {
  const file = messageBodyPath(workspaceId, messageId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      try {
        const bytes = Buffer.from(body, 'utf8');
        for (let offset = 0; offset < bytes.length;) {
          const count = fs.writeSync(fd, bytes, offset, bytes.length - offset, null);
          if (count <= 0) throw new Error('信件正文写入未完成');
          offset += count;
        }
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    } catch (error) {
      fs.rmSync(file, { force: true });
      throw error;
    }
    return { file, created: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (fs.readFileSync(file, 'utf8') !== body) throw new Error(`信件 ${messageId} 正文文件已存在但内容不同`);
    return { file, created: false };
  }
}
function bodyFor(workspaceId: string, db: DatabaseSync, entry: AgentMessageLedgerEntry): string {
  if (entry.bodyChars === undefined) return entry.text;
  const row = db.prepare('SELECT body_path FROM mailbox_message WHERE id=?').get(entry.id) as { body_path?: string | null } | undefined;
  const expected = path.basename(messageBodyPath(workspaceId, entry.id));
  if (row?.body_path !== expected) throw new Error(`信件 ${entry.id} 正文读取失败：正文索引不存在`);
  try {
    const body = fs.readFileSync(messageBodyPath(workspaceId, entry.id), 'utf8');
    if (body.length !== entry.bodyChars) throw new Error('正文长度与邮箱索引不一致');
    return body;
  }
  catch (error) { throw new Error(`信件 ${entry.id} 正文读取失败：${error instanceof Error ? error.message : String(error)}`); }
}
export class AgentMessageReplyToNotFound extends Error { constructor(replyTo: string) { super(`replyTo 引用的消息不存在：${replyTo}（host.mail.read 可查现有消息 id）`); this.name = 'AgentMessageReplyToNotFound'; } }
export function appendAgentMessageToStore(_root: string, workspaceId: string, input: AppendAgentMessageInput, options?: {
  validate?: () => void;
  replyValidated?: boolean;
  reuseInitialAssignment?: boolean;
  resumePaused?: boolean;
  attachToTranscript?: (entry: AgentMessageLedgerEntry, body: string) => boolean;
}): Promise<AgentMessageLedgerEntry> {
  const file = agentMessagesFilePath(workspaceId); return enqueue(file, () => { const opened = openMailbox(workspaceId, true)!; let createdBodyFile: string | undefined; try {
    let body: string | undefined; const result = tx(opened.db, () => { if (input.text.length > AGENT_MESSAGE_TEXT_MAX) throw new Error(`信件正文超过 ${AGENT_MESSAGE_TEXT_MAX} 字符，未保存`);
      options?.validate?.();
      const seq = Number((opened.db.prepare("SELECT value FROM mailbox_meta WHERE key='seq'").get() as { value?: string } | undefined)?.value ?? 0);
      if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('邮箱收件位置无效，需要修复原文件');
      const current = { schemaVersion: 1, seq, messages: [] } as AgentMessageLedger;
      const duplicateRow = input.id ? opened.db.prepare('SELECT entry_json FROM mailbox_message WHERE id=?').get(input.id) as { entry_json: string } | undefined : undefined;
      const duplicate = duplicateRow ? decode(duplicateRow.entry_json) : undefined;
      if (duplicate) {
        if (options?.reuseInitialAssignment && duplicate.meta?.initialAssignment && duplicate.to === input.to) return duplicate;
        const desired = appendAgentMessage(current, input).entry;
        if (duplicate.from !== input.from || duplicate.to !== input.to || duplicate.kind !== desired.kind ||
            duplicate.subject !== desired.subject || duplicate.replyTo !== input.replyTo ||
            JSON.stringify(duplicate.meta) !== JSON.stringify(desired.meta) || bodyFor(workspaceId, opened.db, duplicate) !== input.text)
          throw new Error('相同寄信标识对应不同内容，请使用新的标识');
        if (duplicate.wakePaused && options?.resumePaused && !duplicate.read && !duplicate.notifiedAt && !duplicate.wakeUncertain) {
          opened.db.prepare('DELETE FROM mailbox_wake_failure WHERE id=? AND expired=0').run(duplicate.id);
          return updateEntry(opened.db, duplicate.id, entry => {
            delete entry.wakePaused;
            delete entry.wakeError;
            return entry;
          })!;
        }
        return duplicate;
      }
      if (input.id && opened.db.prepare('SELECT 1 FROM mailbox_wake_failure WHERE id=? AND expired=1').get(input.id)) {
        throw new Error('信件因收信提醒重试耗尽已删除，重新寄信请使用新的标识');
      }
      if (input.replyTo?.trim() && !options?.replyValidated && !opened.db.prepare('SELECT 1 FROM mailbox_message WHERE id=?').get(input.replyTo)) throw new AgentMessageReplyToNotFound(input.replyTo);
      body = input.text; const { ledger: next, entry } = appendAgentMessage(current, input.receipt === 'stored' ? { ...input, text: input.text.slice(0, AGENT_MESSAGE_PREVIEW_CHARS), bodyChars: input.text.length } : input);
      const storedBody = input.receipt === 'stored' ? ensureImmutableBody(workspaceId, entry.id, body) : undefined;
      if (storedBody?.created) createdBodyFile = storedBody.file;
      opened.db.prepare('INSERT INTO mailbox_message(sequence,id,entry_json,body_path) VALUES(?,?,?,?)').run(entry.sequence ?? next.seq, entry.id, JSON.stringify(entry), storedBody ? path.basename(storedBody.file) : null); opened.db.prepare("UPDATE mailbox_meta SET value=? WHERE key='seq'").run(String(next.seq)); return entry; });
    if (body !== undefined) {
      emitChanged(workspaceId);
      let inTranscript: boolean | undefined;
      try { inTranscript = options?.attachToTranscript?.(result, body); }
      catch (error) { console.warn('[mailbox] sent transcript item failed:', error); }
      for (const fn of appendListeners) {
        try { fn(workspaceId, result, body, inTranscript); }
        catch (error) { console.error('[messageStore] append listener failed', error); }
      }
    }
    return result;
  } catch (error) { if (createdBodyFile) { try { fs.rmSync(createdBodyFile, { force: true }); } catch { /* preserve the transaction error */ } } throw error;
  } finally { close(opened.db); } });
}
export function readAgentMessageBody(_root: string, workspaceId: string, entry: AgentMessageLedgerEntry): string { const opened = openMailbox(workspaceId, false); if (!opened) throw new Error(`信件 ${entry.id} 正文读取失败：邮箱不存在`); try { return bodyFor(workspaceId, opened.db, entry); } catch (error) { throw new Error(`信件 ${entry.id} 正文读取失败：${error instanceof Error ? error.message : String(error)}`); } finally { close(opened.db); } }
export function reserveInitialAssignmentInStore(_root: string, workspaceId: string, recipient: string, id: string, reservation: InitialAssignmentReceipt): Promise<boolean> { const file = agentMessagesFilePath(workspaceId); return enqueue(file, () => { const opened = openMailbox(workspaceId, false); if (!opened) return false; try { return tx(opened.db, () => { const row = opened.db.prepare('SELECT entry_json FROM mailbox_message WHERE id=?').get(id) as { entry_json: string } | undefined; if (!row) return false; const current = decode(row.entry_json); if (current.to !== recipient || !isPendingInitialAssignment(current)) return false; updateEntry(opened.db, id, () => ({ ...current, initialAssignmentReceipt: reservation })); return true; }); } finally { close(opened.db); } }); }
export function settleInitialAssignmentInStore(_root: string, workspaceId: string, id: string, reservationId: string, deliveredAt?: number): Promise<void> { const file = agentMessagesFilePath(workspaceId); return enqueue(file, () => { const opened = openMailbox(workspaceId, false); if (!opened) return; try { tx(opened.db, () => { updateEntry(opened.db, id, message => { const receipt = message.initialAssignmentReceipt; if (!receipt || receipt.reservationId !== reservationId || receipt.deliveredAt !== undefined) return message; if (deliveredAt === undefined) { const next = { ...message }; delete next.initialAssignmentReceipt; return next; } const next = { ...message, initialAssignmentReceipt: { ...receipt, deliveredAt } }; delete next.wakeError; delete next.wakeDeferred; return next; }); }); } finally { close(opened.db); } }); }

/** Count explicit wake failures against each still-unread letter in the attempted batch. */
export function recordAgentMessageWakeFailureInStore(workspaceId: string, ids: readonly string[], error: string,
  maxAttempts: number): Promise<{ changed: boolean; paused: number }> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const opened = openMailbox(workspaceId, false);
    if (!opened) return { changed: false, paused: 0 };
    const { db } = opened;
    try {
      const errorText = error.slice(0, 500);
        const result = tx(db, () => {
        const select = db.prepare('SELECT entry_json FROM mailbox_message WHERE id=?');
        const setError = db.prepare('UPDATE mailbox_message SET entry_json=? WHERE id=?');
        const increment = db.prepare(`INSERT INTO mailbox_wake_failure(id,attempts) VALUES (?,1)
          ON CONFLICT(id) DO UPDATE SET attempts=attempts+1 RETURNING attempts`);
        let changed = false, paused = 0;
        for (const id of new Set(ids)) {
          const row = select.get(id) as { entry_json: string } | undefined;
          if (!row) continue;
          const message = decode(row.entry_json);
          if (message.receipt !== 'stored' || message.read || message.notifiedAt !== undefined || message.wakeUncertain ||
              message.wakePaused || message.deliveryMethod || message.initialAssignmentReceipt) continue;
          if (!message.meta?.initialAssignment && !message.meta?.interrupt && !message.interruption && !isHostNotification(message)) {
            const { attempts } = increment.get(id) as { attempts: number };
            if (attempts >= maxAttempts) {
              message.wakePaused = true;
              paused++;
            }
          }
          if (message.wakePaused || message.wakeError !== errorText || message.wakeDeferred) {
            message.wakeError = errorText;
            delete message.wakeDeferred;
            setError.run(JSON.stringify(message), id);
            changed = true;
          }
        }
        return { changed, paused };
      });
      if (result.paused) emitChanged(workspaceId);
      return result;
    } finally { close(db); }
  });
}

export function recordMailProcessing(workspaceId: string, originalId: string,
  receipt: import('../../shared/agentMessage').MailProcessingReceipt): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const opened = openMailbox(workspaceId, false);
    if (!opened) throw new Error('原信邮箱不可用');
    try {
      tx(opened.db, () => {
        const entry = updateEntry(opened.db, originalId, message => {
          // A later answer must not downgrade an explicit final handoff.
          if (message.processingReceipt?.kind === 'handoff' || message.processingReceipt?.kind === receipt.kind) return message;
          return { ...message, processingReceipt: receipt };
        });
        if (!entry) throw new Error('原信不存在');
      });
    } finally { close(opened.db); }
  });
}

export function updateAgentMessageWakeInStore(_root: string, workspaceId: string, ids: readonly string[],
  result: { notifiedAt?: number; error?: string; deferred?: string; atIdle?: true;
    interruption?: AgentMessageLedgerEntry['interruption']; deliveryMethod?: AgentMessageLedgerEntry['deliveryMethod']; uncertain?: boolean }): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    const opened = openMailbox(workspaceId, false);
    if (!opened) return;
    const { db } = opened;
    try {
      tx(db, () => {
        const clearFailure = result.notifiedAt === undefined ? undefined : db.prepare('DELETE FROM mailbox_wake_failure WHERE id=? AND expired=0');
        for (const id of new Set(ids)) {
          updateEntry(db, id, message => {
            const next = { ...message };
            if (result.interruption) next.interruption = result.interruption;
            if (result.deliveryMethod) next.deliveryMethod = result.deliveryMethod;
            if (result.uncertain === true) next.wakeUncertain = true;
            else if (result.uncertain === false || result.notifiedAt !== undefined) delete next.wakeUncertain;
            if (result.atIdle) next.wakeAtIdle = true;
            if (result.notifiedAt !== undefined) {
              next.notifiedAt = result.notifiedAt;
              delete next.wakePaused;
              delete next.wakeError;
              delete next.wakeDeferred;
              delete next.wakeAtIdle;
              clearFailure?.run(id);
            } else if (result.error) {
              next.wakeError = result.error.slice(0, 500);
              delete next.wakeDeferred;
            } else if (result.deferred && !message.read) {
              next.wakeDeferred = result.deferred.slice(0, 500);
              delete next.wakeError;
            }
            return next;
          });
        }
      });
    } finally { close(db); }
  });
}
export function persistAgentMessageSourceAgentInStore(_root: string, workspaceId: string, id: string, sourceAgent: import('../../shared/subagentCharacters').SourceAgentIdentity): Promise<void> { const file = agentMessagesFilePath(workspaceId); return enqueue(file, () => { const opened = openMailbox(workspaceId, false); if (!opened) return; try { const snapshot = coerceSourceAgentIdentity(sourceAgent); if (!snapshot) return; tx(opened.db, () => { updateEntry(opened.db, id, message => message.sourceAgent ? message : { ...message, sourceAgent: snapshot }); }); } finally { close(opened.db); } }); }
export function queryAgentMessageOutboxFromStore(root: string, workspaceId: string, query: AgentMessageOutboxQuery = {}): AgentMessageOutboxResult { return queryAgentMessageOutbox(readAgentMessageLedger(root, workspaceId), query); }
export function agentMessageReplyToExistsInStore(root: string, workspaceId: string, replyTo: string): boolean { return agentMessageReplyToExists(readAgentMessageLedger(root, workspaceId), replyTo); }
export function markAgentMessagesReadInStore(_root: string, workspaceId: string, ids: readonly string[], signal?: AbortSignal): Promise<void> {
  return enqueue(agentMessagesFilePath(workspaceId), () => {
    if (signal?.aborted) throw new Error('收信已取消，未写入已读回执');
    const opened = openMailbox(workspaceId, false);
    if (!opened) return;
    const { db } = opened;
    try {
      const changed = tx(db, () => {
        const wanted = new Set(ids.map(id => id.trim()).filter(Boolean));
        const select = db.prepare('SELECT entry_json FROM mailbox_message WHERE id=?');
        const messages = [...wanted].flatMap(id => {
          const row = select.get(id);
          return row ? [decode(String(row.entry_json))] : [];
        });
        if (messages.length < wanted.size) {
          const expired = db.prepare('SELECT 1 FROM mailbox_wake_failure WHERE id=? AND expired=1');
          if ([...wanted].some(id => expired.get(id))) throw new Error('信件已删除，请重新查询邮箱');
        }
        const unread = messages.filter(message => !message.read);
        const clearFailure = db.prepare('DELETE FROM mailbox_wake_failure WHERE id=? AND expired=0');
        for (const message of unread) {
          updateEntry(db, message.id, item => {
            delete item.wakePaused;
            return markAgentMessagesRead({ schemaVersion: 1, seq: 0, messages: [item] }, [item.id]).messages[0]!;
          });
          clearFailure.run(message.id);
        }
        return unread.length > 0;
      });
      if (changed) emitChanged(workspaceId);
    } finally { close(db); }
  });
}
export function resetMessageStoreChainsForTest(): void {
  writeChains.clear();
  for (const opened of mailboxConnections.values()) { try { opened.db.close(); } catch { /* already closed */ } }
  mailboxConnections.clear();
}
