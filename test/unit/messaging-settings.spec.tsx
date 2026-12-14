import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChannelsSettingsPanel } from '../../src/renderer/src/components/settings/ChannelsSettingsPanel';
import { currentApiMock } from './helpers/api-mock';

const channels = [
  { key: 'telegram', label: 'Telegram', supported: true },
  { key: 'email', label: '邮箱', supported: true },
  { key: 'imessage', label: 'iMessage', supported: false, reason: 'macos-only' }
];
const snapshot = { bots: [], revision: 1 };

async function openChannelAccounts(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接账号' }));
    // Vite loads this module on demand. Wait for the actual lazy import so
    // cold-runner compilation does not consume the subsequent DOM wait.
    await import('../../src/renderer/src/components/settings/ChannelAccountsPanel');
  });
}

it('opens the messaging settings on demand and submits credentials through the channel IPC', async () => {
  const api = currentApiMock();
  api.override('messaging.status', async () => ({ state: 'ready', channels }));
  api.override('webAccess.status', async () => ({ running: false, urls: [], hook: null }));
  let connectedSnapshot: { revision: number; bots: { botId: string; connected: boolean; bot: { name: string } }[] } = snapshot;
  api.override('messaging.call', async (_channel, method) => {
    if (_channel === 'channels') return { ok: true, value: [] };
    if (method === 'bot.bind-credentials') {
      connectedSnapshot = {
        bots: [{ botId: 'fixture-bot', connected: true, bot: { name: '验收机器人' } }],
        revision: 2
      };
    }
    return { ok: true, value: connectedSnapshot };
  });

  render(<ChannelsSettingsPanel workspaceId="ws" />);
  expect(api.mockOf('messaging.status')).not.toHaveBeenCalled();
  await openChannelAccounts();
  fireEvent.click(await screen.findByRole('button', { name: '填写 Bot Token' }));
  const token = screen.getByLabelText('Bot Token');
  expect(token.getAttribute('type')).toBe('password');
  fireEvent.change(token, { target: { value: 'offline-fixture-token' } });
  fireEvent.click(screen.getByRole('button', { name: '绑定并连接' }));

  await waitFor(() => expect(api.mockOf('messaging.call')).toHaveBeenCalledWith(
    'telegram', 'bot.bind-credentials', { token: 'offline-fixture-token' }, expect.any(String)
  ));
  const botName = await screen.findByText('验收机器人', { exact: true, selector: 'h3' });
  expect(botName.closest('article')?.getAttribute('data-bot-id')).toBe('fixture-bot');
  expect(screen.queryByLabelText('Bot Token')).toBeNull();
  expect(api.mockOf('messaging.call').mock.calls.some(([, method]) => method === 'remote.begin')).toBe(false);
});

it('selects a provider from the Channels account page and explains iMessage restrictions', async () => {
  const api = currentApiMock();
  api.override('messaging.status', async () => ({ state: 'ready', channels }));
  api.override('messaging.call', async (channel) => ({ ok: true, value: channel === 'channels' ? [] : snapshot }));
  render(<ChannelsSettingsPanel workspaceId="ws" />);
  await openChannelAccounts();
  const select = await screen.findByRole('button', { name: '选择消息服务' });
  fireEvent.keyDown(select, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'iMessage' }));
  expect(await screen.findByText('iMessage 仅在 macOS 上通过「信息」应用连接。')).toBeTruthy();
  expect(api.mockOf('messaging.call').mock.calls.every(([channel]) => channel !== 'imessage')).toBe(true);
});

it('manages a previously connected WeChat account from Channels without opening old account pairing', async () => {
  const api = currentApiMock();
  const botId = 'fixture-wechat';
  const wechat = {
    revision: 2,
    bots: [{ botId, connected: true, bot: { name: '微信验收账号' }, workspace: '/fixture-workspace',
      agentPreset: 'fixture-agent-preset', model: { provider: 'test', model: 'fixture-agent-model' } }]
  };
  api.override('messaging.status', async () => ({ state: 'ready', channels: [{ key: 'weixin', label: '微信', supported: true }] }));
  api.override('messaging.call', async channel => ({ ok: true, value: channel === 'channels' ? [] : wechat }));
  const view = render(<ChannelsSettingsPanel workspaceId="ws" />);
  await openChannelAccounts();

  expect(await screen.findByText('微信验收账号', { exact: true, selector: 'h3' })).toBeTruthy();
  const toggle = screen.getByRole('button', { name: '展开账号管理' });
  const details = document.getElementById(toggle.getAttribute('aria-controls')!);
  expect(details?.hasAttribute('inert')).toBe(true);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(await screen.findByRole('button', { name: '移除接入' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '生成绑定码' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起账号管理' }));
  expect(details?.hasAttribute('inert')).toBe(true);
  expect(view.container.textContent).not.toMatch(/工作目录|上下文增强|思考强度|Agent 预设|fixture-agent-model/);
  expect(api.mockOf('messaging.call').mock.calls.some(([, method]) => method.startsWith('remote.'))).toBe(false);
});

it('cancels the provider IPC request when returning to Channels', async () => {
  const api = currentApiMock();
  api.override('messaging.status', async () => ({ state: 'ready', channels }));
  api.override('messaging.call', channel => channel === 'channels' ? Promise.resolve({ ok: true, value: [] }) : new Promise(() => {}));
  api.override('messaging.cancel', async () => ({ ok: true }));
  render(<ChannelsSettingsPanel workspaceId="ws" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '连接账号' })); });
  await waitFor(() => expect(api.mockOf('messaging.call').mock.calls.find(([channel]) => channel === 'telegram')).toBeTruthy());
  const request = api.mockOf('messaging.call').mock.calls.find(([channel]) => channel === 'telegram')!;
  expect(request[3]).toMatch(/^[\da-f-]{36}$/i);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '返回 Channels' })); });
  expect(api.mockOf('messaging.cancel')).toHaveBeenCalledWith(request[3]);
});

