import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { RuntimeNpmTool } from '../../src/renderer/src/components/settings/RuntimeNpmTool';
import { WorkerPane } from '../../src/renderer/src/components/settings/WorkerPane';
import type { RuntimeNpmSnapshot, RuntimeNpmStatus } from '../../src/shared/runtimeNpmTools';
import type { AgentRuntimeEntry, AppConfig } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';

const id = 'product:gemini';
const prefix = '/home/user/Node Tools';
const missing: RuntimeNpmStatus = { installed: 'no', latestVersion: '2.0.0', location: { kind: 'global', path: prefix }, action: 'install' };
const outdated: RuntimeNpmStatus = { ...missing, installed: 'yes', installedVersion: '1.0.0', action: 'update' };
const current: RuntimeNpmStatus = { ...outdated, installedVersion: '2.0.0', action: 'current' };
const mount = () => render(<RuntimeNpmTool id={id} packageName="@google/gemini-cli" active />);

describe('npm installation settings', () => {
  it('installs from the keyboard, shows live output and preserves button focus on completion', async () => {
    const api = currentApiMock();
    api.override('runtimes.npmStatus', async () => ({ status: missing }));
    let finish!: (snapshot: RuntimeNpmSnapshot) => void;
    api.override('runtimes.npmApply', () => new Promise<RuntimeNpmSnapshot>(resolve => { finish = resolve; }));
    mount();
    const panel = screen.getByRole('region', { name: 'npm 安装与更新' });
    const install = await within(panel).findByRole('button', { name: /^安装$/ });
    expect(within(panel).getByText('未安装')).toBeTruthy();
    expect(within(panel).getByText(prefix)).toBeTruthy();
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(within(panel).getByRole('button', { name: '检查版本' }));
    await user.tab();
    expect(document.activeElement).toBe(install);
    await user.keyboard('{Enter}');
    expect(api.mockOf('runtimes.npmApply')).toHaveBeenCalledExactlyOnceWith({ id, action: 'install', version: '2.0.0', prefix });
    expect(install.getAttribute('aria-disabled')).toBe('true');
    act(() => api.emit('runtimes:npmProgress', { id: 'product:other', operation: { phase: 'running', action: 'install', output: 'other log' } }));
    expect(screen.queryByText('other log')).toBeNull();
    act(() => api.emit('runtimes:npmProgress', { id, operation: { phase: 'running', action: 'install', output: 'postinstall\n' } }));
    expect(within(panel).getByRole('progressbar', { name: '正在安装 npm 工具…' })).toBeTruthy();
    expect(within(panel).getByLabelText('npm 执行日志').textContent).toContain('postinstall');
    await user.keyboard('{Enter}');
    expect(api.mockOf('runtimes.npmApply')).toHaveBeenCalledTimes(1);
    await act(async () => finish({ status: current, operation: { phase: 'succeeded', action: 'install', output: 'added package\n' } }));
    expect(within(panel).getByText('安装完成')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: '已是最新版本' })).toBe(install);
    expect(document.activeElement).toBe(install);
    expect(install.getAttribute('aria-disabled')).toBe('true');
  });

  it('updates to the displayed version and reports npm permission errors with the original output', async () => {
    const api = currentApiMock();
    api.override('runtimes.npmStatus', async () => ({ status: outdated }));
    const detail = 'npm error code EACCES\nnpm error mkdir failed';
    api.override('runtimes.npmApply', async () => ({ status: outdated,
      operation: { phase: 'failed', action: 'update', output: detail, issue: { code: 'permission', detail } } }));
    mount();
    const update = await screen.findByRole('button', { name: /^更新$/ });
    expect(screen.getByText('1.0.0')).toBeTruthy();
    expect(screen.getByText('2.0.0')).toBeTruthy();
    await userEvent.click(update);
    expect(api.mockOf('runtimes.npmApply')).toHaveBeenCalledExactlyOnceWith({ id, action: 'update', version: '2.0.0', prefix });
    expect((await screen.findByRole('alert')).textContent).toContain('修复原目录的写入权限');
    expect(screen.getByLabelText('npm 执行日志').textContent).toBe(detail);
    expect(screen.getByText('1.0.0')).toBeTruthy();
    expect(screen.queryByText('更新完成')).toBeNull();
    api.override('runtimes.npmApply', async () => ({ status: current, operation: { phase: 'succeeded', action: 'update', output: '' } }));
    await userEvent.click(update);
    expect(await screen.findByText('更新完成')).toBeTruthy();
  });

  it('retains known local data when the registry is offline and retries only on request', async () => {
    const api = currentApiMock();
    api.override('runtimes.npmStatus', async () => ({ status: { ...outdated, action: undefined, latestVersion: undefined,
      latestIssue: { code: 'offline', detail: 'npm error ENETUNREACH' } } }));
    mount();
    expect(await screen.findByText(/无法连接 npm registry/)).toBeTruthy();
    expect(screen.getByText('npm error ENETUNREACH')).toBeTruthy();
    expect(screen.getByText('1.0.0')).toBeTruthy();
    expect(screen.getByRole('button', { name: '暂不可操作' }).getAttribute('aria-disabled')).toBe('true');
    expect(api.mockOf('runtimes.npmApply')).not.toHaveBeenCalled();
    api.override('runtimes.npmStatus', async () => ({ status: outdated }));
    await userEvent.click(screen.getByRole('button', { name: '检查版本' }));
    expect(await screen.findByRole('button', { name: /^更新$/ })).toBeTruthy();
    expect(screen.queryByText(/无法连接 npm registry/)).toBeNull();
  });

  it('shows a generic npm failure and disables the operation if the next probe finds a newer local version', async () => {
    const api = currentApiMock();
    api.override('runtimes.npmStatus', async () => ({ status: missing }));
    api.override('runtimes.npmApply', async () => ({ operation: { action: 'install', phase: 'failed', output: '',
      issue: { code: 'command', detail: 'npm error failed lifecycle' } } }));
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^安装$/ }));
    expect((await screen.findByRole('alert')).textContent).toContain('npm error failed lifecycle');
    api.override('runtimes.npmStatus', async () => ({ status: { ...current, installedVersion: '3.0.0', action: 'newer' } }));
    await userEvent.click(screen.getByRole('button', { name: '检查版本' }));
    expect((await screen.findByRole('button', { name: '已安装较新版本' })).getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the control in the selected Harness detail, including approved manifest entries, with no background installation', async () => {
    const api = currentApiMock();
    const manifest = (id: string, label: string, npmPackage?: string): AgentRuntimeEntry => ({
      id, label, script: '', enabled: true, builtin: false, updatedAt: 1, surface: 'pty',
      manifest: { id, label, ...(npmPackage ? { npmPackage } : {}), terminal: { command: '/fixture/bin/tool' } }
    });
    api.override('runtimes.list', async () => [manifest('old-cli', 'Legacy runtime'), manifest('npm-cli', 'npm runtime', 'declared-npm-tool')]);
    api.override('runtimes.availability', async () => ({ runtimes: [], acpAgents: [], checkedAt: 1 }));
    api.override('runtimes.npmStatus', async () => ({ status: missing }));
    render(<WorkerPane cfg={{ defaultRuntime: 'pi', workspaces: [] } as unknown as AppConfig} set={() => {}}/>);
    await userEvent.click(await screen.findByRole('button', { name: '配置 Legacy runtime' }));
    expect(screen.queryByRole('region', { name: 'npm 安装与更新' })).toBeNull();
    expect(api.mockOf('runtimes.npmStatus')).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '配置 npm runtime' }));
    expect(await screen.findByRole('region', { name: 'npm 安装与更新' })).toBeTruthy();
    expect(screen.getByText('declared-npm-tool')).toBeTruthy();
    await waitFor(() => expect(api.mockOf('runtimes.npmStatus')).toHaveBeenCalledExactlyOnceWith('manifest:npm-cli'));
    expect(api.mockOf('runtimes.npmApply')).not.toHaveBeenCalled();
  });
});
