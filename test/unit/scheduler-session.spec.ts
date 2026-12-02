import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadSchedulerHistoryRange,
  loadSchedulerSessionMetadata,
  loadSchedulerSessionSnapshot,
  SchedulerSessionAdapter,
  schedulerSessionId,
  type SchedulerSessionSnapshot
} from '../../src/main/runtimeKernel/schedulerSession';
import { schedulerSqlitePath } from '../../src/main/runtimeKernel/schedulerSqlite';
import { STALE_TURN_MS } from '../../src/shared/chatStaleTurn';
import { schedulerForegroundHistoryPage } from '../../src/shared/schedulerForeground';
import { pagedSearchCursor, searchHistoryBatches } from '../../src/main/chatHistorySearch';
import type { ChatMessage, ToolCallRecord } from '../../src/shared/types';

const roots: string[] = [];
const adapters: SchedulerSessionAdapter[] = [];

afterEach(() => {
  for (const adapter of adapters.splice(0)) adapter.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function root(): string {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-scheduler-sqlite-'));
  roots.push(value);
  return value;
}

function open(rootDir: string, workspaceId: string, initial: SchedulerSessionSnapshot): SchedulerSessionAdapter {
  const adapter = new SchedulerSessionAdapter(rootDir, workspaceId, initial);
  adapters.push(adapter);
  return adapter;
}

function message(id: string, content: string, createdAt = Date.now(), extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role: 'assistant', content, createdAt, ...extra };
}

function tool(id: string, result: string, status: ToolCallRecord['status'] = 'ok'): ToolCallRecord {
  return { id, name: 'sessions.list', arguments: '{"workspace":"demo"}', result, status };
}

describe('SchedulerSessionAdapter SQLite projection', () => {
  it('uses foreground ranks for hot and cold paging and search, retaining background evidence and only the human card', async () => {
    const dir = root(), ws = 'foreground', now = Date.now();
    const wake = message('mailbox-wake-' + 'a'.repeat(64), 'secret mail', now, { role: 'user', host: true });
    const history = [
      message('first', 'public first', now, { role: 'user' }), wake, message('legacy-reply', 'secret legacy reply'),
      message('digest', 'secret digest', now, { role: 'user', host: true, steering: 'host' }),
      message('ambiguous', 'public continuation'),
      message('new-background', 'secret orchestration', now, { schedulerBackground: true }),
      message('question', 'secret question context', now, { hostEvent: 'consumed', thinking: 'secret reasoning',
        toolCalls: [tool('private', 'secret evidence')], suggestedReplies: ['secret suggestion'],
        userQuestion: { questionId: 'q', questions: [], status: 'answered', anchorPartIndex: 8 } }),
      message('last', 'public last')
    ];
    const adapter = open(dir, ws, { display: history, api: [] });
    // Emulate a database created before assistant provenance or its partial index existed.
    const db = new DatabaseSync(schedulerSqlitePath(dir, adapter.sessionId));
    try {
      db.exec(`UPDATE scheduler_message SET meta_json=json_remove(meta_json,'$.schedulerBackground') WHERE id='legacy-reply';
        DROP INDEX scheduler_foreground_ordinal; PRAGMA user_version=1;`);
    } finally { db.close(); }
    const readers = [
      (before?: number, limit?: number, target?: string) => schedulerForegroundHistoryPage(history, before, limit, target),
      (before?: number, limit?: number, target?: string) => loadSchedulerHistoryRange(dir, ws, before, limit, target)
    ];
    for (const read of readers) {
      const tail = read(undefined, 2);
      expect(tail).toMatchObject({ before: 2, total: 4, hasEarlier: true });
      expect(tail.messages.map(m => m.id)).toEqual(['question', 'last']);
      expect(tail.messages[0]).toEqual({ id: 'question', role: 'assistant', createdAt: now, content: '',
        userQuestion: { questionId: 'q', questions: [], status: 'answered', anchorPartIndex: 0 } });
      expect(read(tail.before, 2).messages.map(m => m.id)).toEqual(['first', 'ambiguous']);
      expect(read(undefined, 1, 'legacy-reply').messages).toEqual([]);
      expect(read(undefined, 1, 'ambiguous')).toMatchObject({ before: 1, total: 4, messages: [{ id: 'ambiguous' }] });
      const search = (q: string) => searchHistoryBatches(() => pagedSearchCursor(read), q, { id: ws, name: ws }, () => true);
      expect((await search('secret')).hits).toEqual([]);
      expect((await search('public last')).hits).toMatchObject([{ messageId: 'last', messageIndex: 3 }]);
    }
    const raw = loadSchedulerHistoryRange(dir, ws, undefined, 20, undefined, undefined, 'all');
    expect(raw.total).toBe(history.length);
    expect(raw.messages.find(m => m.id === 'legacy-reply')).toMatchObject({ content: 'secret legacy reply', schedulerBackground: true });
    expect(raw.messages.find(m => m.id === 'question')).toMatchObject({ content: 'secret question context' });
    expect(raw.messages.find(m => m.id === 'question')).not.toHaveProperty('toolCalls');
    for (const differentWake of [
      { ...wake, queued: true }, { ...wake, steering: 'host' as const }, { ...wake, host: false },
      { ...wake, id: 'host-event-mixed-digest' }, { ...wake, id: 'mailbox-wake-invalid' }
    ]) {
      expect(schedulerForegroundHistoryPage([differentWake, message('human-reply', 'answer')], undefined, 1)
        .messages[0]?.id).toBe('human-reply');
    }
  });
  it('uses a readable stable-hash scheduler identity for lossy workspace IDs', () => {
    const slash = schedulerSessionId('a/b');
    expect(slash).toMatch(/^workspace-a-b~[a-f0-9]{16}$/);
    expect(slash).toBe(schedulerSessionId('a/b'));
    expect(slash).not.toBe(schedulerSessionId('a?b'));
    expect(schedulerSessionId('workspace-a')).toBe('workspace-workspace-a');
  });

  it('creates one SQLite database per scheduler session and no NDJSON log', () => {
    const dir = root();
    const first = open(dir, 'workspace-a', { display: [message('a', 'A')], api: [] });
    const second = open(dir, 'workspace-b', { display: [message('b', 'B')], api: [] });
    expect(fs.existsSync(schedulerSqlitePath(dir, first.sessionId))).toBe(true);
    expect(fs.existsSync(schedulerSqlitePath(dir, second.sessionId))).toBe(true);
    expect(fs.readdirSync(path.join(dir, 'scheduler-sessions')).some(name => name.endsWith('.ndjson'))).toBe(false);
    expect(first.snapshot().display[0]?.content).toBe('A');
    expect(second.snapshot().display[0]?.content).toBe('B');
  });

  it('persists only dialogue and remaps the question anchor around hidden live activity', () => {
    const dir = root();
    const toolCall = tool('tool-1', 'tool result', 'running');
    const assistant: ChatMessage = {
      ...message('live', 'before after', Date.now(), { thinking: 'reasoning', retryHint: 'retry trace' }),
      parts: [
        { kind: 'text', text: 'before ' },
        { kind: 'thinking', text: 'reasoning' },
        { kind: 'tool', toolCall },
        { kind: 'text', text: 'after' }
      ],
      toolCalls: [toolCall],
      userQuestion: { questionId: 'q', questions: [], status: 'answered', anchorPartIndex: 3 }
    };
    const adapter = open(dir, 'events', { display: [], api: [] });
    adapter.recordDisplayEvent('agent:message', { ...assistant, workspaceId: 'events' });
    const revision = adapter.revision;
    adapter.recordDisplayEvent('agent:thinking', { messageId: 'live', token: 'another thought' });
    adapter.recordDisplayEvent('agent:tool', { messageId: 'live', toolCall: tool('tool-1', 'another result') });
    expect(adapter.revision).toBe(revision);
    adapter.recordDisplayEvent('agent:done', { message: { ...assistant, finishedAt: Date.now() } });
    const db = new DatabaseSync(schedulerSqlitePath(dir, adapter.sessionId));
    try {
      const columns = db.prepare("SELECT name FROM pragma_table_info('scheduler_message') ORDER BY cid").all() as Array<{ name: string }>;
      expect(columns.map(column => column.name)).not.toContain('content');
      expect(Number((db.prepare('SELECT COUNT(*) AS n FROM scheduler_message').get() as { n: number }).n)).toBe(1);
      expect(Number((db.prepare('SELECT COUNT(*) AS n FROM scheduler_part').get() as { n: number }).n)).toBe(2);
      expect(db.prepare('SELECT * FROM scheduler_tool').all()).toHaveLength(0);
      expect(db.prepare('SELECT kind,text FROM scheduler_part ORDER BY ordinal').all()).toEqual([
        { kind: 'text', text: 'before ' }, { kind: 'text', text: 'after' }
      ]);
    } finally {
      db.close();
    }
    const restored = open(dir, 'events', { display: [], api: [] });
    const saved = restored.snapshot().display[0];
    expect(saved).toEqual({ id: 'live', role: 'assistant', content: 'before after',
      createdAt: assistant.createdAt, finishedAt: expect.any(Number),
      parts: [{ kind: 'text', text: 'before ' }, { kind: 'text', text: 'after' }],
      userQuestion: { questionId: 'q', questions: [], status: 'answered', anchorPartIndex: 1 } });
  });

  it('persists streaming deltas in parts and serves bounded history pages', () => {
    const dir = root();
    const history = Array.from({ length: 200 }, (_, index) => message(`m-${index}`, `body ${index}`, Date.now()));
    const adapter = open(dir, 'paged', { display: history, api: [], piSessionFile: 'pi-session.jsonl' });
    adapter.recordMessage(message('live', ''));
    adapter.recordDisplayEvent('agent:token', { messageId: 'live', token: 'hello', partIndex: 0 });
    adapter.recordDisplayEvent('agent:token', { messageId: 'live', token: ' ', partIndex: 0 });
    adapter.recordDisplayEvent('agent:token', { messageId: 'live', token: 'world', partIndex: 1 });
    expect(loadSchedulerSessionMetadata(dir, 'paged')).toEqual({ piSessionFile: 'pi-session.jsonl' });
    const page = loadSchedulerHistoryRange(dir, 'paged', undefined, 12, 'm-123');
    expect(page.total).toBe(201);
    expect(page.messages).toHaveLength(12);
    expect(page.messages.some(item => item.id === 'm-123')).toBe(true);
    expect(loadSchedulerSessionSnapshot(dir, 'paged')?.display.at(-1)).toMatchObject({ content: 'hello world',
      parts: [{ kind: 'text', text: 'hello ' }, { kind: 'text', text: 'world' }] });
  });

  it('hides old traces before and after archival without archiving dialogue-only rows', () => {
    const dir = root();
    const old = Date.now() - STALE_TURN_MS - 60_000;
    const adapter = open(dir, 'archive', {
      display: [message('old', 'final answer', old), message('dialogue', 'just text', old, { finishedAt: old + 1000 })],
      api: []
    });
    const db = new DatabaseSync(schedulerSqlitePath(dir, adapter.sessionId));
    try {
      db.exec(`INSERT INTO scheduler_part(message_id,ordinal,kind,text,tool_id) VALUES
        ('old',1,'thinking','private reasoning',NULL),('old',2,'tool',NULL,'tool-old');
        INSERT INTO scheduler_tool(message_id,tool_id,ordinal,name,arguments,result,status)
          VALUES('old','tool-old',0,'sessions.list','private args','private result','ok');`);
      const before = loadSchedulerHistoryRange(dir, 'archive').messages[0];
      expect(before).toMatchObject({ content: 'final answer', parts: [{ kind: 'text', text: 'final answer' }] });
      expect(before).not.toHaveProperty('toolCalls');
      expect(before).not.toHaveProperty('thinking');
      db.prepare('UPDATE scheduler_message SET finished_at=? WHERE id=\'old\'').run(old + 1000);
      const restored = loadSchedulerHistoryRange(dir, 'archive').messages;
      expect(restored.map(m => m.content)).toEqual(['final answer', 'just text']);
      expect(restored[0]).not.toHaveProperty('archivedTools');
      expect(db.prepare("SELECT id FROM scheduler_message WHERE archived=1").all()).toEqual([{ id: 'old' }]);
      expect(db.prepare('SELECT arguments,input_json,result,preview_path,patch FROM scheduler_tool WHERE tool_id=?').get('tool-old')).toEqual({ arguments: null, input_json: null, result: null, preview_path: null, patch: null });
      expect(Number((db.prepare("SELECT COUNT(*) AS n FROM scheduler_part WHERE message_id='old' AND kind='thinking'").get() as { n: number }).n)).toBe(0);
      expect((db.prepare("SELECT text FROM scheduler_part WHERE message_id='old' AND kind='text'").get() as { text: string }).text).toBe('final answer');
    } finally {
      db.close();
    }
  });

  it('keeps fork sessions isolated and switches the active pointer only on publish', async () => {
    const dir = root();
    const parent = open(dir, 'branch', { display: [message('first', 'prefix'), message('later', 'later')], api: [{ private: true }] });
    const child = await parent.prepareFork([message('first', 'prefix')], 'child-pi.jsonl', 'first');
    adapters.push(child);
    expect(fs.existsSync(schedulerSqlitePath(dir, child.sessionId))).toBe(true);
    expect(loadSchedulerHistoryRange(dir, 'branch').messages.map(item => item.id)).toEqual(['first', 'later']);
    child.publishFork();
    expect(loadSchedulerHistoryRange(dir, 'branch').messages.map(item => item.id)).toEqual(['first']);
    expect(loadSchedulerSessionSnapshot(dir, 'branch')?.fork).toEqual({ parentSessionId: parent.sessionId, atSeq: parent.revision, uptoMessageId: 'first' });
    expect(loadSchedulerSessionSnapshot(dir, 'branch')?.piSessionFile).toBe('child-pi.jsonl');
    await expect(child.discardFork()).rejects.toThrow('active scheduler fork');
  });

  it('removes only an unpublished fork database', async () => {
    const dir = root();
    const parent = open(dir, 'discard', { display: [message('first', 'prefix')], api: [] });
    const child = await parent.prepareFork([message('first', 'prefix')], 'child-pi.jsonl');
    adapters.push(child);
    const file = schedulerSqlitePath(dir, child.sessionId);
    await child.discardFork();
    expect(fs.existsSync(file)).toBe(false);
    expect(loadSchedulerHistoryRange(dir, 'discard').messages.map(item => item.id)).toEqual(['first']);
  });
});