it('reports a status read failure and retries the account inventory', async () => {
  const api = currentApiMock();
  api.override('messaging.status', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ state: 'ready', channels }));
  api.override('messaging.call', async (channel) => ({ ok: true, value: channel === 'channels' ? [] : snapshot }));
  render(<ChannelsSettingsPanel workspaceId="ws" />);
  fireEvent.click(screen.getByRole('button', { name: '连接账号' }));
  expect((await screen.findByRole('alert')).textContent).toContain('无法获取消息渠道状态');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '填写 Bot Token' });
});

it.each([
  { key: 'qq', label: 'QQ', id: 'AppID', secret: 'AppSecret', payload: { appId: 'bot', appSecret: 'fixture' } },
  { key: 'wecom', label: '企业微信', id: 'Bot ID', secret: 'Secret', payload: { botId: 'bot', secret: 'fixture' } }
])('$label 取消扫码后仍能手动绑定并管理正确的机器人', async ({ key, label, id, secret, payload }) => {
  const api = currentApiMock();
  api.override('messaging.status', async () => ({ state: 'ready', channels: [{ key, label, supported: true }] }));
  let bound = false;
  api.override('messaging.call', async (channel, method) => {
    if (channel === 'channels') return { ok: true, value: [] };
    if (method === 'provision.begin') return { ok: true, value: { status: 'pending', attemptId: 'scan-1' } };
    if (method === 'bot.bind-credentials') bound = true;
    const bots = [{ botId: 'fixture', connected: true, bot: { name: '测试账号' } }];
    if (method === 'bot.reconnect') return { ok: true, value: { bots, testMessage: { sent: true } } };
    return { ok: true, value: bound ? { bots } : snapshot };
  });
  const view = render(<ChannelsSettingsPanel workspaceId="ws" />);
  await openChannelAccounts();
  fireEvent.click(await screen.findByRole('button', { name: /扫码接入.*机器人/ }));
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  expect(api.mockOf('messaging.call')).toHaveBeenCalledWith(key, 'provision.cancel', { attemptId: 'scan-1' }, expect.any(String));
  await waitFor(() => expect(screen.queryByText('重新生成二维码')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: /使用 .*绑定/ }));
  fireEvent.change(screen.getByLabelText(id), { target: { value: 'bot' } });
  fireEvent.change(screen.getByLabelText(secret), { target: { value: 'fixture' } });
  fireEvent.click(screen.getByRole('button', { name: '绑定并连接' }));
  await screen.findByText('测试账号', { selector: 'h3' });
  expect(api.mockOf('messaging.call')).toHaveBeenCalledWith(key, 'bot.bind-credentials', payload, expect.any(String));
  fireEvent.click(screen.getByRole('button', { name: '展开账号管理' }));
  fireEvent.click(await screen.findByRole('button', { name: '检查连接' }));
  const feedback = key === 'qq' ? '测试消息已发送，请到对应机器人会话中确认。' : '企业微信连接检查完成，测试消息已发送。';
  await screen.findByText(feedback, { selector: '.dim-cardFeedback' });
  expect(api.mockOf('messaging.call')).toHaveBeenCalledWith(key, 'bot.reconnect', { botId: 'fixture', sendTest: true }, expect.any(String));
  fireEvent.click(await screen.findByRole('button', { name: '移除接入' }));
  expect(screen.getByRole('alertdialog').textContent).toContain(key === 'qq' ? '腾讯平台' : '企业微信平台');
  expect(document.querySelectorAll(`style[data-plugin-css="muster-channel-${key}-settings"]`)).toHaveLength(1);
  view.unmount();
  expect(document.querySelector(`style[data-plugin-css="muster-channel-${key}-settings"]`)).toBeNull();
});

it.each(['qq', 'wecom'])('%s 恢复已有扫码任务，退出设置时取消在途轮询', async key => {
  const api = currentApiMock();
  api.override('messaging.status', async () => ({ state: 'ready', channels: [{ key, label: key, supported: true }] }));
  api.override('messaging.cancel', async () => ({ ok: true }));
  const provisioning = { attemptId: 'restored', status: 'pending', pollIntervalMs: 500 };
  api.override('messaging.call', async (channel, method) => {
    if (channel === 'channels') return { ok: true, value: [] };
    if (method === 'provision.poll') return new Promise<never>(() => {});
    return { ok: true, value: { ...snapshot, provisioning } };
  });
  const view = render(<ChannelsSettingsPanel workspaceId="ws" />);
  await openChannelAccounts();
  await screen.findByRole('button', { name: '重新生成二维码' });
  const polls = () => api.mockOf('messaging.call').mock.calls.filter(([, method]) => method === 'provision.poll');
  await waitFor(() => expect(polls()).toHaveLength(1), { timeout: 2500 });
  const [provider, , args, requestId] = polls()[0];
  expect([provider, args]).toEqual([key, { attemptId: 'restored' }]);
  view.unmount();
  expect(api.mockOf('messaging.cancel')).toHaveBeenCalledWith(requestId);
});
