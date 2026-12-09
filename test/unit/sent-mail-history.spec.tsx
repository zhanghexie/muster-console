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
  api.override('agentSession.historyRange', async () => ({
    messages: [{
      id: 'read-inbox', role: 'assistant', parts: [], ts: outgoing.ts - 1000,
      displayItems: [{ id: 'mail-inbox', kind: 'mail', anchorPartIndex: 0, pages: [{
        key: 'source-workspace:incoming:0', text: '已经收到的正文。', subject: '审查请求', offset: 0,
        sender: { sessionId: 'parent', name: '上游 Worker' },
      }] }],
    }],
    before: 0, total: 1, hasEarlier: false, busy: false, mode: 'standard',
  }));
  const { rerender } = render(workbench(worker(outgoing.from)));
  expect(await screen.findByText('上游 Worker · 来信 · 审查请求')).toBeTruthy();
  act(() => api.emit('messages:departure', { requestId: 'request', viewportId: 'viewport', letter: outgoing }));
  expect(screen.queryByRole('button', { name: /已发送.*交付说明/ })).toBeNull();

  act(() => {
    api.emit('messages:activity', outgoing);
    api.emit('messages:activity', outgoing);
    api.emit('messages:activity', { ...outgoing, id: 'incoming-preview', from: 'inbound-only', to: outgoing.from, subject: '实时来信' });
  });
  const summary = await screen.findByRole('button', { name: /已发送.*调度.*交付说明/ });
  expect(summary.querySelector('time')?.dateTime).toBe('2026-12-08T09:15:00.000Z');
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText(outgoing.text)).toBeNull();
  expect(screen.queryByText('实时来信')).toBeNull();
  fireEvent.click(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(outgoing.text)).toBeTruthy();
  expect(summary.textContent).toContain('信件节选');
  fireEvent.click(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  await waitFor(() => expect(screen.queryByText(outgoing.text)).toBeNull());
  expect(screen.getByText('已经收到的正文。')).toBeTruthy();

  rerender(workbench(worker('another-worker')));
  expect(screen.queryByRole('button', { name: /已发送.*交付说明/ })).toBeNull();
  rerender(workbench(worker(outgoing.from)));
  expect(await screen.findByRole('button', { name: /已发送.*交付说明/ })).toBeTruthy();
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
    const workerSummary = await screen.findByRole('button', { name: /Sent.*集成 Worker.*Worker 交付/ });
    expect(workerSummary.textContent).not.toContain('Dispatcher');
    fireEvent.click(screen.getByRole('button', { name: 'Earlier sent mail (1)' }));
    const schedulerSummary = await screen.findByRole('button', { name: /Sent.*Dispatcher.*交付说明/ });
    expect(schedulerSummary.textContent).not.toContain('验收调度');
  } finally {
    await act(async () => { applyLocaleSetting('zh-CN'); });
  }
});

it('retains confirmed sends for an expert while their panel is closed and can reopen older entries', async () => {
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
  expect(await sheet.findByRole('button', { name: /已发送.*检查完毕/ })).toBeTruthy();
  expect(sheet.queryByRole('button', { name: /已发送.*检查计划/ })).toBeNull();
  fireEvent.click(sheet.getByRole('button', { name: /更早的已发送邮件/ }));
  fireEvent.click(sheet.getByRole('button', { name: /已发送.*检查计划/ }));
  expect(sheet.getByText('第一封。')).toBeTruthy();
  expect(sheet.queryByText(/信件节选/)).toBeNull();

  fireEvent.click(sheet.getByRole('button', { name: '关闭专家详情' }));
  fireEvent.pointerEnter(picker, { pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('button', { name: '集成专家' }));
  sheet = within(screen.getByRole('dialog', { name: '集成专家' }));
  expect(await sheet.findByRole('button', { name: /已发送.*检查完毕/ })).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: /已发送.*本次仍可读/ })).toBeTruthy();
    expect(getTipSnapshot()).toMatchObject({ tone: 'error', text: '已发送邮件的节选无法保存到本机，重开后可能丢失。' });
  } finally {
    denied.mockRestore();
    warning.mockRestore();
  }
});
