import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadSchedulerHistoryRange,
  loadSchedulerQueuedConversationCount,
  loadSchedulerSessionMetadata,
  loadSchedulerSessionSnapshot,
  openColdSchedulerSearch,
  SchedulerSessionAdapter,
  schedulerSessionId,
  type SchedulerSessionSnapshot
} from '../../src/main/runtimeKernel/schedulerSession';
import { SchedulerSqliteStore, schedulerSqlitePath } from '../../src/main/runtimeKernel/schedulerSqlite';
import { collectRestoredQueue, editQueued } from '../../src/main/agent/orchestrator/queueOps';
import { STALE_TURN_MS } from '../../src/shared/chatStaleTurn';
import { schedulerForegroundHistoryPage } from '../../src/shared/schedulerForeground';
import { pagedSearchCursor, searchHistoryBatches } from '../../src/main/chatHistorySearch';
import type { ChatMessage, ToolCallRecord } from '../../src/shared/types';

const roots: string[] = [];
const adapters: SchedulerSessionAdapter[] = [];

afterEach(() => {
  vi.restoreAllMocks();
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

it.each([{}, { promptDigest: 'confirmed-scheduler-guidance' }])('keeps the native Harness checkpoint across reopen and replaces it atomically with a Core pointer (%j)', guidance => {
  const dir = root();
  const empty = { display: [], api: [] };
  const active = open(dir, 'handoff', empty);
  active.recordMessage(message('prior', 'Native response'));
  active.persistMetadata([], 'old.pi');
  const checkpoint = { key: 'engine-selection', token: 'native-session', assistantId: 'prior', ...guidance };
  active.setHarnessCheckpoint(checkpoint);
  active.close();
  const resumed = open(dir, 'handoff', empty);
  expect(resumed.getHarnessCheckpoint()).toEqual(checkpoint);
  expect(resumed.snapshot().piSessionFile).toBe('old.pi');
  resumed.persistMetadata([], 'new.pi', true);
  resumed.close();
  const core = open(dir, 'handoff', empty);
  expect(core.getHarnessCheckpoint()).toBeUndefined();
  expect(core.snapshot().piSessionFile).toBe('new.pi');
  expect(core.snapshot().display[0].content).toBe('Native response');
});

describe('SchedulerSessionAdapter SQLite projection', () => {
  it('restores one post-archive snapshot and respects empty, metadata-only and populated stores', () => {
    const dir = root(), empty = { display: [], api: [] };
    const snapshots = vi.spyOn(SchedulerSqliteStore.prototype, 'snapshot');
    const seed = open(dir, 'restore', empty);
    expect(seed.hasPersistedEvents).toBe(false);
    expect(seed.snapshot()).toEqual(empty);
    expect(snapshots).toHaveBeenCalledTimes(1);
    seed.persistMetadata(['saved'], 'saved.pi');
    seed.close();
    const alternate = { display: [message('ignored', 'seed')], api: ['initial'] };
    const metadata = open(dir, 'restore', alternate);
    expect(metadata.hasPersistedEvents).toBe(true);
    expect(metadata.snapshot()).toEqual({ display: [], api: ['saved'], piSessionFile: 'saved.pi' });
    const old = Date.now() - STALE_TURN_MS - 1_000;
    metadata.recordMessage(message('legacy', 'visible', old, { finishedAt: old }));
    metadata.close();
    const db = new DatabaseSync(schedulerSqlitePath(dir, seed.sessionId));
    try { db.exec("INSERT INTO scheduler_part VALUES('legacy',1,'thinking','old trace',NULL)"); }
    finally { db.close(); }
    snapshots.mockClear();
    const restored = open(dir, 'restore', alternate);
    expect(snapshots).toHaveBeenCalledTimes(1);
    expect(restored.snapshot()).toMatchObject({ display: [{ id: 'legacy', content: 'visible', archived: true }], api: ['saved'], piSessionFile: 'saved.pi' });
    expect(restored.forkSourceRevision).toBe(restored.revision);
    const close = vi.spyOn(SchedulerSqliteStore.prototype, 'close');
    snapshots.mockImplementationOnce(() => { throw new Error('snapshot failed'); });
    expect(() => open(dir, 'restore', empty)).toThrow('snapshot failed');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('hands off the restored snapshot once and isolates mutable execution state from durable deltas', () => {
    const dir = root();
    const snapshots = vi.spyOn(SchedulerSqliteStore.prototype, 'snapshot');
    const adapter = open(dir, 'owned', { display: [message('active', 'start')], api: [{ id: 1 }] });
    const execution = adapter.snapshot();
    expect(execution).toBe(snapshots.mock.results[0].value);
    execution.display[0].content = 'uncommitted';
    execution.display[0].parts = [];
    execution.api.length = 0;
    const reads = vi.spyOn(SchedulerSqliteStore.prototype, 'message');
    for (const token of ['a', 'b', 'c']) adapter.recordDisplayEvent('agent:token', { messageId: 'active', token, partIndex: 0 });
    expect(reads).toHaveBeenCalledTimes(1);
    expect(snapshots).toHaveBeenCalledTimes(1);
    const saved = adapter.snapshot();
    expect(saved).toMatchObject({ display: [{ content: 'startabc', parts: [{ kind: 'text', text: 'startabc' }] }], api: [{ id: 1 }] });
    expect(execution.display[0].content).toBe('uncommitted');
    adapter.recordEdit({ removeIds: ['active'] });
    expect(adapter.hasMessage('active')).toBe(false);
    expect(() => adapter.recordDisplayEvent('agent:token', { messageId: 'active', token: 'late' })).toThrow(/unknown message/);
    expect(adapter.snapshot().display).toEqual([]);
  });

  it('preserves an initial content-only prefix across a delta, queue reorder and restart', () => {
    const dir = root();
    const adapter = open(dir, 'prefix', { display: [], api: [] });
    adapter.recordMessage(message('active', 'start'));
    adapter.recordDisplayEvent('agent:token', { messageId: 'active', token: ' end', partIndex: 0 });
    adapter.recordMessage(message('q', 'queued', 2, { role: 'user', queued: true }));
    adapter.recordEdit({ moveToTail: ['q'] });
    adapter.close();
    const restored = open(dir, 'prefix', { display: [], api: [] }).snapshot();
    expect(restored.display[0]).toMatchObject({ id: 'active', content: 'start end', parts: [{ kind: 'text', text: 'start end' }] });
  });

  it('retains the last committed text and revision when a cached delta fails', () => {
    const dir = root(), ws = 'failed-delta';
    const adapter = open(dir, ws, { display: [], api: [] });
    adapter.recordMessage(message('active', ''));
    const append = (token: string) => adapter.recordDisplayEvent('agent:token', { messageId: 'active', token, partIndex: 0 });
    append('a');
    append('b');
    const revision = adapter.revision;
    const db = new DatabaseSync(schedulerSqlitePath(dir, adapter.sessionId));
    try {
      db.exec(`CREATE TRIGGER reject_revision BEFORE UPDATE ON scheduler_meta WHEN NEW.key='revision'
        BEGIN SELECT RAISE(ABORT,'revision failed'); END`);
      expect(() => append('lost')).toThrow(/revision failed/);
      expect(adapter.revision).toBe(revision);
      expect(adapter.forkSourceRevision).toBe(revision);
      db.exec('DROP TRIGGER reject_revision');
      append('c');
      expect(adapter.snapshot().display[0].content).toBe('abc');
      expect(adapter.revision).toBe(revision + 1);
    } finally { db.close(); }
  });

  it('restores empty and interleaved rows in part order, including legacy tool references', () => {
    const dir = root(), ws = 'legacy-parts';
    const seed = open(dir, ws, { display: [message('empty', ''), message('mixed', 'begin'), message('end', '')], api: [] });
    seed.close();
    const db = new DatabaseSync(schedulerSqlitePath(dir, seed.sessionId));
    try {
      db.exec(`INSERT INTO scheduler_tool(message_id,tool_id,ordinal,name,status,result)
          VALUES('mixed','id1',0,'demo','ok','result');
        INSERT INTO scheduler_part(message_id,ordinal,kind,text,tool_id) VALUES
          ('mixed',3,'text','end',NULL), ('mixed',2,'tool',NULL,'id1'), ('mixed',1,'thinking','thought',NULL)`);
    } finally { db.close(); }
    const { display } = open(dir, ws, { display: [], api: [] }).snapshot();
    expect(display).toEqual(loadSchedulerHistoryRange(dir, ws, undefined, 3, undefined, undefined, 'all').messages);
    expect(display).toMatchObject([
      { id: 'empty', content: '' },
      { id: 'mixed', content: 'beginend', thinking: 'thought', parts: [
        { kind: 'text', text: 'begin' }, { kind: 'thinking', text: 'thought' },
        { kind: 'tool', toolCall: { id: 'id1', result: 'result' } }, { kind: 'text', text: 'end' }
      ] },
      { id: 'end', content: '' }
    ]);
  });

  it('applies compound edits atomically without rewriting unrelated bodies or losing archived tools', () => {
    const dir = root(), ws = 'compound';
    const initial = ['a', 'b', 'c', 'd', 'e'].map(id => message(id, id));
    const adapter = open(dir, ws, { display: initial, api: ['saved'], piSessionFile: 'active.pi' });
    const db = new DatabaseSync(schedulerSqlitePath(dir, adapter.sessionId));
    try {
      db.exec(`UPDATE scheduler_message SET archived=1 WHERE id='a';
        INSERT INTO scheduler_tool(message_id,tool_id,ordinal,name,status) VALUES('a','keep',0,'sessions.list','ok');
        CREATE TRIGGER protect_parts BEFORE DELETE ON scheduler_part WHEN OLD.message_id IN ('a','c','e')
        BEGIN SELECT RAISE(ABORT,'unrelated body deleted'); END;
        CREATE TRIGGER fail_insert BEFORE INSERT ON scheduler_part WHEN NEW.message_id='x'
        BEGIN SELECT RAISE(ABORT,'insert failed'); END`);
      const revision = adapter.revision;
      const command = {
        removeIds: ['b', 'missing'],
        upsert: [{ message: message('d', 'new d') }, { message: message('x', 'new x'), index: 2 }],
        moveToTail: ['e', 'c', 'e', 'missing']
      };
      const positions = () => db.prepare('SELECT id,ordinal FROM scheduler_message ORDER BY ordinal').all();
      expect(() => adapter.recordEdit(command)).toThrow(/insert failed/);
      expect(positions()).toEqual(initial.map(({ id }, ordinal) => ({ id, ordinal })));
      expect(adapter.forkSourceRevision).toBe(revision);
      expect(adapter.revision).toBe(revision);
      db.exec('DROP TRIGGER fail_insert');
      adapter.recordEdit(command);
      expect(positions()).toEqual(['a', 'x', 'd', 'e', 'c'].map((id, ordinal) => ({ id, ordinal })));
      expect(adapter.revision).toBe(revision + 1);
      expect(adapter.forkSourceRevision).toBe(adapter.revision);
      adapter.close();
      const restored = open(dir, ws, { display: [], api: [] }).snapshot();
      expect(restored).toMatchObject({ api: ['saved'], piSessionFile: 'active.pi' });
      expect(restored.display.map(row => row.content)).toEqual(['a', 'new x', 'new d', 'e', 'c']);
      expect(restored.display[0].archivedTools?.[0].id).toBe('keep');
    } finally { db.close(); }
  });

  it('rechecks legacy wake provenance across the edited boundary and preserves absolute positions', () => {
    const dir = root(), ws = 'wake';
    const wake = message('mailbox-wake-' + 'c'.repeat(64), 'hidden', 1, { role: 'user', host: true });
    const adapter = open(dir, ws, { display: [wake, message('gap', ''), message('reply', 'hidden'), message('tail', 'visible')], api: [] });
    adapter.recordEdit({ removeIds: ['gap'] });
    expect(loadSchedulerHistoryRange(dir, ws).messages.map(row => row.id)).toEqual(['tail']);
    adapter.recordEdit({ removeIds: ['tail'], upsert: [{ message: message('tail', 'replaced'), index: 0 }] });
    expect(adapter.snapshot().display.map(row => row.id)).toEqual(['tail', wake.id, 'reply']);
    expect(loadSchedulerHistoryRange(dir, ws).messages.map(row => row.content)).toEqual(['replaced']);
  });

  it('ranks hot history without reading parts of off-page rows', () => {
    const display = Array.from({ length: 1000 }, (_, i) => message(String(i), 'body', i, { host: i % 3 === 0 }));
    const read = vi.fn(() => [{ kind: 'thinking', text: 'private' }]);
    for (const row of display.slice(0, 300)) Object.defineProperty(row, 'parts', { get: read });
    const tail = schedulerForegroundHistoryPage(display, undefined, 3);
    expect(tail).toMatchObject({ total: 666, before: 663, hasEarlier: true });
    expect(tail.messages.map(row => row.id)).toEqual(['995', '997', '998']);
    expect(schedulerForegroundHistoryPage(display, 400, 2).messages.map(row => row.id)).toEqual(['598', '599']);
    expect(schedulerForegroundHistoryPage(display, undefined, 3, '500').messages.map(row => row.id)).toEqual(['499', '500', '502']);
    expect(schedulerForegroundHistoryPage(display, undefined, 3, '501').messages).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('edits only the queued row, rolls back failed writes and restores the new text and attachment', () => {
    const dir = root(), ws = 'queued';
    const images = [{ id: 'image', data: 'abc', mimeType: 'image/png' }];
    const history = [message('before', 'before'), message('q', 'old body', Date.now(), { role: 'user', queued: true, images }), message('after', 'after')];
    const seed = open(dir, ws, { display: history, api: ['saved'], piSessionFile: 'saved.pi' });
    seed.close();
    const db = new DatabaseSync(schedulerSqlitePath(dir, seed.sessionId));
    try {
      db.exec(`UPDATE scheduler_message SET archived=1 WHERE id='before';
        INSERT INTO scheduler_tool(message_id,tool_id,ordinal,name,status) VALUES('before','legacy',0,'sessions.list','ok');
        CREATE TRIGGER protect_history BEFORE DELETE ON scheduler_message WHEN OLD.id<>'q'
        BEGIN SELECT RAISE(ABORT,'unrelated row deleted'); END;
        CREATE TRIGGER fail_edit BEFORE UPDATE ON scheduler_message WHEN OLD.id='q'
        BEGIN SELECT RAISE(ABORT,'edit failed'); END`);
      const adapter = open(dir, ws, { display: [], api: [] });
      const original = adapter.snapshot(), revision = adapter.revision;
      expect(original.display[0].archivedTools).toEqual([{ id: 'legacy', name: 'sessions.list', status: 'ok' }]);
      const bucket = { schedulerSession: adapter, display: original.display, queue: collectRestoredQueue(original.display) };
      const emit = vi.fn(), host = { ensureBucket: () => bucket, emit, persistBucket: vi.fn() } as unknown as Parameters<typeof editQueued>[0];
      expect(() => editQueued(host, 'q', 'new text', ws)).toThrow('edit failed');
      expect(adapter.snapshot()).toEqual(original);
      expect(bucket.display).toEqual(original.display);
      expect(bucket.queue[0].text).toBe('old body');
      expect(db.prepare("SELECT text FROM scheduler_part WHERE message_id='q'").get()?.text).toBe('old body');
      expect(adapter.forkSourceRevision).toBe(revision);
      expect(adapter.revision).toBe(revision);
      expect(emit).not.toHaveBeenCalled();
      db.exec('DROP TRIGGER fail_edit');
      expect(editQueued(host, 'q', '  new text  ', ws)).toBe(true);
      expect(bucket.queue).toEqual([{ id: 'q', text: 'new text', images }]);
      expect(adapter.forkSourceRevision).toBe(revision + 1);
      adapter.close();
      const restored = open(dir, ws, { display: [], api: [] });
      expect(restored.snapshot()).toEqual({ ...original, display: [original.display[0], {
        ...original.display[1], content: 'new text', parts: [{ kind: 'text', text: 'new text' }]
      }, original.display[2]] });
      db.exec('DROP TRIGGER protect_history');
      restored.recordEdit({ upsert: [{ message: restored.snapshot().display[1] }], removeIds: ['before'], moveToTail: ['q'] });
      expect(loadSchedulerHistoryRange(dir, ws).messages.map(row => row.id)).toEqual(['after', 'q']);
    } finally { db.close(); }
  });

  it('counts persisted foreground queue entries independently of the latest history page', () => {
    const dir = root(), ws = 'cold-queue';
    expect(loadSchedulerQueuedConversationCount(dir, ws)).toBe(0);
    const display = [
      message('phone', 'waiting in queue', Date.now(), { role: 'user', queued: true }),
      message('host', 'internal event', Date.now(), { role: 'user', queued: true, host: true }),
      message('later', 'newer reply'),
    ];
    const adapter = open(dir, ws, { display, api: [] });
    expect(loadSchedulerHistoryRange(dir, ws, undefined, 1).messages.map(row => row.id)).toEqual(['later']);
    expect(loadSchedulerQueuedConversationCount(dir, ws)).toBe(1);
    adapter.recordEdit({ removeIds: ['phone'] });
    expect(loadSchedulerQueuedConversationCount(dir, ws)).toBe(0);
  });

  it('owns one cold connection per query and closes on completion, truncation and read failures', async () => {
    const dir = root(), ws = 'cold', session = { id: ws, name: ws };
    expect(openColdSchedulerSearch(dir, ws).next()).toBeNull();
    expect(fs.existsSync(schedulerSqlitePath(dir, schedulerSessionId(ws)))).toBe(false);
    const rows = Array.from({ length: 370 }, (_, i) => message('m' + i, i === 350 ? 'needle' : 'short'));
    rows[2].content = 'dense '.repeat(2100);
    rows[1].host = true;
    open(dir, ws, { display: rows, api: [] }).close();
    const close = vi.spyOn(SchedulerSqliteStore.prototype, 'close');
    const archive = vi.spyOn(SchedulerSqliteStore.prototype, 'archiveExpired');
    const pages = vi.spyOn(SchedulerSqliteStore.prototype, 'foregroundSearchPage');
    const search = (q: string) => searchHistoryBatches(() => openColdSchedulerSearch(dir, ws), q, session, () => true);
    expect((await search('needle')).hits).toMatchObject([{ messageId: 'm350', messageIndex: 349 }]);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledTimes(4);
    expect((await search('dense')).truncated).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
    pages.mockImplementationOnce(() => { throw new Error('read failed'); });
    await expect(search('needle')).rejects.toThrow('read failed');
    expect(close).toHaveBeenCalledTimes(3);
    archive.mockImplementationOnce(() => { throw new Error('archive failed'); });
    await expect(search('needle')).rejects.toThrow('archive failed');
    expect(close).toHaveBeenCalledTimes(4);
  });

  it('pins a cold prefix through activation and appends and invalidates edited or forked history', async () => {
    const dir = root(), ws = 'cold-prefix';
    const rows = Array.from({ length: 240 }, (_, i) => message('m' + i, 'body'));
    open(dir, ws, { display: rows, api: [] }).close();
    const first = openColdSchedulerSearch(dir, ws);
    try {
      expect(first.next()?.messages).toHaveLength(120);
      const active = open(dir, ws, { display: [], api: [] });
      active.persistMetadata(['meta']);
      active.recordMessage(message('new', 'late append'), rows.length);
      expect(first.next()?.messages.at(-1)?.id).toBe('m239');
      expect(first.next()).toBeNull();
      const edited = openColdSchedulerSearch(dir, ws);
      try {
        expect(edited.next()?.before).toBe(0);
        active.recordMessage(message('m10', 'changed'));
        expect(() => edited.next()).toThrow(/changed during search/);
      } finally { edited.close?.(); }
      const child = await active.prepareFork(rows.slice(0, 2), 'child.pi', 'm1');
      adapters.push(child);
      const forked = openColdSchedulerSearch(dir, ws);
      try {
        forked.next();
        child.publishFork();
        expect(() => forked.next()).toThrow(/changed during search/);
      } finally { forked.close?.(); }
    } finally { first.close?.(); }
  });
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
