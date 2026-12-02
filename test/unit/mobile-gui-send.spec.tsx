import React from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createGuiUserMessage, type GuiChatMessage } from '../../src/shared/guiWorker';
import type { SessionMeta } from '../../src/shared/types';
import { ChatPage } from '../../src/renderer/src/mobile/pages/ChatPage';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';
import { findAppTip, renderWithAppTips } from './helpers/app-tips';
import { overrideGuiHistory } from './helpers/gui-history-range';

const workspace = { id: 'mobile-send-ws', name: 'Mobile send', path: '/work/mobile-send', openedAt: 1 };

async function openChat(id: string, { busy = false, messages = [] as GuiChatMessage[] } = {}) {
  const api = currentApiMock();
  const session: SessionMeta = {
    id, type: 'terminal', runtime: 'pi', launchKind: 'agent', name: 'Mobile Worker',
    workspaceId: workspace.id, createdAt: 1, lastUsedAt: 1, status: 'running', lifecycle: 'idle'
  };
  const workspaces = { workspaces: [workspace], activeWorkspaceId: workspace.id };
  api.mockOf('config.get').mockResolvedValue({ ...workspaces, locale: 'zh-CN' });
  api.mockOf('workspaces.list').mockResolvedValue(workspaces);
  api.mockOf('sessions.list').mockResolvedValue({ sessions: [session], activeId: id });
  api.mockOf('runtimes.list').mockResolvedValue([{ id: 'pi', label: 'Pi', enabled: true, surface: 'chat' }]);
  api.mockOf('sessions.sendMessage').mockResolvedValue({ ok: true, receipt: 'stored' });
  overrideGuiHistory(api, () => ({ messages, busy, mode: 'auto' }));
  renderWithAppTips(<ChatPage wsId={workspace.id} cwd={workspace.path} target={{ kind: 'session', sessionId: id }}
    active onBack={() => {}} onOpenFiles={() => {}} />, { wrapper: StoreProvider });
  await waitFor(() => expect(screen.getByRole('textbox').getAttribute('contenteditable')).toBe('true'));
  return screen.getByRole('textbox');
}

it('sends a mobile GUI text draft through ordinary user input', async () => {
  const api = currentApiMock();
  const user = userEvent.setup();
  api.mockOf('agentSession.send').mockResolvedValue({ ok: true });
  const editor = await openChat('mobile-idle');
  await user.type(editor, 'Continue the task');
  await user.click(screen.getByRole('button', { name: '发送' }));
  expect(api.mockOf('agentSession.send')).toHaveBeenCalledExactlyOnceWith(
    'mobile-idle', 'Continue the task', undefined, { steerOnBusy: false }
  );
  expect(api.mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
  await waitFor(() => expect(editor.getAttribute('data-empty')).toBe('true'));
});

it('shows the automatic queue for an ordinary send while the mobile GUI session is busy', async () => {
  const api = currentApiMock();
  const user = userEvent.setup();
  const id = 'mobile-busy';
  const text = 'Next instruction';
  api.mockOf('agentSession.send').mockImplementation(async () => {
    api.emit('agentSession:event', { sessionId: id, kind: 'sync', messages: [
      createGuiUserMessage({ id: 'queued-mobile', text, ts: Date.now(), queued: true })
    ] });
    return { ok: true, queued: true, queueDepth: 1 };
  });
  const editor = await openChat(id, { busy: true });
  await waitFor(() => expect(editor.getAttribute('aria-placeholder')).toBe('Agent 正在工作，输入内容发送后将排队…'));
  await user.type(editor, text);
  await user.keyboard('{Enter}');
  expect(api.mockOf('agentSession.send')).toHaveBeenCalledExactlyOnceWith(id, text, undefined, { steerOnBusy: false });
  expect(api.mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
  const queue = await screen.findByRole('list', { name: '自动发送' });
  expect(within(queue).getByRole('listitem').textContent).toContain(text);
  expect(document.querySelector('.chat-list')?.textContent).not.toContain(text);
  await waitFor(() => expect(editor.getAttribute('data-empty')).toBe('true'));
});

it('passes a pasted image and text to the same chat adapter', async () => {
  const api = currentApiMock();
  const user = userEvent.setup();
  api.mockOf('agentSession.send').mockResolvedValue({ ok: true });
  const editor = await openChat('mobile-image');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const image = new File([Uint8Array.from(atob(png), char => char.charCodeAt(0))], 'sample.png', { type: 'image/png' });
  fireEvent.paste(editor, { clipboardData: {
    items: [{ kind: 'file', type: image.type, getAsFile: () => image }], getData: () => ''
  } });
  await screen.findByRole('img', { name: 'sample.png' });
  await user.type(editor, 'Look at this');
  await user.click(screen.getByRole('button', { name: '发送' }));
  expect(api.mockOf('agentSession.send')).toHaveBeenCalledExactlyOnceWith('mobile-image', 'Look at this', [
    expect.objectContaining({ data: png, mimeType: 'image/png', name: 'sample.png' })
  ], { steerOnBusy: false });
  expect(api.mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
});

it.each([
  { id: 'mobile-host-rejected', error: '队列已满，请重试', rejected: false },
  { id: 'mobile-ws-disconnected', error: 'WebSocket 已断开', rejected: true }
])('keeps the draft and displays the send failure ($id)', async ({ id, error, rejected }) => {
  const api = currentApiMock();
  const user = userEvent.setup();
  const send = api.mockOf('agentSession.send');
  if (rejected) send.mockRejectedValue(new Error(error));
  else send.mockResolvedValue({ ok: false, error });
  const editor = await openChat(id);
  await user.type(editor, 'Keep this draft');
  await user.click(screen.getByRole('button', { name: '发送' }));
  expect((await findAppTip()).textContent).toContain(error);
  expect(editor.textContent).toBe('Keep this draft');
  expect(api.mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
});

it('still sends mail when the user explicitly chooses it after an unsupported steer', async () => {
  const api = currentApiMock();
  const user = userEvent.setup();
  const id = 'mobile-explicit-mail';
  const text = 'Send as mail';
  api.mockOf('agentSession.send').mockResolvedValue({ ok: true, steerUnsupported: true });
  await openChat(id, { busy: true, messages: [createGuiUserMessage({ id: 'queued', text, ts: 1, queued: true })] });
  const queue = await screen.findByRole('list', { name: '自动发送' });
  await user.click(within(queue).getByRole('button', { name: '立即发送' }));
  const sendMail = await screen.findByRole('button', { name: '发到 AI 邮箱' });
  expect(api.mockOf('agentSession.send')).toHaveBeenCalledExactlyOnceWith(
    id, text, undefined, { steerOnBusy: true }
  );
  expect(api.mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
  await user.click(sendMail);
  await waitFor(() => expect(api.mockOf('sessions.sendMessage')).toHaveBeenCalledExactlyOnceWith({ sessionId: id, text }));
});
