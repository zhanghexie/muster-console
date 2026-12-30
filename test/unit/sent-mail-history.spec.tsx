import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { MailActivity } from '../../src/shared/mailActivity';
import { AgentChatView } from '../../src/renderer/src/agentChat/AgentChatView';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { ExpertFriendSheet, ExpertFriendsPicker, useExpertFriends } from '../../src/renderer/src/panels/ExpertFriends';
import { StoreProvider } from '../../src/renderer/src/store';
import { getTipSnapshot } from '../../src/renderer/src/tips';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { currentApiMock } from './helpers/api-mock';

const outgoing: MailActivity = {
  id: 'sent-from-worker',
  mailboxWorkspaceId: 'recipient-workspace',
  from: 'mail-worker',
  to: 'orchestrator:recipient-workspace',
  fromName: '校验 Worker',
  toName: '验收调度',
  subject: '交付说明',
  text: '只显示已收到的节选。'.repeat(100),
  totalChars: 6300,
  ts: Date.UTC(2026, 11, 8, 9, 15),
};

function worker(id: string) {
  return <AgentChatView key={id} sessionId={id} workspaceId="sender-workspace"
    visible runtimeId="pi" runtimeLabel="Pi" />;
}

function Experts() {
  const view = useExpertFriends('sender-workspace', true);
  return <><ExpertFriendsPicker view={view} /><ExpertFriendSheet view={view} /></>;
}

function workbench(content: React.ReactNode) {
  return <StoreProvider><KeybindingProvider>{content}</KeybindingProvider></StoreProvider>;
}

