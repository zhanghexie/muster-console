/**
 * 设置 → 远程连接 → 「Webhook 触发」小节（T3.2）组件测试：
 * - 未启动/无 hook 路径时展示不可用提示；
 * - hook 地址渲染 + 推荐标记；
 * - 未配置密钥：点「生成密钥」→ setHookSecret(48 位 hex)；
 * - 已配置密钥：明文展示 + 「清除密钥」→ setHookSecret('')；
 * - 「重新生成 Hook 地址」→ rotateHook()；
 * - 公网风险提示常驻。
 * window.api 由 setup.ts 的 api-mock 提供。
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HookAccessSection, RemoteAccessSettings } from '../../src/renderer/src/components/settings/RemoteAccessSettings';
import { DeviceSettings } from '../../src/renderer/src/components/settings/DeviceSettings';
import { currentApiMock } from './helpers/api-mock';
import type { WebAccessStatusInfo } from '../../src/shared/webAccess';
import * as gateway from '../../src/renderer/src/webGatewayEnvironment';

function status(patch: Partial<WebAccessStatusInfo> = {}): WebAccessStatusInfo {
  return {
    running: true,
    port: 7950,
    token: 'web-token-ABC',
    urls: ['http://127.0.0.1:7950/?token=web-token-ABC'],
    qrDataUrl: '',
    disabledReason: '',
    hook: {
      path: '/hook/hookToken_ABCDEFGHIJKLMNOPQRSTUVWX',
      urls: ['http://192.168.1.5:7950/hook/hookToken_ABCDEFGHIJKLMNOPQRSTUVWX'],
      secret: '',
      signatureEnabled: false
    },
    ...patch
  };
}

function install(initial: WebAccessStatusInfo): void {
  currentApiMock().override('webAccess.status', () => Promise.resolve(initial));
  currentApiMock().override('sshWorkspace.hosting', async (enabled = true) => ({
    ok: true, status: { available: true, enabled }
  }));
}

it('only reflects a change to the SSH discovery switch once the host accepts it', async () => {
  const mock = currentApiMock();
  install(status());
  mock.override('sshWorkspace.list', async () => ({ ok: true, profiles: [] }));
  render(<DeviceSettings />);
  expect(await screen.findByRole('button', { name: '添加设备' })).toBeTruthy();
  const toggle = screen.getByRole('checkbox', { name: '允许通过 SSH 自动发现本机' }) as HTMLInputElement;
  await waitFor(() => expect(toggle.checked).toBe(true));
  const user = userEvent.setup();
  await user.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(false));
  expect(mock.mockOf('sshWorkspace.hosting')).toHaveBeenLastCalledWith(false);
  mock.override('sshWorkspace.hosting', async () => ({ ok: false, error: '无法创建发现文件' }));
  await user.click(toggle);
  await screen.findByText('无法创建发现文件');
  expect(toggle.checked).toBe(false);
  expect(mock.mockOf('sshWorkspace.hosting')).toHaveBeenLastCalledWith(true);
});

it('does not fetch the host browser credentials from an SSH workbench', () => {
  const ssh = vi.spyOn(gateway, 'isSshGateway').mockReturnValue(true);
  try {
    install(status());
    const web = vi.spyOn(gateway, 'isWebGateway').mockReturnValue(true);
    render(<><DeviceSettings workspaceId="a" /><RemoteAccessSettings /></>);
    web.mockRestore();
    expect(currentApiMock().mockOf('sshWorkspace.list')).not.toHaveBeenCalled();
    expect(screen.getByText('请在远端电脑的集序桌面端管理远程访问和连接凭据。')).toBeTruthy();
    expect(currentApiMock().mockOf('webAccess.status')).not.toHaveBeenCalled();
    expect(currentApiMock().mockOf('sshWorkspace.hosting')).not.toHaveBeenCalled();
  } finally { ssh.mockRestore(); }
});

it('places the browser connection directly below the phone app and before Channel remote input', async () => {
  const mock = currentApiMock();
  install(status());
  mock.override('messaging.call', async () => ({ ok: true, value: [] }));
  const openChannels = vi.fn();
  render(<RemoteAccessSettings onOpenChannels={openChannels} />);
  await screen.findByText('http://127.0.0.1:7950/?token=web-token-ABC');
  expect(screen.queryByText('旧版飞书连接')).toBeNull();
  expect(document.querySelector('[data-settings-item="feishu-main"]')).toBeNull();
  expect(mock.mockOf('feishu.get')).not.toHaveBeenCalled();
  const app = screen.getByRole('heading', { name: 'Muster 手机 App' }).closest('[data-settings-item]');
  const browser = screen.getByRole('heading', { name: '用网址打开' }).closest('[data-settings-item]');
  expect(app?.nextElementSibling).toBe(browser);
  expect(screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual([
    'Muster 手机 App', '用网址打开', '远程输入', 'Webhook'
  ]);
  expect(mock.mockOf('sshWorkspace.hosting')).not.toHaveBeenCalled();
  await userEvent.setup().click(screen.getByRole('button', { name: '管理 Channels' }));
  expect(openChannels).toHaveBeenCalledOnce();
});

it('regenerates the URL and QR code from the browser connection card', async () => {
  const mock = currentApiMock();
  const original = status({ qrDataUrl: 'data:image/png;base64,b2xk' });
  const rotated = status({
    token: 'new-web-token',
    urls: ['http://127.0.0.1:7950/?token=new-web-token'],
    qrDataUrl: 'data:image/png;base64,bmV3'
  });
  install(original);
  mock.override('webAccess.rotate', async () => ({ ok: true, status: rotated }));
  render(<RemoteAccessSettings />);

  const card = within(await screen.findByRole('region', { name: '用网址打开' }));
  const rotate = card.getByRole('button', { name: '重新生成 Token' });
  expect(rotate.getAttribute('aria-describedby')).toBe(card.getByText('重置后旧网址立即失效，已连接的设备会断开。').id);
  expect(card.getByRole('img', { name: '网页访问二维码' }).getAttribute('src')).toBe(original.qrDataUrl);
  await userEvent.setup().click(rotate);
  await card.findByText(rotated.urls[0]);
  expect(card.queryByText(original.urls[0])).toBeNull();
  expect(card.getByRole('img', { name: '网页访问二维码' }).getAttribute('src')).toBe(rotated.qrDataUrl);
  expect(mock.mockOf('webAccess.rotate')).toHaveBeenCalledOnce();
});

describe('HookAccessSection Webhook 触发（T3.2）', () => {
  it('未启动（hook 无路径）展示不可用提示', async () => {
    install(status({ hook: { path: '', urls: [], secret: '', signatureEnabled: false } }));
    render(<HookAccessSection />);
    expect(await screen.findByText('网页访问未启动，hook 端点不可用')).toBeTruthy();
  });

  it('展示 hook 地址；未配密钥时「生成密钥」写入 48 位 hex', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    install(status());
    render(<HookAccessSection />);

    expect(await screen.findByText('http://192.168.1.5:7950/hook/hookToken_ABCDEFGHIJKLMNOPQRSTUVWX')).toBeTruthy();
    expect(screen.getByText('推荐')).toBeTruthy();
    expect(screen.getByText('未配置（GitLab 必须先配置密钥）')).toBeTruthy();

    mock.override('webAccess.setHookSecret', () => Promise.resolve({ ok: true, status: status() }));
    await user.click(screen.getByRole('button', { name: '生成密钥' }));

    await waitFor(() => expect(mock.mockOf('webAccess.setHookSecret')).toHaveBeenCalledTimes(1));
    const secret = mock.mockOf('webAccess.setHookSecret').mock.calls[0][0] as string;
    expect(secret).toMatch(/^[0-9a-f]{48}$/);
  });

  it('已配密钥：明文展示 + 清除密钥 → setHookSecret("")', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    install(
      status({
        hook: {
          path: '/hook/x',
          urls: ['http://127.0.0.1:7950/hook/x'],
          secret: 'deadbeef'.repeat(6),
          signatureEnabled: true
        }
      })
    );
    render(<HookAccessSection />);

    expect(await screen.findByText('deadbeef'.repeat(6))).toBeTruthy();
    expect(screen.getByText('GitHub 校验签名，GitLab 校验 Secret token；校验失败会拒绝请求。')).toBeTruthy();

    mock.override('webAccess.setHookSecret', () => Promise.resolve({ ok: true, status: status() }));
    await user.click(screen.getByRole('button', { name: '清除密钥' }));
    await waitFor(() =>
      expect(mock.mockOf('webAccess.setHookSecret')).toHaveBeenCalledWith('')
    );
  });

  it('「重新生成 Hook 地址」→ rotateHook；风险提示常驻', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    install(status());
    render(<HookAccessSection />);
    await screen.findByText('http://192.168.1.5:7950/hook/hookToken_ABCDEFGHIJKLMNOPQRSTUVWX');

    expect(
      screen.getByText(
        '风险提示：hook 地址即凭证。若把端口暴露到公网，任何人拿到该地址都能触发任务（任务提示词拥有本机权限）。请保持在内网 / Tailscale 内使用，并配置签名密钥。'
      )
    ).toBeTruthy();

    mock.override('webAccess.rotateHook', () => Promise.resolve({ ok: true, status: status() }));
    await user.click(screen.getByRole('button', { name: '重新生成 Hook 地址' }));
    await waitFor(() => expect(mock.mockOf('webAccess.rotateHook')).toHaveBeenCalledTimes(1));
  });
});

it('requires SSH discovery and independent approval to accept jobs for this workspace', async () => {
  const user = userEvent.setup();
  const api = currentApiMock();
  let receive = 0;
  api.override('sshWorkspace.list', async () => ({ ok: true, profiles: [] }));
  api.override('sshWorkspace.hosting', async (enabled = false) => ({ ok: true, status: { available: true, enabled } }));
  api.override('sshWorkspace.overview', async () => ({ ok: true, overview: {
    source: 'local', workspace: '当前项目', receive, devices: {}
  } }));
  api.override('sshWorkspace.change', async (_, change) => { receive = change.limit; return { ok: true }; });
  render(<DeviceSettings workspaceId="here" />);
  const receiveSwitch = () => screen.getByRole('switch', { name: '允许接收任务' }) as HTMLInputElement;
  await screen.findByText('当前项目');
  expect(receiveSwitch().disabled).toBe(true);
  expect(api.mockOf('sshWorkspace.overview')).toHaveBeenCalledExactlyOnceWith('here', true);
  await user.click(screen.getByRole('checkbox', { name: '允许通过 SSH 自动发现本机' }));
  await waitFor(() => expect(receiveSwitch().disabled).toBe(false));
  await user.click(receiveSwitch());
  expect(api.mockOf('sshWorkspace.change')).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '允许接收' }));
  await waitFor(() => expect(receiveSwitch().checked).toBe(true));
  expect(api.mockOf('sshWorkspace.change')).toHaveBeenCalledExactlyOnceWith('here', { action: 'receive', source: 'local', limit: 2 });
  await user.click(receiveSwitch());
  await waitFor(() => expect(receiveSwitch().checked).toBe(false));
  expect(api.mockOf('sshWorkspace.change')).toHaveBeenLastCalledWith('here', { action: 'receive', source: 'local', limit: 0 });
});

it('limits the current computer independently of repository and discovery permissions', async () => {
  const user = userEvent.setup();
  const api = currentApiMock();
  let limit = 0;
  api.override('sshWorkspace.list', async () => ({ ok: true, profiles: [] }));
  api.override('sshWorkspace.hosting', async () => ({ ok: true, status: { available: true, enabled: false } }));
  api.override('sshWorkspace.overview', async () => ({ ok: true, overview: {
    workspace: 'Project', receive: 0, workspaceLimit: 3, localLimit: limit, devices: {}, message: '没有仓库'
  } }));
  api.override('sshWorkspace.change', async (_, input) => {
    if (input.limit === 2) return { ok: false, error: '保存上限失败' };
    limit = input.limit;
    return { ok: true };
  });
  render(<DeviceSettings workspaceId="here" />);
  const cap = await screen.findByLabelText('本机并发上限');
  await user.click(cap);
  expect(screen.queryByRole('option', { name: '4 项' })).toBeNull();
  await user.click(await screen.findByRole('option', { name: '1 项' }));
  await waitFor(() => expect(cap.textContent).toContain('1 项'));
  expect(api.mockOf('sshWorkspace.change')).toHaveBeenCalledExactlyOnceWith('here', { action: 'limit', limit: 1 });
  await user.click(cap);
  await user.click(await screen.findByRole('option', { name: '2 项' }));
  await screen.findByText('保存上限失败');
  expect(cap.textContent).toContain('1 项');
  await user.click(cap);
  await user.click(await screen.findByRole('option', { name: '跟随工作区（3）' }));
  await waitFor(() => expect(cap.textContent).toContain('跟随工作区'));
  expect(api.mockOf('sshWorkspace.change')).toHaveBeenLastCalledWith('here', { action: 'limit', limit: 0 });
  expect(api.mockOf('sshWorkspace.hosting')).toHaveBeenCalledTimes(1);
  expect(api.mockOf('workspaceFile.patch')).not.toHaveBeenCalled();
});
