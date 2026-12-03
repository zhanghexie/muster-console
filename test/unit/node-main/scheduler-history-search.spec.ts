// @vitest-environment node
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { Orchestrator } from '../../../src/main/agent/orchestrator';
import { requestUserQuestion, abortPendingAsk } from '../../../src/main/agent/orchestrator/askQuestions';
import { pagedSearchCursor, searchHistoryBatches } from '../../../src/main/chatHistorySearch';
import { schedulerForegroundHistoryPage } from '../../../src/shared/schedulerForeground';
import type { ChatMessage } from '../../../src/shared/types';

vi.stubGlobal('window', globalThis);
const session = { id: 'dispatch:ws', name: 'Workspace' };
const message = (i: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm' + i, role: 'assistant', content: 'body', createdAt: i, ...extra
});

function fixture(display: ChatMessage[]) {
  const bucket = { display, streamingAssistant: undefined as ChatMessage | undefined };
  const host = Object.assign(Object.create(Orchestrator.prototype) as Orchestrator, {
    buckets: new Map([['ws', bucket]]), ensureBucket: () => bucket, pendingAsks: new Map(),
    emit: vi.fn(), persistBucket: vi.fn(), ctx: { ui: { setBubble: vi.fn() } }
  });
  return { host, bucket, search: (active = () => true) =>
    searchHistoryBatches(() => host.openHistorySearch('ws'), 'target', session, active) };
}

describe('live scheduler Ctrl+F', () => {
  it('visits each raw row once and returns the same foreground ordinals, snippets and order as history paging', async () => {
    const rows = Array.from({ length: 1250 }, (_, i) => message(i, { content: i % 73 === 0 ? 'TARGET target' : 'body' }));
    rows[119] = message(119, { id: 'mailbox-wake-' + 'a'.repeat(64), role: 'user', host: true });
    rows[120] = message(120, { content: 'target must stay private' });
    rows[121] = message(121, { schedulerBackground: true, content: 'target in card owner',
      userQuestion: { questionId: 'q', questions: [], status: 'answered' } });
    rows[122] = message(122, { content: '', parts: [{ kind: 'thinking', text: 'target' }, { kind: 'text', text: 'one target two' }] });
    const expected = await searchHistoryBatches(() => pagedSearchCursor((before, limit) =>
      schedulerForegroundHistoryPage(rows, before, limit)), 'target', session, () => true);
    let visits = 0;
    for (const row of rows) {
      const background = row.schedulerBackground;
      Object.defineProperty(row, 'schedulerBackground', { get() { visits++; return background; } });
    }
    const { search } = fixture(rows);
    expect(await search()).toEqual(expected);
    expect(expected.hits.find(hit => hit.messageId === 'm122')?.messageIndex).toBe(120);
    expect(expected.hits.some(hit => hit.messageId === 'm120' || hit.messageId === 'm121')).toBe(false);
    expect(visits).toBe(rows.length);
  });

  it('yields even for all-hidden batches and drops partial results on cancellation', async () => {
    let visits = 0, active = true;
    const rows = Array.from({ length: 2000 }, (_, i) => message(i, { content: 'target' }));
    for (const [i, row] of rows.entries()) {
      Object.defineProperty(row, 'schedulerBackground', { get() { visits++; return i !== 0; } });
    }
    const pending = fixture(rows).search(() => active);
    await setImmediate();
    active = false;
    expect(await pending).toEqual({ hits: [], truncated: false });
    expect(visits).toBe(120);
  });

  it('isolates concurrent cursors and ignores later appends, but refuses a replaced transcript of the same length', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => message(i, { content: '' }));
    const { bucket, search } = fixture(rows);
    const first = search();
    rows.push(message(250, { content: 'target' }));
    const second = search();
    expect((await first).hits).toEqual([]);
    expect((await second).hits).toMatchObject([{ messageId: 'm250', messageIndex: 250 }]);
    const stale = search();
    await setImmediate();
    bucket.display = rows.slice().reverse();
    await expect(stale).rejects.toThrow(/changed during search/);
  });

  it('rejects obsolete ordinals when a previously hidden reply acquires a question in place', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => message(i, { content: 'body' }));
    rows[1] = message(1, { schedulerBackground: true });
    rows[249] = message(249, { content: 'target' });
    const { host, bucket, search } = fixture(rows);
    bucket.streamingAssistant = rows[1];
    const stale = search();
    await setImmediate();
    const answer = requestUserQuestion(host, { questions: [] }, 'ws');
    try {
      await expect(stale).rejects.toThrow(/changed during search/);
      expect((await search()).hits).toMatchObject([{ messageId: 'm249', messageIndex: 249 }]);
    } finally { abortPendingAsk(host, 'ws'); await answer; }
  });
});
