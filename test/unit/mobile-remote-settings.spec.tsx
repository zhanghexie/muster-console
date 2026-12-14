import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MobileRemoteSettings } from '../../src/renderer/src/components/settings/MobileRemoteSettings';
import { MOTION } from '../../src/renderer/src/components/motion';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { applyLocaleSetting } from '../../src/shared/i18n';
import type { MobileRemoteStatus } from '../../src/shared/mobileRemoteAccess';
import { formatMobilePairingCode } from '../../packages/mobile-protocol/wire';
import { currentApiMock } from './helpers/api-mock';

const PHONE = {
  id: '9b4e27337057622596711e770cc6a98a',
  name: 'Test iPhone',
  connected: true,
  pairedAt: 1796000000000
};
const STATUS: MobileRemoteStatus = { running: true, canPair: true, disabledReason: '', devices: [] };
const ID = '71b91a62693481381fa0c612c7204731';
const HTTPS = 'https://official.example.test/mobile/v1/connect';
const LAN = 'http://192.168.1.20:7950/mobile/v1/connect';
const QR = 'data:image/png;base64,YWJj';
const linkFor = (endpoint: string) => formatMobilePairingCode({
  endpoint, pairingId: 'A'.repeat(43), exchangeToken: 'B'.repeat(42) + 'A'
})!;
const LINK = linkFor(HTTPS);

function inviteResult(status: MobileRemoteStatus, endpoint = HTTPS, expiresAt = Date.now() + 60_000, id = ID) {
  status.pendingInviteId = id;
  return { ok: true as const, status: { ...status }, invite: { id, endpoint, link: linkFor(endpoint), expiresAt, qrDataUrl: QR } };
}

function mockQrInvite(expiresAt = Date.now() + 60_000) {
  const api = currentApiMock();
  const status = { ...STATUS };
  api.override('mobileRemote.status', async () => ({ ...status }));
  api.override('mobileRemote.createInvite', async () => inviteResult(status, HTTPS, expiresAt));
}