it('keeps the incoming card and adds only confirmed outgoing mail to its own Worker transcript', async () => {
  const api = currentApiMock();
  const fullBody = outgoing.text + '\n\n此前预览以外的完整内容。';
  api.override('sessions.readMailBody', async () => fullBody);
  api.override('agentSession.historyRange', async () => ({
    messages: [{
      id: 'read-inbox', role: 'assistant', parts: [], ts: outgoing.ts - 1000,
      displayItems: [{ id: 'mail-inbox', kind: 'mail', anchorPartIndex: 0, pages: [{
        key: 'source-workspace:incoming:0', text: '已经收到的正文。', subject: '审查请求', offset: 0,
        sender: { sessionId: 'parent', name: '上游 Worker' },
      }] }],
    }, {
      id: 'later-chat', role: 'assistant', ts: outgoing.ts + 1000,
      parts: [{ kind: 'text', text: '会话继续。' }],
    }],
    before: 0, total: 2, hasEarlier: false, busy: false, mode: 'standard',
  }));
  const { rerender } = render(workbench(worker(outgoing.from)));
  const incoming = (await screen.findByText('上游 Worker')).closest('summary')!;
  expect(incoming.textContent).toBe('上游 Worker 来信');
  expect(screen.queryByText(/审查请求|已经收到的正文/)).toBeNull();
  act(() => api.emit('messages:departure', { requestId: 'request', viewportId: 'viewport', letter: outgoing }));
  expect(document.querySelector('[data-mail-sent]')).toBeNull();

  act(() => {
    api.emit('messages:activity', outgoing);
    api.emit('messages:activity', outgoing);
    api.emit('messages:activity', { ...outgoing, id: 'incoming-preview', from: 'inbound-only', to: outgoing.from, subject: '实时来信' });
  });
  const heading = (await screen.findByText('已发给')).closest('summary')!;
  const sent = heading.closest('[data-mail-sent]')!;
  expect(heading.textContent).toBe('已发给 调度');
  expect(sent.querySelector('.read-mail-letter')).toBeNull();
  expect(sent.textContent).not.toContain('交付说明');
  expect(api.mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
  fireEvent.click(incoming);
  expect(sent.querySelector('.read-mail-letter')).toBeNull();
  fireEvent.click(heading);
  expect(screen.getByText('交付说明')).toBeTruthy();
  expect(sent.classList.contains('is-left-aligned')).toBe(true);
  expect(sent.querySelector('.chat-msg-avatar')).toBeNull();
  const received = screen.getByText('已经收到的正文。');
  expect(sent.querySelector('time, footer')).toBeNull();
  expect(sent.querySelector('.read-mail-letter')?.getAttribute('tabindex')).toBeNull();
  expect(await within(sent as HTMLElement).findByText('此前预览以外的完整内容。')).toBeTruthy();
  expect(sent.textContent).not.toContain('信件节选');
  expect(api.mockOf('sessions.readMailBody')).toHaveBeenCalledWith({
    mailboxWorkspaceId: outgoing.mailboxWorkspaceId, messageId: outgoing.id, from: outgoing.from,
  });
  expect(received.compareDocumentPosition(sent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sent.compareDocumentPosition(screen.getByText('会话继续。')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sent.querySelector('.read-mail-letter')?.className).toBe(received.closest('.read-mail-letter')?.className);
  expect(screen.queryByText('实时来信')).toBeNull();

  rerender(workbench(worker('another-worker')));
  expect(document.querySelector('[data-mail-sent]')).toBeNull();
  rerender(workbench(worker(outgoing.from)));
  expect(await screen.findByText('已发给')).toBeTruthy();
  expect(screen.queryByText('交付说明')).toBeNull();
});

it('renders a committed send between the assistant parts that surround the tool call', async () => {
  const api = currentApiMock();
  api.override('agentSession.historyRange', async () => ({
    messages: [{ id: 'anchored-send', role: 'assistant', ts: outgoing.ts,
      parts: [{ kind: 'text', text: '寄信前的回复' }, { kind: 'text', text: '寄信后的回复' }],
      displayItems: [{ id: 'sent', kind: 'sent-mail', letter: outgoing, anchorPartIndex: 1 }],
    }],
    before: 0, total: 1, hasEarlier: false, busy: false, mode: 'standard',
  }));
  render(workbench(worker(outgoing.from)));
  act(() => api.emit('messages:activity', { ...outgoing, inTranscript: true }));
  // Wait for history to replace any prior timestamp-only preview with the anchored row.
  await screen.findByText('寄信后的回复');
  const sent = screen.getByText('已发给').closest('summary')!;
  expect(sent.textContent).toBe('已发给 调度');
  expect(screen.getByText('寄信前的回复').compareDocumentPosition(sent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sent.compareDocumentPosition(screen.getByText('寄信后的回复')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(outgoing.text)).toBeNull();
  api.override('sessions.readMailBody', async () => null);
  fireEvent.click(sent);
  expect(await screen.findAllByText(outgoing.text)).toHaveLength(1);
});

it('identifies the scheduler by mailbox address, not the Chinese display name', async () => {
  const api = currentApiMock();
  await act(async () => { applyLocaleSetting('en'); });
  try {
    render(workbench(worker(outgoing.from)));
    act(() => {
      api.emit('messages:activity', outgoing);
      api.emit('messages:activity', { ...outgoing, id: 'sent-to-worker', to: 'worker-recipient',
        toName: '集成 Worker', subject: 'Worker 交付' });
    });
    const workerSummary = (await screen.findByText('集成 Worker')).closest('summary')!;
    expect(workerSummary.textContent).toBe('Sent to 集成 Worker');
    expect(workerSummary.textContent).not.toContain('Dispatcher');
    const schedulerSummary = (await screen.findByText('Dispatcher')).closest('summary')!;
    expect(schedulerSummary.textContent).toBe('Sent to Dispatcher');
    expect(schedulerSummary.textContent).not.toContain('验收调度');
  } finally {
    await act(async () => { applyLocaleSetting('zh-CN'); });
  }
});

it('shows confirmed sends in time order after reopening an expert transcript', async () => {
  const api = currentApiMock();
  const expert = { id: 'mail-expert', workspaceId: 'sender-workspace', name: '集成专家',
    createdAt: 1, avatarId: 'pixel', state: 'active' };
  api.override('expertFriends.list', async () => [expert]);
  render(workbench(<Experts />));
  act(() => {
    api.emit('messages:activity', { ...outgoing, id: 'older-expert', from: expert.id,
      subject: '检查计划', text: '第一封。', totalChars: 4 });
    api.emit('messages:activity', { ...outgoing, id: 'latest-expert', from: expert.id,
      subject: '检查完毕', text: '第二封。', totalChars: 4, ts: outgoing.ts + 1000 });
  });
  const picker = screen.getByRole('button', { name: '专家朋友' });
  fireEvent.pointerEnter(picker, { pointerType: 'mouse' });
  const expertButton = await screen.findByRole('button', { name: '集成专家' });
  fireEvent.click(expertButton);
  let sheet = within(screen.getByRole('dialog', { name: '集成专家' }));
  const headings = (await sheet.findAllByText('已发给')).map(node => node.closest('summary')!);
  expect(headings).toHaveLength(2);
  expect(sheet.queryByText(/第一封。|检查完毕/)).toBeNull();
  headings.forEach(node => fireEvent.click(node));
  const latest = sheet.getByText('检查完毕');
  expect(sheet.getByText('第一封。').compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(sheet.queryByText(/信件节选/)).toBeNull();
  act(() => headings[1]!.focus());
  fireEvent.keyDown(headings[1]!, { key: 'Escape' });
  await waitFor(() => expect(sheet.queryByText('第二封。')).toBeNull());
  expect(sheet.getByText('第一封。')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: '集成专家' })).toBeTruthy();
  expect(document.activeElement).toBe(headings[1]);

  fireEvent.click(sheet.getByRole('button', { name: '关闭专家详情' }));
  fireEvent.pointerEnter(picker, { pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('button', { name: '集成专家' }));
  sheet = within(screen.getByRole('dialog', { name: '集成专家' }));
  expect(await sheet.findAllByText('已发给')).toHaveLength(2);
});

it('keeps the live preview and reports when local caching of sent mail is denied', async () => {
  const api = currentApiMock();
  const save = Storage.prototype.setItem;
  const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'muster.sent-mail-previews.v1') throw new DOMException('Fixture quota', 'QuotaExceededError');
    save.call(this, key, value);
  });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    render(workbench(worker('volatile-worker')));
    act(() => api.emit('messages:activity', { ...outgoing, id: 'volatile-mail', from: 'volatile-worker', subject: '本次仍可读' }));
    api.override('sessions.readMailBody', async () => null);
    fireEvent.click(await screen.findByText('已发给'));
    expect(await screen.findByText('本次仍可读')).toBeTruthy();
    expect(await screen.findByText(outgoing.text)).toBeTruthy();
    expect(getTipSnapshot()).toMatchObject({ tone: 'error', text: '已发送邮件的节选无法保存到本机，重开后可能丢失。' });
  } finally {
    denied.mockRestore();
    warning.mockRestore();
  }
});
