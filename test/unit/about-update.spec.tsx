import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AboutPane } from '../../src/renderer/src/components/settings/AboutPane';
import type { UpdaterStatus } from '../../src/shared/updater';
import { currentApiMock } from './helpers/api-mock';

const ready: UpdaterStatus = {
  state: 'downloaded', currentVersion: '1.0.0', availableVersion: '1.0.1'
};

vi.mock('../../src/renderer/src/components/settings/FeedbackPane', () => ({ FeedbackPane: () => null }));

describe('Settings → About updates', () => {
  it('opens Releases for a macOS ZIP update and can request a restart', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    api.override('updater.getState', async () => ({ ...ready, installOnQuit: true }));
    api.override('shell.openExternal', async () => ({ ok: true }));
    render(<AboutPane />);
    const open = await screen.findByRole('button', { name: '打开版本发布页' });
    expect(screen.queryByRole('button', { name: '打开安装包文件夹' })).toBeNull();
    await user.click(open);
    expect(api.mockOf('shell.openExternal')).toHaveBeenCalledWith('https://github.com/zhanghexie/muster-console/releases');
    await user.click(screen.getByRole('button', { name: '重启并安装更新' }));
    expect(api.mockOf('updater.install')).toHaveBeenCalledOnce();
  });

  it('shows the deb authorization requirement and reports errors on an install attempt', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    const status = { ...ready, installOnQuit: false, requiresAdminApproval: true, installerPath: '/tmp/muster.deb' };
    api.override('updater.getState', async () => status);
    api.override('updater.revealInstaller', async () => true);
    render(<AboutPane />);
    expect(await screen.findByText('安装 deb 更新时，系统可能要求管理员授权。')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '打开安装包文件夹' }));
    expect(api.mockOf('updater.revealInstaller')).toHaveBeenCalledOnce();
    act(() => api.emit('updater:status', { ...status, errorMessage: 'Authorization canceled' }));
    expect(screen.getByText('Authorization canceled').closest('[role=status]')).toBeTruthy();
  });

  it('keeps a pushed progress event when the initial snapshot comes back late', async () => {
    const api = currentApiMock();
    let resolveState!: (status: UpdaterStatus) => void;
    api.override('updater.getState', () => new Promise<UpdaterStatus>(resolve => { resolveState = resolve; }));
    render(<AboutPane />);
    act(() => api.emit('updater:status', {
      ...ready, state: 'downloading',
      progress: { percent: 45, total: 1000, transferred: 450, bytesPerSecond: 100 }
    }));
    await act(async () => resolveState({ state: 'idle', currentVersion: '1.0.0' }));
    expect(screen.getByRole('progressbar', { name: '下载进度' }).getAttribute('aria-valuenow')).toBe('45');
  });
});
