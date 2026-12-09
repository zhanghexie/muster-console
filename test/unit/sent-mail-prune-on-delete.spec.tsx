import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../../src/shared/types';
import type { MailActivity } from '../../src/shared/mailActivity';
import { StoreProvider, useSessionStore } from '../../src/renderer/src/store';
import { getDraft, setDraft, clearDraft } from '../../src/renderer/src/composerDrafts';
import { getSentMailPreviews, recordSentMailPreview } from '../../src/renderer/src/chatSurface/sentMailStore';
import { currentApiMock } from './helpers/api-mock';

const STORAGE_KEY = 'muster.sent-mail-previews.v1';
/** 各用例用自带前缀，避免模块级节选缓存在同文件用例间串扰 */
const ids: string[] = [];

function chatSession(rawId: string): SessionMeta {
  const id = `${CASE}-${rawId}`;
  ids.push(id);
  return { id, name: id, type: 'terminal', launchKind: 'agent', runtime: 'pi', createdAt: 1 };
}

function letter(id: string, from = `${CASE}-${id}`): MailActivity {
  return {
    id: `sent-${CASE}-${id}`,
    mailboxWorkspaceId: 'ws-out',
    from,
    to: 'orchestrator:ws-out',
    fromName: from,
    toName: 'scheduler',
    subject: `来自 ${from}`,
    text: '正文节选。',
    totalChars: 5,
    ts: Date.UTC(2026, 11, 9, 3, 0)
  };
}

/** 当前用例自己的节选：localStorage 与内存缓存两面都要断，避免只改内存把脏数据留在盘上 */
function ownFroms(source: readonly MailActivity[]): string[] {
  return source.map(row => row.from).filter(from => from.startsWith(`${CASE}-`));
}

function saved(): MailActivity[] {
  const savedRows: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  return Array.isArray(savedRows) ? (savedRows as MailActivity[]) : [];
}

function SessionCount(): React.JSX.Element {
  const { sessions } = useSessionStore();
  return <output data-testid="sessions">{sessions.length}</output>;
}

async function mountWith(sessions: SessionMeta[]): Promise<{ emit: (next: SessionMeta[]) => void; unmount: () => void }> {
  currentApiMock().override('sessions.list', async () => ({ sessions, activeId: sessions[0]?.id ?? null }));
  const view = render(<StoreProvider><SessionCount /></StoreProvider>);
  await waitFor(() => expect(screen.getByTestId('sessions').textContent).toBe(String(sessions.length)));
  return {
    emit: next => act(() => { currentApiMock().emit('sessions:changed', { sessions: next, activeId: next[0]?.id ?? null }); }),
    unmount: () => view.unmount()
  };
}

let CASE = '';
beforeEach(() => {
  CASE = 'sm';
});

afterEach(() => {
  for (const id of ids.splice(0)) clearDraft(`agent-session:${id}`);
});

it('drops only the deleted session previews and keeps the existing local cleanup intact', async () => {
  CASE = 'one';
  const a = chatSession('a');
  const b = chatSession('b');
  setDraft(`agent-session:${a.id}`, '草稿 A');
  setDraft(`agent-session:${b.id}`, '草稿 B');
  act(() => {
    recordSentMailPreview(letter('a'));
    recordSentMailPreview(letter('b'));
  });
  expect(ownFroms(saved())).toEqual([a.id, b.id]);

  const view = await mountWith([a, b]);
  view.emit([b]);
  view.unmount();

  // ① 删 A 只清 A：B 在内存与盘上都还在
  expect(ownFroms(getSentMailPreviews())).toEqual([b.id]);
  expect(ownFroms(saved())).toEqual([b.id]);
  // 既有清理项照旧：被删会话的草稿清掉，保留会话的不动
  expect(getDraft(`agent-session:${a.id}`)).toBe('');
  expect(getDraft(`agent-session:${b.id}`)).toBe('草稿 B');
});

it('drops every deleted session preview in one batch and leaves the survivor alone', async () => {
  CASE = 'batch';
  const all = [chatSession('a'), chatSession('b'), chatSession('c'), chatSession('hold')];
  act(() => {
    for (const s of all) recordSentMailPreview(letter(s.id.slice('batch-'.length)));
  });

  const view = await mountWith(all);
  view.emit([all[3]]);
  view.unmount();

  // ② 批量删多个：三个一起走，留下的那个不动
  expect(ownFroms(getSentMailPreviews())).toEqual([all[3].id]);
  expect(ownFroms(saved())).toEqual([all[3].id]);
});

it('does not rewrite the cache when the deleted sessions never sent mail', async () => {
  CASE = 'none';
  const ghost = chatSession('ghost');
  const sender = chatSession('sender');
  act(() => { recordSentMailPreview(letter('sender')); });
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  try {
    // ③ 删一个没有节选的 id 不报错，也不产生无意义的缓存重写
    const view = await mountWith([ghost, sender]);
    view.emit([sender]);
    view.unmount();
    expect(setItem).not.toHaveBeenCalledWith(STORAGE_KEY, expect.anything());
  } finally {
    setItem.mockRestore();
  }
  expect(ownFroms(getSentMailPreviews())).toEqual([sender.id]);
  expect(ownFroms(saved())).toEqual([sender.id]);
});
