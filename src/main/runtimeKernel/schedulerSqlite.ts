import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { sqliteFilePath } from '../sqliteFilePath';
import { applySchedulerDisplayEdit, type SchedulerDisplayEdit } from './schedulerDisplayEdit';
import { userDataStorage } from './storageRootResolver';
import { resolveChatHistoryBounds } from '../../shared/chatHistory';
import {
  isLegacyMailboxReply, isSchedulerBackgroundMessage, projectSchedulerForegroundMessage,
  schedulerConversationMessage, schedulerHistoryMessage, schedulerStoredMessage, type SchedulerHistoryScope
} from '../../shared/schedulerForeground';
import type { ArchivedToolCallSummary, ChatDisplayPart, ChatMessage, ToolCallRecord } from '../../shared/types';

export interface SchedulerHarnessCheckpoint {
  key: string;
  token?: string;
  assistantId?: string;
  handoverId?: string;
  /** Hash of the scheduler guidance confirmed in this native conversation. */
  promptDigest?: string;
}

export type SchedulerSqliteSnapshot = {
  display: ChatMessage[];
  api: unknown[];
  piSessionFile?: string;
  fork?: { parentSessionId: string; atSeq: number; uptoMessageId: string };
};

type StoredMessage = {
  id: string;
  ordinal: number;
  role: 'user' | 'assistant';
  created_at: number;
  finished_at: number | null;
  archived: number;
  meta_json: string;
};

type StoredPart = {
  ordinal: number;
  kind: 'text' | 'thinking' | 'tool';
  text: string | null;
  tool_id: string | null;
};

type StoredTool = {
  tool_id: string;
  ordinal: number;
  name: string;
  arguments: string | null;
  input_json: string | null;
  result: string | null;
  status: ToolCallRecord['status'];
  preview_path: string | null;
  patch: string | null;
  started_at: number | null;
  finished_at: number | null;
};

