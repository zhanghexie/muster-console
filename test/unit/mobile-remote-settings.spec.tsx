import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MobileRemoteSettings } from '../../src/renderer/src/components/settings/MobileRemoteSettings';
import type { MobileRemoteStatus } from '../../src/shared/mobileRemoteAccess';
import { currentApiMock } from './helpers/api-mock';

const PHONE = {
  id: '9b4e27337057622596711e770cc6a98a',
  name: 'Test iPhone',
  connected: true,
  pairedAt: 1796000000000
};
const STATUS: MobileRemoteStatus = { running: true, canPair: true, disabledReason: '', devices: [] };
const LINK = 'muster-mobile://pair?id=71b91a62693481381fa0c612c7204731';

describe('Native mobile pairing in desktop settings', () => {
  it('generates the first official pairing code with no configuration and keeps self-hosting optional', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    const link = `${LINK}&endpoint=${encodeURIComponent('https://official.example.test/mobile/v1/connect')}`;
    api.override('mobileRemote.status', async () => ({
      ...STATUS, rendezvousSettings: { source: 'official', hasKey: false }
    }));
    api.override('mobileRemote.createInvite', async () => ({
      ok: true, invite: { link, expiresAt: Date.now() + 60_000, qrDataUrl: 'data:image/png;base64,YWJj' }
    }));
    render(<MobileRemoteSettings active />);
    const advanced = await screen.findByText('自托管信令');
    expect(screen.queryByLabelText('部署密钥')).toBeNull();
    await user.click(screen.getByRole('button', { name: '生成配对码' }));
    expect(await screen.findByRole('img', { name: '手机 App 配对二维码' })).toBeTruthy();
    expect(screen.getByLabelText('手机配对链接')).toHaveProperty('value', link);
    expect(api.mockOf('mobileRemote.saveRendezvous')).not.toHaveBeenCalled();
    await user.click(advanced);
    expect(await screen.findByLabelText('部署密钥')).toBeTruthy();
  });

  it('labels a LAN-only invite when the official route is unavailable', async () => {
    const api = currentApiMock();
    api.override('mobileRemote.status', async () => ({
      ...STATUS, rendezvousSettings: { source: 'official', hasKey: false }, rendezvousReady: false
    }));
    const link = `${LINK}&endpoint=${encodeURIComponent('http://192.168.1.20:7950/mobile/v1/connect')}`;
    api.override('mobileRemote.createInvite', async () => ({
      ok: true, invite: { link, expiresAt: Date.now() + 60_000, qrDataUrl: '' }
    }));
    render(<MobileRemoteSettings active />);
    await screen.findByText('自托管信令');
    await userEvent.setup().click(screen.getByRole('button', { name: '生成配对码' }));
    expect(await screen.findByText('这个配对码仅限局域网。公网信令恢复后可以重新生成。')).toBeTruthy();
  });

  it('creates an on-demand QR, copies the invite and revokes exactly the selected phone', async () => {
    const user = userEvent.setup();
    const api = currentApiMock();
    let status = { ...STATUS, devices: [PHONE] };
    api.override('mobileRemote.status', async () => status);
    api.override('mobileRemote.createInvite', async () => ({
      ok: true, invite: { link: LINK, expiresAt: Date.now() + 60_000, qrDataUrl: 'data:image/png;base64,YWJj' }
    }));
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
    expect(screen.getByText('https://managed.example.test')).toBeTruthy();
    expect(screen.queryByLabelText('部署密钥')).toBeNull();
    expect(screen.queryByRole('button', { name: '移除公网配置' })).toBeNull();
  });
});