describe('Native mobile pairing in desktop settings', () => {
  it('generates the first official pairing code with no configuration and keeps self-hosting optional', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    const status: MobileRemoteStatus = { ...STATUS, rendezvousSettings: { source: 'official', hasKey: false } };
    api.override('mobileRemote.status', async () => ({ ...status }));
    api.override('mobileRemote.createInvite', async () => inviteResult(status));
    render(<MobileRemoteSettings active />);
    const advanced = await screen.findByText('自托管信令');
    expect(screen.queryByLabelText('部署密钥')).toBeNull();
    await user.click(screen.getByRole('button', { name: '生成配对码' }));
    expect(await screen.findByRole('img', { name: '手机 App 配对二维码' })).toBeTruthy();
    expect(screen.getByLabelText('手机配对链接')).toHaveProperty('value', LINK);
    expect(api.mockOf('mobileRemote.saveRendezvous')).not.toHaveBeenCalled();
    await user.click(advanced);
    expect(await screen.findByLabelText('部署密钥')).toBeTruthy();
  });

  it('labels a LAN-only invite when the official route is unavailable', async () => {
    const api = currentApiMock();
    const status: MobileRemoteStatus = {
      ...STATUS, rendezvousSettings: { source: 'official', hasKey: false }, rendezvousReady: false
    };
    api.override('mobileRemote.status', async () => ({ ...status }));
    api.override('mobileRemote.createInvite', async () => inviteResult(status, LAN));
    render(<MobileRemoteSettings active />);
    await screen.findByText('自托管信令');
    await userEvent.setup().click(screen.getByRole('button', { name: '生成配对码' }));
    expect(await screen.findByText('这个配对码仅限局域网。公网信令恢复后可以重新生成。')).toBeTruthy();
  });

  it('links to the localized GitHub guide without submitting or clearing the draft', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    api.override('mobileRemote.status', async () => ({
      ...STATUS, rendezvousSettings: { source: 'official', hasKey: false }
    }));
    render(<MobileRemoteSettings active />);
    await user.click(await screen.findByText('自托管信令'));
    const address = screen.getByLabelText('公网信令地址');
    const key = screen.getByLabelText('部署密钥');
    await user.type(address, 'https://signal.example.test');
    await user.type(key, 'a'.repeat(32));
    const guide = screen.getByRole('link', { name: '查看自托管指南' });
    const base = 'https://github.com/zhanghexie/muster-console/blob/main/apps/mobile-signaling/';
    expect(guide.getAttribute('href')).toBe(base + 'SELF-HOSTING.zh-CN.md');
    expect(guide.getAttribute('target')).toBe('_blank');
    expect(guide.getAttribute('rel')).toContain('noreferrer');
    await user.click(guide);
    expect(screen.queryByText(/MUSTER_MOBILE_RENDEZVOUS_KEY/)).toBeNull();
    try {
      act(() => { applyLocaleSetting('en'); });
      expect(screen.getByRole('link', { name: 'Self-hosting guide' }).getAttribute('href')).toBe(base + 'SELF-HOSTING.md');
    } finally {
      act(() => { applyLocaleSetting('zh-CN'); });
    }
    expect(address).toHaveProperty('value', 'https://signal.example.test');
    expect(key).toHaveProperty('value', 'a'.repeat(32));
    expect(api.mockOf('mobileRemote.saveRendezvous')).not.toHaveBeenCalled();
    expect(api.mockOf('mobileRemote.createInvite')).not.toHaveBeenCalled();
  });

  it('creates an on-demand QR, copies the invite and revokes exactly the selected phone', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    let status = { ...STATUS, devices: [PHONE] };
    api.override('mobileRemote.status', async () => status);
    api.override('mobileRemote.createInvite', async () => inviteResult(status));
    api.override('mobileRemote.revoke', async () => {
      status = STATUS;
      return { ok: true, status };
    });
    render(<MobileRemoteSettings active />);
    const pairButton = await screen.findByRole('button', { name: '生成配对码' });
    expect(screen.queryByRole('img')).toBeNull();

    await waitFor(() => expect(pairButton.getAttribute('aria-disabled')).toBe('false'));
    await user.click(pairButton);
    expect(await screen.findByRole('img', { name: '手机 App 配对二维码' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '手机配对链接' })).toHaveProperty('value', LINK);
    await user.click(screen.getByRole('button', { name: '复制配对链接' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('已复制配对链接。'));
    expect((await navigator.clipboard.readText())).toBe(LINK);
    expect(screen.getByText('已连接')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '撤销授权 · Test iPhone' }));
    expect(api.mockOf('mobileRemote.revoke').mock.calls).toEqual([[PHONE.id]]);
    await screen.findByText('还没有配对的手机。');
    expect(screen.queryByRole('button', { name: '撤销授权 · Test iPhone' })).toBeNull();
    expect(document.activeElement).toBe(pairButton);
  });

  it('switches a live QR to the chosen LAN endpoint and cancels only the replacement code', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    const status: MobileRemoteStatus = { ...STATUS, pairingEndpoints: [HTTPS, LAN] };
    api.override('mobileRemote.status', async () => ({ ...status }));
    const replacementId = 'd'.repeat(32);
    api.override('mobileRemote.createInvite', async (endpoint = HTTPS) =>
      inviteResult(status, endpoint, undefined, endpoint === LAN ? replacementId : ID));
    api.override('mobileRemote.cancelInvite', async () => {
      delete status.pendingInviteId;
      return { ok: true, status: { ...status } };
    });
    render(<MobileRemoteSettings active />);
    await user.click(await screen.findByRole('button', { name: '生成配对码' }));
    expect((await screen.findByRole('textbox', { name: '手机配对链接' }) as HTMLInputElement).value).toBe(LINK);
    await user.click(screen.getByRole('button', { name: '配对地址' }));
    expect(await screen.findByRole('option', { name: 'https://official.example.test' })).toBeTruthy();
    await user.click(await screen.findByRole('option', { name: 'http://192.168.1.20:7950' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: '手机配对链接' })).toHaveProperty('value', linkFor(LAN)));
    expect(api.mockOf('mobileRemote.createInvite').mock.calls).toEqual([[undefined], [LAN]]);
    expect(status.pendingInviteId).toBe(replacementId);
    await user.click(await screen.findByRole('button', { name: '取消配对码' }));
    expect(api.mockOf('mobileRemote.cancelInvite')).toHaveBeenCalledWith(replacementId);
    expect(await screen.findByText('配对码已取消。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '放大二维码' })).toBeNull();
  });

  it('explains an unavailable listener and never creates an invite while pairing is unavailable', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    api.override('mobileRemote.status', async () => ({
      ...STATUS, canPair: false, disabledReason: '当前监听地址不支持手机配对，请检查远程网关的监听地址。'
    }));
    render(<MobileRemoteSettings active />);
    await screen.findByText('当前监听地址不支持手机配对，请检查远程网关的监听地址。');
    const button = screen.getByRole('button', { name: '生成配对码' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await user.click(button);
    expect(api.mockOf('mobileRemote.createInvite')).not.toHaveBeenCalled();
  });

  it('saves the signal origin and key via the desktop API and clears the key from the form', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    const origin = 'https://pairing.example.test';
    const key = 'a'.repeat(48);
    let status: MobileRemoteStatus = { ...STATUS, rendezvousSettings: { source: 'none', hasKey: false } };
    api.override('mobileRemote.status', async () => status);
    api.override('mobileRemote.saveRendezvous', async () => {
      status = { ...STATUS, rendezvousSettings: { source: 'saved', origin, hasKey: true } };
      return { ok: true, status };
    });
    render(<MobileRemoteSettings active />);

    const address = await screen.findByRole('textbox', { name: '公网信令地址' });
    const secret = screen.getByLabelText('部署密钥');
    expect(screen.queryByText('请输入部署密钥。')).toBeNull();
    await user.type(address, origin);
    await user.click(screen.getByRole('button', { name: '保存公网配置' }));
    expect(api.mockOf('mobileRemote.saveRendezvous')).not.toHaveBeenCalled();
    expect(await screen.findByText('请输入部署密钥。')).toBeTruthy();
    expect(secret.getAttribute('aria-invalid')).toBe('true');

    await user.type(secret, key);
    await user.keyboard('{Enter}');
    expect(await screen.findByText('公网信令配置已保存。')).toBeTruthy();
    expect(api.mockOf('mobileRemote.saveRendezvous').mock.calls).toEqual([[{ origin, key }]]);
    expect(screen.getByLabelText('部署密钥')).toHaveProperty('value', '');
    expect(address).toHaveProperty('value', origin);
  });

  it('preserves a saved key only for the same origin and clears the saved configuration explicitly', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    const origin = 'https://pairing.example.test';
    let status: MobileRemoteStatus = { ...STATUS, rendezvousSettings: { source: 'saved', origin, hasKey: true } };
    api.override('mobileRemote.status', async () => status);
    api.override('mobileRemote.saveRendezvous', async (change) => {
      if (change === null) status = { ...STATUS, rendezvousSettings: { source: 'none', hasKey: false } };
      return { ok: true, status };
    });
    render(<MobileRemoteSettings active />);

    const address = await screen.findByRole('textbox', { name: '公网信令地址' });
    await user.clear(address);
    await user.type(address, 'https://other.example.test');
    await user.click(screen.getByRole('button', { name: '保存公网配置' }));
    expect(api.mockOf('mobileRemote.saveRendezvous')).not.toHaveBeenCalled();
    expect(await screen.findByText('请输入部署密钥。')).toBeTruthy();
    await user.clear(address);
    await user.type(address, `${origin}/`);
    await user.click(screen.getByRole('button', { name: '保存公网配置' }));
    expect(await screen.findByText('公网信令配置已保存。')).toBeTruthy();
    expect(api.mockOf('mobileRemote.saveRendezvous').mock.calls).toEqual([[{ origin: `${origin}/` }]]);

    await user.click(screen.getByRole('button', { name: '移除公网配置' }));
    expect(await screen.findByText('已移除本机公网信令配置。')).toBeTruthy();
    expect(api.mockOf('mobileRemote.saveRendezvous').mock.calls.at(-1)).toEqual([null]);
    expect(address).toHaveProperty('value', '');
  });

  it('shows environment-managed configuration without an editor or the key', async () => {
    currentApiMock().override('mobileRemote.status', async () => ({
      ...STATUS,
      rendezvousSettings: { source: 'environment', origin: 'https://managed.example.test', hasKey: true }
    }));
    render(<MobileRemoteSettings active />);
    expect(await screen.findByText('由桌面启动环境管理。')).toBeTruthy();
    expect(screen.getByRole('link', { name: '查看自托管指南' }).getAttribute('href')).toMatch(/SELF-HOSTING\.zh-CN\.md$/);
    expect(screen.getByText('https://managed.example.test')).toBeTruthy();
    expect(screen.queryByLabelText('部署密钥')).toBeNull();
    expect(screen.queryByRole('button', { name: '移除公网配置' })).toBeNull();
  });
});

