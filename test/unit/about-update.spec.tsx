import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AboutPane } from '../../src/renderer/src/components/settings/AboutPane';
import type { UpdaterStatus } from '../../src/shared/updater';
import { currentApiMock } from './helpers/api-mock';

const ready: UpdaterStatus = {
  state: 'downloaded', channel: 'stable', currentVersion: '1.0.0', availableVersion: '1.0.1'
};

vi.mock('../../src/renderer/src/components/settings/FeedbackPane', () => ({ FeedbackPane: () => null }));

describe('Settings → About updates', () => {
  it('explains an empty stable channel and lets the user choose Preview', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    api.override('updater.getState', async () => ({ state: 'no-release', currentVersion: '1.0.0', channel: 'stable' }));
    api.override('updater.setChannel', async () => {
      api.emit('updater:status', { state: 'checking', currentVersion: '1.0.0', channel: 'preview' });
      return true;
    });
    render(<AboutPane />);

    expect(await screen.findByText('还没有发布稳定版。可切换到预览版检查更新。')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '更新渠道' }));
    await user.click(screen.getByRole('option', { name: '预览版' }));
    expect(api.mockOf('updater.setChannel')).toHaveBeenCalledWith('preview');
    const select = screen.getByRole('button', { name: '更新渠道' });
    expect(select.textContent).toContain('预览版');
    expect(select.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText('还没有发布稳定版。可切换到预览版检查更新。')).toBeNull();
  });

  it('reports a failed channel change and retains the saved choice', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    api.override('updater.getState', async () => ({ state: 'idle', currentVersion: '1.0.0-beta.1', channel: 'preview' }));
    api.override('updater.setChannel', async () => false);
    render(<AboutPane />);

    const select = await screen.findByRole('button', { name: '更新渠道' });
    await user.click(select);
    await user.click(screen.getByRole('option', { name: '稳定版' }));
    expect(await screen.findByText('暂时无法切换更新渠道，请稍后重试。')).toBeTruthy();
    expect(select.textContent).toContain('预览版');
  });

  it('offers the releases page for unsupported installers without a channel selector', async () => {
    const api = currentApiMock();
    api.override('updater.getState', async () => ({ state: 'unsupported', currentVersion: '1.0.0', channel: 'stable' }));
    render(<AboutPane />);
    expect(await screen.findByRole('button', { name: '打开版本发布页' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '更新渠道' })).toBeNull();
  });

  it('opens Releases for a macOS ZIP update and can request a restart', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    api.override('updater.getState', async () => ({ ...ready, installOnQuit: true }));
    api.override('shell.openExternal', async () => ({ ok: true }));
    render(<AboutPane />);
    const open = await screen.findByRole('button', { name: '打开版本发布页' });
    expect(screen.getByRole('button', { name: '更新渠道' }).hasAttribute('disabled')).toBe(true);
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
    await act(async () => resolveState({ state: 'idle', channel: 'stable', currentVersion: '1.0.0' }));
    expect(screen.getByRole('progressbar', { name: '下载进度' }).getAttribute('aria-valuenow')).toBe('45');
  });

  it('subscribes before reading the initial updater state', async () => {
    const api = currentApiMock();
    api.override('updater.getState', async () => {
      api.emit('updater:status', { state: 'checking', channel: 'stable', currentVersion: '2.0.0' });
      return { state: 'idle', channel: 'stable', currentVersion: '1.0.0' };
    });
    render(<AboutPane />);
    expect(await screen.findByText('v2.0.0')).toBeTruthy();
    expect(screen.queryByText('v1.0.0')).toBeNull();
  });

  it('keeps reveal failures tied to the updater status that requested them', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    const status = { ...ready, installerPath: '/tmp/muster.deb' };
    let resolveReveal!: (found: boolean) => void;
    api.override('updater.getState', async () => status);
    api.override('updater.revealInstaller', () => new Promise(resolve => { resolveReveal = resolve; }));
    render(<AboutPane />);
    await user.click(await screen.findByRole('button', { name: '打开安装包文件夹' }));
    act(() => api.emit('updater:status', { ...status, availableVersion: '1.0.2' }));
    await act(async () => resolveReveal(false));
    expect(screen.queryByText('安装包已被清理，请重新检查更新')).toBeNull();

    await user.click(screen.getByRole('button', { name: '打开安装包文件夹' }));
    await act(async () => resolveReveal(false));
    expect(screen.getByText('安装包已被清理，请重新检查更新')).toBeTruthy();
    expect(screen.getByRole('button', { name: '检查更新' }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('button', { name: '打开版本发布页' })).toBeTruthy();
  });

  it('shows the installing state instead of letting the window vanish silently', async () => {
    const api = currentApiMock();
    api.override('updater.getState', async () => ({
      state: 'installing', channel: 'stable', currentVersion: '1.0.0',
      availableVersion: '1.0.1', installOnQuit: true
    }));
    render(<AboutPane />);

    // 标题行 + 状态行都要说清楚「正在安装」，否则用户只能看到窗口消失
    expect(await screen.findByText('正在安装更新')).toBeTruthy();
    expect(screen.getByText('正在安装更新，应用即将重启… v1.0.1')).toBeTruthy();
    expect(screen.getByText(/应用即将退出，安装完成后会自动重新打开/)).toBeTruthy();
    // 已经在安装：不许再发安装/检查/换渠道
    expect(screen.queryByRole('button', { name: '重启并安装更新' })).toBeNull();
    expect(screen.getByRole('button', { name: '检查更新' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '更新渠道' }).hasAttribute('disabled')).toBe(true);
  });
});