// This predicate matches projectSchedulerForegroundMessage. A partial index
// keeps rank/count queries on message ordinals, including pre-marker databases.
const FOREGROUND = `(
  NOT (
    json_type(meta_json, '$.schedulerBackground') IS 'true' OR json_type(meta_json, '$.host') IS 'true'
    OR json_extract(meta_json, '$.steering') IS 'host'
    OR coalesce(json_extract(meta_json, '$.hostEvent') IN ('pending','consumed'), 0)
    OR (role='user' AND coalesce(json_extract(meta_json, '$.source') IN ('scheduler','agent'), 0))
  ) OR (role='assistant' AND (json_type(meta_json, '$.userQuestion') IS 'object' OR json_type(meta_json, '$.plan') IS 'object'))
)`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS scheduler_requirement (
    ref TEXT PRIMARY KEY,
    definition TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS scheduler_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS scheduler_message (
    id TEXT PRIMARY KEY,
    ordinal INTEGER NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    meta_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE IF NOT EXISTS scheduler_part (
    message_id TEXT NOT NULL REFERENCES scheduler_message(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('text', 'thinking', 'tool')),
    text TEXT,
    tool_id TEXT,
    PRIMARY KEY (message_id, ordinal)
  );
  CREATE TABLE IF NOT EXISTS scheduler_tool (
    message_id TEXT NOT NULL REFERENCES scheduler_message(id) ON DELETE CASCADE,
    tool_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    name TEXT NOT NULL,
    arguments TEXT,
    input_json TEXT,
    result TEXT,
    status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error', 'cancelled')),
    preview_path TEXT,
    patch TEXT,
    started_at INTEGER,
    finished_at INTEGER,
    PRIMARY KEY (message_id, tool_id)
  );
  CREATE INDEX IF NOT EXISTS scheduler_message_ordinal ON scheduler_message(ordinal);
  CREATE INDEX IF NOT EXISTS scheduler_foreground_ordinal ON scheduler_message(ordinal) WHERE ${FOREGROUND};
  CREATE INDEX IF NOT EXISTS scheduler_legacy_part ON scheduler_part(message_id) WHERE kind!='text';
  CREATE INDEX IF NOT EXISTS scheduler_tool_message_ordinal ON scheduler_tool(message_id, ordinal);
  INSERT OR IGNORE INTO scheduler_meta(key, value) VALUES
    ('api_json', '[]'), ('revision', '0');
`;

const json = (value: unknown): string => {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Invalid scheduler SQLite value');
  return encoded;
};

export function schedulerSqlitePath(rootDir: string, sessionId: string): string {
  return userDataStorage(rootDir).scopedPath('session', 'scheduler-sessions', sessionId, id => `${id}.sqlite`);
}

function messageMeta(message: ChatMessage): string {
  const {
    id: _id,
    role: _role,
    content: _content,
    createdAt: _createdAt,
    finishedAt: _finishedAt,
    parts: _parts,
    toolCalls: _toolCalls,
    thinking: _thinking,
    archived: _archived,
    archivedTools: _archivedTools,
    ...meta
  } = message;
  return json(meta);
}

function archivedToolSummaries(tools: readonly StoredTool[]): ArchivedToolCallSummary[] {
  return tools.map(tool => ({ id: tool.tool_id, name: tool.name, status: tool.status }));
}

function toToolCall(tool: StoredTool): ToolCallRecord {
  const value: ToolCallRecord = {
    id: tool.tool_id,
    name: tool.name,
    arguments: tool.arguments ?? '',
    status: tool.status
  };
  if (tool.input_json) value.input = JSON.parse(tool.input_json) as Record<string, unknown>;
  if (tool.result !== null) value.result = tool.result;
  if (tool.preview_path !== null) value.previewPath = tool.preview_path;
  if (tool.patch !== null) value.patch = tool.patch;
  return value;
}

function restoreMessage(row: StoredMessage, parts: StoredPart[], tools: StoredTool[],
  meta = JSON.parse(row.meta_json) as Omit<ChatMessage, 'id' | 'role' | 'content' | 'createdAt'>): ChatMessage {
  const message: ChatMessage = {
    ...meta,
    id: row.id,
    role: row.role,
    content: '',
    createdAt: row.created_at,
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at })
  };
  if (row.archived) {
    for (const part of parts) if (part.kind === 'text') message.content += part.text ?? '';
    message.archived = true;
    if (typeof meta.archiveSummary === 'string' && meta.archiveSummary) message.archiveSummary = meta.archiveSummary;
    message.archivedTools = archivedToolSummaries(tools);
    return message;
  }
  const restoredParts: ChatDisplayPart[] = [];
  const byId = tools.length ? new Map(tools.map(tool => [tool.tool_id, tool])) : undefined;
  let thinking = '';
  for (const part of parts) {
    if (part.kind === 'tool') {
      const tool = part.tool_id === null ? undefined : byId?.get(part.tool_id);
      if (tool) restoredParts.push({ kind: 'tool', toolCall: toToolCall(tool) });
    } else if (part.text !== null) {
      if (part.kind === 'text') message.content += part.text;
      else thinking += part.text;
      restoredParts.push({ kind: part.kind, text: part.text });
    }
  }
  if (restoredParts.length) message.parts = restoredParts;
  if (tools.length) message.toolCalls = tools.sort((a, b) => a.ordinal - b.ordinal).map(toToolCall);
  if (thinking) message.thinking = thinking;
  return message;
}

export class SchedulerSqliteStore {
  readonly file: string;
  private readonly db: DatabaseSync;
  private closed = false;
  // Reuse only the fixed statements in the per-token transaction.
  private readRevision?: StatementSync;
  private updateRevision?: StatementSync;
  private readTail?: StatementSync;
  private extendText?: StatementSync;
  private insertText?: StatementSync;

  constructor(rootDir: string, readonly sessionId: string) {
    this.file = schedulerSqlitePath(rootDir, sessionId);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(sqliteFilePath(this.file));
    try { this.initialize(); }
    catch (error) { this.db.close(); throw error; }
  }

  private initialize(): void {
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    this.db.exec(SCHEMA);
    if (Number(this.db.prepare('PRAGMA user_version').get()?.user_version) < 2) {
      this.transaction(() => {
        // Only old dedicated mailbox wakes and their immediate successors need
        // inspection. No message parts or tool bodies are opened or rewritten.
        this.markMailboxReplies(0);
        this.db.exec('PRAGMA user_version=2');
      });
    }
  }

  private markMailboxReplies(from: number): void {
    const pairs = this.db.prepare(`SELECT wake.id AS wake_id, wake.meta_json AS wake_meta,
      reply.id AS reply_id, reply.meta_json AS reply_meta FROM scheduler_message wake
      JOIN scheduler_message reply ON reply.ordinal=wake.ordinal+1 AND reply.role='assistant'
      WHERE wake.id GLOB 'mailbox-wake-*' AND wake.role='user' AND wake.ordinal>=?`).all(from);
    const mark = this.db.prepare("UPDATE scheduler_message SET meta_json=json_set(meta_json,'$.schedulerBackground',json('true')) WHERE id=?");
    for (const pair of pairs) {
      const wake = { ...JSON.parse(String(pair.wake_meta)), id: pair.wake_id, role: 'user' };
      const reply = { ...JSON.parse(String(pair.reply_meta)), id: pair.reply_id, role: 'assistant' };
      if (reply.schedulerBackground !== true && isLegacyMailboxReply(reply, wake)) mark.run(pair.reply_id);
    }
  }

  hasMessage(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM scheduler_message WHERE id=?').get(id);
  }

  /** Branch-private definitions, never included in transcript projections, search, forks or revisions. */
  putRequirement(ref: string, definition: string): void {
    this.db.prepare('INSERT OR IGNORE INTO scheduler_requirement(ref,definition) VALUES(?,?)').run(ref, definition);
    if (this.requirement(ref) !== definition) throw new Error('Conflicting delivery requirement identity');
  }

  requirement(ref: string): string | undefined {
    return (this.db.prepare('SELECT definition FROM scheduler_requirement WHERE ref=?').get(ref) as
      { definition: string } | undefined)?.definition;
  }

  deliverySource(id: string): ChatMessage | undefined {
    const row = this.db.prepare(`SELECT * FROM scheduler_message WHERE id=? AND role='user' AND archived=0 AND ${FOREGROUND}`)
      .get(id) as StoredMessage | undefined;
    return row && this.readMessages([row], false)[0];
  }

  message(id: string): ChatMessage | undefined {
    const row = this.db.prepare('SELECT * FROM scheduler_message WHERE id=?').get(id) as StoredMessage | undefined;
    return row && this.readMessages([row], false)[0];
  }

  get hasData(): boolean {
    if (this.db.prepare('SELECT 1 FROM scheduler_message LIMIT 1').get()) return true;
    const row = this.db.prepare("SELECT key,value FROM scheduler_meta WHERE key IN ('api_json','pi_session_file','fork_json')").all() as Array<{ key: string; value: string | null }>;
    return row.some(item => item.key !== 'api_json' ? !!item.value : !!item.value && item.value !== '[]');
  }

  get revision(): number {
    const value = (this.readRevision ??= this.db.prepare("SELECT value FROM scheduler_meta WHERE key='revision'")).get() as { value?: string } | undefined;
    const revision = Number(value?.value ?? 0);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid scheduler SQLite revision');
    return revision;
  }

  /** Legacy writers only advance revision, so their changes also invalidate a
   * cold cursor. Appends and metadata writes leave every existing rank intact. */
  get historyEditRevision(): number {
    const row = this.db.prepare(`SELECT CAST(value AS INTEGER) - COALESCE(
      (SELECT CAST(value AS INTEGER) FROM scheduler_meta WHERE key='prefix_preserving_writes'), 0
    ) AS revision FROM scheduler_meta WHERE key='revision'`).get();
    return Number(row!.revision);
  }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch (rollback) { throw new AggregateError([error, rollback], 'Scheduler SQLite rollback failed'); }
      throw error;
    }
  }

  private bumpRevision(preservesHistoryPrefix = false): number {
    const next = this.revision + 1;
    (this.updateRevision ??= this.db.prepare("UPDATE scheduler_meta SET value=? WHERE key='revision'")).run(String(next));
    if (preservesHistoryPrefix) {
      this.db.prepare(`INSERT INTO scheduler_meta(key,value) VALUES('prefix_preserving_writes','1')
        ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1`).run();
    }
    return next;
  }

  private insertMessage(message: ChatMessage, index?: number): boolean {
    const existing = this.db.prepare('SELECT ordinal FROM scheduler_message WHERE id=?').get(message.id) as { ordinal: number } | undefined;
    let ordinal = existing?.ordinal;
    let appended = false;
    if (ordinal === undefined) {
      if (index !== undefined) {
        ordinal = Math.min(this.lastOrdinal + 1, Math.max(0, Math.trunc(index) || 0));
        const shifted = this.db.prepare('UPDATE scheduler_message SET ordinal=-ordinal-1 WHERE ordinal>=?').run(ordinal);
        appended = shifted.changes === 0;
        if (!appended) this.db.prepare('UPDATE scheduler_message SET ordinal=-ordinal WHERE ordinal<0').run();
      } else {
        const row = this.db.prepare('SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM scheduler_message').get() as { ordinal: number };
        ordinal = row.ordinal;
        appended = true;
      }
    }
    this.putMessage(message, ordinal);
    return appended;
  }

  private putMessage(message: ChatMessage, ordinal: number): void {
    this.db.prepare(`INSERT INTO scheduler_message(id,ordinal,role,created_at,finished_at,archived,meta_json)
      VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET ordinal=excluded.ordinal,role=excluded.role,
      created_at=excluded.created_at,finished_at=excluded.finished_at,archived=excluded.archived,
      meta_json=excluded.meta_json`)
      .run(message.id, ordinal, message.role, message.createdAt, message.finishedAt ?? null,
        0, messageMeta(message));
    this.replaceTextParts(message);
  }

  private replaceTextParts(message: ChatMessage): void {
    this.db.prepare('DELETE FROM scheduler_part WHERE message_id=?').run(message.id);
    this.db.prepare('DELETE FROM scheduler_tool WHERE message_id=?').run(message.id);
    const insert = this.db.prepare("INSERT INTO scheduler_part(message_id,ordinal,kind,text) VALUES(?,?,'text',?)");
    const text = message.parts?.flatMap(part => part.kind === 'text' ? [part.text] : []);
    if (text?.length) text.forEach((part, index) => insert.run(message.id, index, part));
    else if (message.content) insert.run(message.id, 0, message.content);
  }

  writeMessage(message: ChatMessage, index?: number): number {
    return this.transaction(() => {
      const appended = this.insertMessage(message, index);
      return this.bumpRevision(appended);
    });
  }

  /** Apply the same order as the live bucket, reading only IDs in the
   * affected suffix. Negative ordinals free occupied slots before a swap.
   * No intermediate order or partial body can escape the transaction. */
  writeEdit(edit: SchedulerDisplayEdit): number {
    return this.transaction(() => {
      const ordinalOf = this.db.prepare('SELECT ordinal FROM scheduler_message WHERE id=?');
      const removed = new Set(edit.removeIds);
      const updates = new Map<string, ChatMessage>();
      let start = this.lastOrdinal + 1;
      for (const id of [...removed, ...(edit.moveToTail ?? [])]) {
        const row = ordinalOf.get(id);
        if (row) start = Math.min(start, Number(row.ordinal));
      }
      const fixed = new Map<string, number>();
      for (const { message, index } of edit.upsert ?? []) {
        updates.set(message.id, schedulerStoredMessage(message));
        const row = ordinalOf.get(message.id);
        if (row && !removed.has(message.id)) fixed.set(message.id, Number(row.ordinal));
        else if (index !== undefined) start = Math.min(start, Math.max(0, Math.trunc(index) || 0));
      }

      // An update before the first structural change cannot move any row.
      for (const [id, ordinal] of fixed) {
        if (ordinal < start) this.putMessage(updates.get(id)!, ordinal);
      }
      const suffix = this.db.prepare('SELECT id,ordinal FROM scheduler_message WHERE ordinal>=? ORDER BY ordinal')
        .all(start) as Array<{ id: string; ordinal: number }>;
      const next = applySchedulerDisplayEdit<{ id: string }>(suffix, {
        ...edit,
        upsert: edit.upsert?.filter(({ message }) => (fixed.get(message.id) ?? start) >= start)
          .map(({ message, index }) => ({ message, index: index === undefined ? undefined : index - start }))
      });
      const drop = this.db.prepare('DELETE FROM scheduler_message WHERE id=?');
      for (const id of removed) drop.run(id);
      const positions = new Map(suffix.map(row => [row.id, row.ordinal]));
      const park = this.db.prepare('UPDATE scheduler_message SET ordinal=-ordinal-1 WHERE id=?');
      const move = this.db.prepare('UPDATE scheduler_message SET ordinal=? WHERE id=?');
      for (const [i, row] of next.entries()) {
        if (positions.has(row.id) && positions.get(row.id) !== start + i) park.run(row.id);
      }
      for (const [i, row] of next.entries()) {
        const message = updates.get(row.id);
        if (message) this.putMessage(message, start + i);
        else if (positions.get(row.id) !== start + i) move.run(start + i, row.id);
      }
      // A removal may make a reply adjacent to a legacy wake. Include the
      // predecessor of the edited range even when no wake was edited.
      for (const ordinal of fixed.values()) start = Math.min(start, ordinal);
      this.markMailboxReplies(Math.max(0, start - 1));
      return this.bumpRevision();
    });
  }

  writeDelta(id: string, token: string, extend: boolean): number {
    return this.transaction(() => {
      const tail = (this.readTail ??= this.db.prepare(
        'SELECT ordinal,kind FROM scheduler_part WHERE message_id=? ORDER BY ordinal DESC LIMIT 1'
      )).get(id) as { ordinal: number; kind: string } | undefined;
      if (extend && tail?.kind === 'text') {
        (this.extendText ??= this.db.prepare(
          "UPDATE scheduler_part SET text=COALESCE(text,'') || ? WHERE message_id=? AND ordinal=?"
        )).run(token, id, tail.ordinal);
      } else {
        (this.insertText ??= this.db.prepare(
          "INSERT INTO scheduler_part(message_id,ordinal,kind,text) VALUES(?,?,'text',?)"
        )).run(id, (tail?.ordinal ?? -1) + 1, token);
      }
      return this.bumpRevision();
    });
  }

  replaceParts(message: ChatMessage): number {
    return this.transaction(() => {
      this.replaceTextParts(message);
      const result = this.db.prepare('UPDATE scheduler_message SET role=?,created_at=?,finished_at=?,archived=?,meta_json=? WHERE id=?')
        .run(message.role, message.createdAt, message.finishedAt ?? null, message.archived ? 1 : 0,
          messageMeta(message), message.id);
      if (result.changes !== 1) throw new Error('Scheduler message no longer exists');
      return this.bumpRevision();
    });
  }

  patchMessage(message: ChatMessage): number {
    return this.transaction(() => {
      this.db.prepare(`UPDATE scheduler_message SET role=?,created_at=?,finished_at=?,archived=?,meta_json=? WHERE id=?`)
        .run(message.role, message.createdAt, message.finishedAt ?? null, message.archived ? 1 : 0,
          messageMeta(message), message.id);
      return this.bumpRevision();
    });
  }

  writeMessages(messages: readonly ChatMessage[], api: readonly unknown[], piSessionFile?: string, fork?: SchedulerSqliteSnapshot['fork']): number {
    return this.transaction(() => {
      this.db.exec('DELETE FROM scheduler_message');
      if (!messages.length) this.db.exec('DELETE FROM scheduler_requirement');
      for (const [index, message] of messages.entries()) {
        this.insertMessage(isLegacyMailboxReply(message, messages[index - 1]) ? { ...message, schedulerBackground: true } : message);
      }
      this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('api_json',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(json(api));
      if (piSessionFile === undefined) this.db.prepare("DELETE FROM scheduler_meta WHERE key='pi_session_file'").run();
      else this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('pi_session_file',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(piSessionFile);
      if (fork === undefined) this.db.prepare("DELETE FROM scheduler_meta WHERE key='fork_json'").run();
      else this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('fork_json',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(json(fork));
      return this.bumpRevision();
    });
  }

  readHarnessCheckpoint(): SchedulerHarnessCheckpoint | undefined {
    const row = this.db.prepare("SELECT value FROM scheduler_meta WHERE key='harness_checkpoint'").get() as { value?: string } | undefined;
    if (!row?.value) return undefined;
    const value = JSON.parse(row.value) as SchedulerHarnessCheckpoint;
    const optionalFields = ['token', 'assistantId', 'handoverId', 'promptDigest'] as const;
    if (typeof value?.key !== 'string' || optionalFields.some(key => Object.hasOwn(value, key) && typeof value[key] !== 'string')) {
      throw new Error('Invalid scheduler Harness checkpoint');
    }
    return value;
  }

  writeHarnessCheckpoint(checkpoint: SchedulerHarnessCheckpoint | undefined): number {
    return this.transaction(() => {
      this.setHarnessCheckpoint(checkpoint);
      return this.bumpRevision(true);
    });
  }

  private setHarnessCheckpoint(checkpoint: SchedulerHarnessCheckpoint | undefined): void {
    if (checkpoint) this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('harness_checkpoint',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(json(checkpoint));
    else this.db.prepare("DELETE FROM scheduler_meta WHERE key='harness_checkpoint'").run();
  }

  writeMetadata(api: readonly unknown[], piSessionFile?: string, discardHarnessCheckpoint = false): number {
    return this.transaction(() => {
      this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('api_json',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(json(api));
      if (piSessionFile === undefined) this.db.prepare("DELETE FROM scheduler_meta WHERE key='pi_session_file'").run();
      else this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('pi_session_file',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(piSessionFile);
      if (discardHarnessCheckpoint) this.setHarnessCheckpoint(undefined);
      return this.bumpRevision(true);
    });
  }

  writeFork(fork: SchedulerSqliteSnapshot['fork']): number {
    return this.transaction(() => {
      this.db.prepare("INSERT INTO scheduler_meta(key,value) VALUES('fork_json',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(json(fork));
      return this.bumpRevision(true);
    });
  }

  archiveExpired(cutoff: number): { ids: string[]; revision: number | null } {
    const rows = this.db.prepare(`SELECT id,meta_json FROM scheduler_message
      WHERE id IN (SELECT message_id FROM scheduler_part WHERE kind!='text'
                   UNION SELECT message_id FROM scheduler_tool)
        AND role='assistant' AND archived=0 AND created_at<=? AND finished_at IS NOT NULL
      ORDER BY ordinal`).all(cutoff) as Array<{ id: string; meta_json: string }>;
    if (!rows.length) return { ids: [], revision: null };
    return this.transaction(() => {
      const toolRows = this.db.prepare('SELECT tool_id,name,status FROM scheduler_tool WHERE message_id=? ORDER BY ordinal');
      const textParts = this.db.prepare("SELECT text FROM scheduler_part WHERE message_id=? AND kind='text' ORDER BY ordinal");
      const update = this.db.prepare('UPDATE scheduler_message SET archived=1,meta_json=? WHERE id=?');
      const deleteParts = this.db.prepare('DELETE FROM scheduler_part WHERE message_id=?');
      const purgeTools = this.db.prepare(`UPDATE scheduler_tool SET arguments=NULL,input_json=NULL,result=NULL,preview_path=NULL,patch=NULL WHERE message_id=?`);
      const insertPart = this.db.prepare('INSERT INTO scheduler_part(message_id,ordinal,kind,text,tool_id) VALUES(?,?,?,?,?)');
      const ids: string[] = [];
      for (const row of rows) {
        const tools = toolRows.all(row.id) as Array<{ tool_id: string; name: string; status: ToolCallRecord['status'] }>;
        const content = (textParts.all(row.id) as Array<{ text: string | null }>).map(part => part.text ?? '').join('');
        const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
        if (!content.trim()) meta.archiveSummary = `已完成 ${tools.length} 个工具调用`;
        update.run(json(meta), row.id);
        deleteParts.run(row.id);
        if (content) insertPart.run(row.id, 0, 'text', content, null);
        purgeTools.run(row.id);
        ids.push(row.id);
      }
      return { ids, revision: this.bumpRevision() };
    });
  }

  snapshot(): SchedulerSqliteSnapshot {
    // Stream the ordered join. Common text-only databases need one cursor
    // instead of two additional SQLite calls per message. Legacy tools still
    // load by message, independently of the number of parts.
    const rows = this.db.prepare(`SELECT m.*,p.ordinal AS part_ordinal,p.kind,p.text,p.tool_id
      FROM scheduler_message m LEFT JOIN scheduler_part p ON p.message_id=m.id
      ORDER BY m.ordinal,p.ordinal`).iterate() as Iterable<StoredMessage & Omit<StoredPart, 'ordinal'> & { part_ordinal: number | null }>;
    const tools = this.db.prepare('SELECT 1 FROM scheduler_tool LIMIT 1').get()
      ? this.db.prepare('SELECT * FROM scheduler_tool WHERE message_id=? ORDER BY ordinal') : undefined;
    const display: ChatMessage[] = [];
    let current: StoredMessage | undefined;
    let parts: StoredPart[] = [];
    const finish = (row: StoredMessage) => {
      display.push(restoreMessage(row, parts, tools ? tools.all(row.id) as StoredTool[] : []));
      parts = [];
    };
    for (const row of rows) {
      if (current && row.ordinal !== current.ordinal) finish(current);
      current = row;
      if (row.part_ordinal !== null) parts.push({ ordinal: row.part_ordinal, kind: row.kind, text: row.text, tool_id: row.tool_id });
    }
    if (current) finish(current);
    const apiRow = this.db.prepare("SELECT value FROM scheduler_meta WHERE key='api_json'").get() as { value?: string } | undefined;
    const piRow = this.db.prepare("SELECT value FROM scheduler_meta WHERE key='pi_session_file'").get() as { value?: string } | undefined;
    const forkRow = this.db.prepare("SELECT value FROM scheduler_meta WHERE key='fork_json'").get() as { value?: string } | undefined;
    return {
      display,
      api: apiRow?.value ? JSON.parse(apiRow.value) as unknown[] : [],
      ...(piRow?.value ? { piSessionFile: piRow.value } : {}),
      ...(forkRow?.value ? { fork: JSON.parse(forkRow.value) as SchedulerSqliteSnapshot['fork'] } : {})
    };
  }

  metadata(): { piSessionFile?: string } {
    const row = this.db.prepare("SELECT value FROM scheduler_meta WHERE key='pi_session_file'").get() as { value?: string } | undefined;
    return row?.value ? { piSessionFile: row.value } : {};
  }

  get lastOrdinal(): number {
    return Number(this.db.prepare('SELECT COALESCE(MAX(ordinal),-1) AS last FROM scheduler_message').get()!.last);
  }

  get queuedConversationCount(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM scheduler_message
      WHERE role='user' AND json_type(meta_json, '$.queued') IS 'true' AND ${FOREGROUND}`).get();
    return Number(row?.count ?? 0);
  }

  foregroundSearchPage(after: number, through: number, limit: number) {
    const rows = this.db.prepare(`SELECT * FROM scheduler_message WHERE ${FOREGROUND} AND ordinal>? AND ordinal<=?
      ORDER BY ordinal LIMIT ?`).all(after, through, limit) as StoredMessage[];
    return { messages: this.readMessages(rows, true), lastOrdinal: rows.at(-1)?.ordinal };
  }

  page(before?: number, limit?: number, targetMessageId?: string, scope: SchedulerHistoryScope = 'foreground'): { messages: ChatMessage[]; before: number; total: number; hasEarlier: boolean } {
    const foreground = scope === 'foreground';
    const where = foreground ? FOREGROUND : '1';
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM scheduler_message WHERE ${where}`).get() as { n: number }).n);
    let target: number | undefined;
    if (targetMessageId) {
      const row = this.db.prepare(`SELECT ordinal FROM scheduler_message WHERE id=? AND ${where}`).get(targetMessageId) as { ordinal: number } | undefined;
      target = !row ? -1 : (this.db.prepare(`SELECT COUNT(*) AS n FROM scheduler_message WHERE ${where} AND ordinal<?`)
        .get(row.ordinal) as { n: number }).n;
    }
    const bounds = resolveChatHistoryBounds(total, before, limit, target);
    const fromEnd = total - bounds.end < bounds.start;
    const rows = this.db.prepare(`SELECT * FROM scheduler_message WHERE ${where} ORDER BY ordinal ${fromEnd ? 'DESC' : 'ASC'} LIMIT ? OFFSET ?`)
      .all(bounds.end - bounds.start, fromEnd ? total - bounds.end : bounds.start) as StoredMessage[];
    if (fromEnd) rows.reverse();
    return { messages: this.readMessages(rows, foreground), before: bounds.start, total, hasEarlier: bounds.start > 0 };
  }

  private readMessages(rows: StoredMessage[], foreground: boolean): ChatMessage[] {
    const partStmt = this.db.prepare('SELECT ordinal,kind,text,tool_id FROM scheduler_part WHERE message_id=? ORDER BY ordinal');
    const toolStmt = this.db.prepare('SELECT tool_id,ordinal,name,arguments,input_json,result,status,preview_path,patch,started_at,finished_at FROM scheduler_tool WHERE message_id=? ORDER BY ordinal');
    return rows.map(row => {
      const meta = JSON.parse(row.meta_json) as ChatMessage;
      if (foreground && isSchedulerBackgroundMessage({ ...meta, id: row.id, role: row.role })) {
        const card = projectSchedulerForegroundMessage(restoreMessage(row, [], [], meta));
        if (!card) throw new Error('Scheduler foreground index returned an internal message');
        return card;
      }
      const message = restoreMessage(row, partStmt.all(row.id) as StoredPart[], toolStmt.all(row.id) as StoredTool[], meta);
      return foreground ? schedulerConversationMessage(message) : schedulerHistoryMessage(message);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
    finally { this.db.close(); }
  }
}