describe('Mobile pairing QR preview', () => {
  const prototype = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(prototype, 'showModal');
  const close = Object.getOwnPropertyDescriptor(prototype, 'close');

  beforeAll(() => {
    // jsdom has no modal top layer. Browser verification covers native focus and dismissal.
    Object.defineProperties(prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } }
    });
  });

  afterAll(() => {
    if (showModal) Object.defineProperty(prototype, 'showModal', showModal);
    else Reflect.deleteProperty(prototype, 'showModal');
    if (close) Object.defineProperty(prototype, 'close', close);
    else Reflect.deleteProperty(prototype, 'close');
  });

  async function openQr() {
    const user = userEvent.setup();
    mockQrInvite();
    render(<KeybindingProvider><MobileRemoteSettings active /></KeybindingProvider>);
    const generate = screen.getByRole('button', { name: '生成配对码' });
    await waitFor(() => expect(generate.getAttribute('aria-disabled')).toBe('false'));
    await user.click(generate);
    const image = await screen.findByRole('img', { name: '手机 App 配对二维码' });
    const trigger = screen.getByRole('button', { name: '放大二维码' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: '手机 App 配对二维码' });
    return { image, trigger, dialog, user };
  }

  it('shows the original QR bitmap and closes without regenerating the invite', async () => {
    const { image, trigger, dialog, user } = await openQr();
    expect(within(dialog).getByRole('img').getAttribute('src')).toBe(image.getAttribute('src'));
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger.isConnected).toBe(true);
    expect(currentApiMock().mockOf('mobileRemote.createInvite')).toHaveBeenCalledTimes(1);
  });

  it('dismisses the preview via Escape, keeping the pairing card', async () => {
    const { trigger, user } = await openQr();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger.isConnected).toBe(true);
  });

  it('light-dismisses outside the dialog and keeps clicks inside the QR open', async () => {
    const { dialog, user } = await openQr();
    await user.click(within(dialog).getByRole('img'));
    expect(screen.getByRole('dialog')).toBe(dialog);
    // Exercise the fallback used by Chromium versions without closedby.
    fireEvent.pointerDown(dialog, { button: 0, clientX: -1, clientY: -1 });
    fireEvent.click(dialog, { clientX: -1, clientY: -1 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('dismisses the preview when the one-time invite expires', async () => {
    vi.useFakeTimers();
    try {
      mockQrInvite(Date.now() + 1_000);
      await act(async () => { render(<MobileRemoteSettings active />); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成配对码' })); });
      fireEvent.click(screen.getByRole('button', { name: '放大二维码' }));
      expect(screen.getByRole('dialog')).toBeTruthy();
      act(() => vi.advanceTimersByTime(1_000));
      act(() => vi.advanceTimersByTime(MOTION.exitMs + 100));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: '放大二维码' })).toBeNull();
      expect(screen.getByRole('status').textContent).toBe('配对码已过期，请重新生成。');
    } finally {
      vi.useRealTimers();
    }
  });
});
