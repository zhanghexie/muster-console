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
});
