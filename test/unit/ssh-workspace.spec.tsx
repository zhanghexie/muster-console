import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SshWorkspaceButton } from '../../src/renderer/src/components/SshWorkspaceButton';
import { CreateWorkspaceModal } from '../../src/renderer/src/components/CreateWorkspaceModal';
import { closeTopOverlay } from '../../src/renderer/src/keybindings/overlayStack';
import * as gateway from '../../src/renderer/src/webGatewayEnvironment';
import type { SshConnectInput, SshDiscoverInput, SshWorkspaceProfile } from '../../src/shared/sshWorkspace';
import { currentApiMock } from './helpers/api-mock';
import { installNativeDialogMock } from './helpers/native-dialog';

installNativeDialogMock();
afterEach(() => vi.restoreAllMocks());

const fingerprint = 'SHA256:' + 'F'.repeat(43);
const profile: SshWorkspaceProfile = {
  id: 'saved', host: 'workstation.example', port: 22, username: 'demo', webPort: 7950, auth: 'password',
  hasSavedLink: true, state: 'offline', fingerprint
};
const link = 'http://workstation.example:7950/?token=' + 'f'.repeat(32);
const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
function enter(name: string, value: string) { fireEvent.change(field(name), { target: { value } }); }
async function open(profiles: SshWorkspaceProfile[] = []) {
  currentApiMock().override('sshWorkspace.list', async () => ({ ok: true, profiles }));
  const onConnected = vi.fn();
  const view = render(<SshWorkspaceButton onConnected={onConnected} />);
  expect(currentApiMock().mockOf('sshWorkspace.list')).not.toHaveBeenCalled();
  await userEvent.setup().click(button('打开远程工作区'));
  const dialog = await screen.findByRole('dialog', { name: '打开远程工作区' });
  if (profiles.length) await screen.findByRole('list');
  else await screen.findByLabelText('SSH 主机');
  return { dialog, onConnected, ...view };
}
function fillSsh() {
  enter('SSH 主机', profile.host);
  enter('SSH 用户名', profile.username);
  enter('SSH 登录密码', 'temporary');
}
function fill() {
  fillSsh();
  if (field('远端集序网址').disabled) fireEvent.click(button('手动输入网址'));
  enter('远端集序网址', link);
}

const found = { ok: true as const, choices: [
  { name: '同名项目', path: '/work/one', webPort: 7950, active: true, choiceId: 'opaque-a' },
  { name: '同名项目', path: '/work/two', webPort: 8171, active: false, choiceId: 'opaque-b' }
] };

it('defaults to discovery, confirms the key first and opens only the explicitly selected workspace', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.discover', async (input: SshDiscoverInput) => input.trust
    ? found : { ok: false, fingerprint, error: '核对主机指纹' });
  api.override('sshWorkspace.select', async () => ({ ok: true, id: 'opened' }));
  const { onConnected } = await open();
  expect(field('远端集序网址').disabled).toBe(true);
  expect(field('远端集序网址').required).toBe(false);
  fireEvent.click(button('查找工作区'));
  expect(api.mockOf('sshWorkspace.discover')).not.toHaveBeenCalled();
  fillSsh();
  fireEvent.click(button('查找工作区'));
  await screen.findByText(fingerprint);
  fireEvent.click(button('已核对，信任并连接'));
  await screen.findByText('/work/two');
  const discover = api.mockOf('sshWorkspace.discover');
  expect(discover).toHaveBeenCalledTimes(2);
  const input = discover.mock.calls[1][0];
  expect(input).not.toHaveProperty('link');
  expect(input).not.toHaveProperty('rememberLink');
  expect(input.trust).toBe(fingerprint);
  expect(api.mockOf('sshWorkspace.connect')).not.toHaveBeenCalled();
  expect(api.mockOf('sshWorkspace.select')).not.toHaveBeenCalled();
  expect(screen.getAllByText('同名项目')).toHaveLength(2);
  expect(screen.getByText('网页端口 8171')).toBeTruthy();
  expect(screen.getByText('远端当前')).toBeTruthy();
  fireEvent.click(screen.getByText('/work/two'));
  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  expect(api.mockOf('sshWorkspace.select')).toHaveBeenCalledExactlyOnceWith(input.requestId, 'opaque-b');
  expect(api.mockOf('sshWorkspace.cancel')).not.toHaveBeenCalled();
});

it.each(['back', 'escape', 'unmount'])('releases the SSH connection when leaving the picker via %s', async method => {
  const api = currentApiMock();
  api.override('sshWorkspace.discover', async () => found);
  api.override('sshWorkspace.cancel', async () => ({ ok: true }));
  const { unmount } = await open();
  fillSsh();
  fireEvent.click(button('查找工作区'));
  await screen.findByText('/work/one');
  const input = api.mockOf('sshWorkspace.discover').mock.calls[0][0];
  if (method === 'escape') act(() => { closeTopOverlay(); });
  if (method === 'unmount') unmount();
  if (method === 'back') {
    fireEvent.click(button('返回'));
    await screen.findByLabelText('SSH 登录密码');
    expect(field('SSH 用户名').value).toBe(profile.username);
    expect(field('SSH 登录密码').value).toBe('');
  }
  expect(api.mockOf('sshWorkspace.cancel')).toHaveBeenCalledExactlyOnceWith(input.requestId);
  expect(api.mockOf('sshWorkspace.select')).not.toHaveBeenCalled();
});

it('allows manual fallback without exposing the pasted URL to the next discovery attempt', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.discover', async () => ({ ok: false, error: 'SFTP 不可用' }));
  await open();
  fillSsh();
  fireEvent.click(button('查找工作区'));
  await screen.findByText('SFTP 不可用');
  fireEvent.click(button('手动输入网址'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(field('远端集序网址').required).toBe(true);
  enter('远端集序网址', link);
  fireEvent.click(button('改用自动发现'));
  expect(field('远端集序网址').value).toBe('');
  fireEvent.click(button('查找工作区'));
  await screen.findByText('SFTP 不可用');
  expect(JSON.stringify(api.mockOf('sshWorkspace.discover').mock.calls)).not.toContain(link);
});

it('returns to login after an expired selection and clears the password', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.discover', async () => found);
  api.override('sshWorkspace.select', async () => ({ ok: false, error: '选择已过期' }));
  await open([{ ...profile, automatic: true, hasSavedLink: false }]);
  fireEvent.click(button('连接'));
  await screen.findByLabelText('SSH 登录密码');
  enter('SSH 登录密码', 'once');
  fireEvent.click(button('查找工作区'));
  await screen.findByText('/work/one');
  fireEvent.click(screen.getByText('/work/one'));
  await screen.findByText('选择已过期');
  expect(field('远端集序网址').disabled).toBe(true);
  expect(field('SSH 登录密码').value).toBe('');
  expect(api.mockOf('sshWorkspace.discover').mock.calls[0][0].profileId).toBe(profile.id);
});

it('resumes the original interrupted auto connection without a URL or a new project choice', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.discover', async () => ({ ok: true, id: profile.id }));
  const { onConnected } = await open([{ ...profile, automatic: true, hasSavedLink: false, state: 'interrupted' }]);
  fireEvent.click(button('重新连接'));
  await screen.findByLabelText('SSH 登录密码');
  expect(screen.queryByRole('button', { name: '手动输入网址' })).toBeNull();
  enter('SSH 登录密码', 'once');
  fireEvent.click(button('重新连接'));
  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  const input = api.mockOf('sshWorkspace.discover').mock.calls[0][0];
  expect(input.profileId).toBe(profile.id);
  expect(input).not.toHaveProperty('link');
  expect(api.mockOf('sshWorkspace.connect')).not.toHaveBeenCalled();
  expect(api.mockOf('sshWorkspace.select')).not.toHaveBeenCalled();
});

it('requires explicit verification for the exact fingerprint and uses a fresh request ID on approval', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.connect', async (input: SshConnectInput) => input.trust
    ? { ok: true, id: 'saved' } : { ok: false, fingerprint, error: '核对主机指纹' });
  const { dialog, onConnected } = await open();
  fireEvent.click(button('手动输入网址'));
  expect(dialog.getAttribute('data-mp-stage')).toBe('in');
  expect(field('SSH 端口').value).toBe('22');
  expect(field('远端集序网址').type).toBe('password');
  expect(field('SSH 登录密码').type).toBe('password');
  expect(field('用本机系统凭据库加密保存网址').checked).toBe(false);
  fireEvent.click(button('连接'));
  expect(api.mockOf('sshWorkspace.connect')).not.toHaveBeenCalled();
  fill();
  fireEvent.click(button('连接'));
  await screen.findByText(fingerprint);
  const connect = api.mockOf('sshWorkspace.connect');
  expect(connect.mock.calls[0][0]).toMatchObject({ host: profile.host, port: 22, username: 'demo', auth: 'password',
    link, rememberLink: false, trust: undefined, secret: 'temporary' });
  expect(connect).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(button('返回'));
  fireEvent.click(button('已核对，信任并连接'));
  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  expect(connect.mock.calls[1][0].trust).toBe(fingerprint);
  expect(connect.mock.calls[0][0].requestId).not.toBe(connect.mock.calls[1][0].requestId);
  expect(dialog.getAttribute('data-mp-stage')).toBe('out');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(dialog.querySelector('input')).toBeNull();
});

it('a changed pin never offers an override and returns to the same form', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.connect', async () => ({ ok: false, fingerprint, previous: 'original pin', error: '指纹已变更' }));
  await open([profile]);
  fireEvent.click(button('连接'));
  await screen.findByLabelText('SSH 登录密码');
  expect(screen.queryByLabelText('SSH 主机')).toBeNull();
  expect(document.querySelector('.ssh-ws-fields .ssh-ws-info bdi')?.textContent).toBe('demo@workstation.example:22');
  expect(field('远端集序网址').required).toBe(false);
  enter('SSH 登录密码', 'temporary');
  fireEvent.click(button('连接'));
  await screen.findByText('original pin');
  expect(screen.queryByRole('button', { name: '已核对，信任并连接' })).toBeNull();
  expect(api.mockOf('sshWorkspace.connect').mock.calls[0][0]).toMatchObject({ profileId: 'saved', rememberLink: true, link: undefined });
  fireEvent.click(button('返回'));
  await waitFor(() => expect(button('连接')).toBeTruthy());
  expect(field('SSH 登录密码').value).toBe('temporary');
});

it('selects keys only through the native picker and does not reuse SSH secrets after switching authentication', async () => {
  const api = currentApiMock();
  api.override('sshWorkspace.chooseKey', async () => ({ ok: true, key: { id: 'opaque', name: 'id_ed25519' } }));
  api.override('sshWorkspace.connect', async () => ({ ok: false, error: '测试失败提示' }));
  await open();
  fill();
  const select = async (name: string) => {
    fireEvent.click(field('认证方式'));
    fireEvent.click(await screen.findByRole('option', { name }));
  };
  await select('私钥文件');
  expect(field('私钥口令（可选）').value).toBe('');
  fireEvent.click(button('连接'));
  expect(screen.getByRole('alert').textContent).toContain('选择');
  expect(api.mockOf('sshWorkspace.connect')).not.toHaveBeenCalled();
  fireEvent.click(button('选择 SSH 私钥文件'));
  await screen.findByText('id_ed25519');
  enter('私钥口令（可选）', 'passphrase');
  fireEvent.click(field('用本机系统凭据库加密保存网址'));
  fireEvent.click(button('连接'));
  await screen.findByText('测试失败提示');
  const connect = api.mockOf('sshWorkspace.connect');
  expect(connect.mock.calls[0][0]).toMatchObject({ auth: 'key', keyId: 'opaque', secret: 'passphrase', rememberLink: true });
  await select('SSH Agent');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(button('连接'));
  await screen.findByText('测试失败提示');
  expect(connect.mock.calls[1][0]).toMatchObject({ auth: 'agent', secret: undefined, keyId: undefined });
});

it.each(['button', 'escape', 'unmount'])('cancels exactly the pending attempt on %s and ignores late completion', async method => {
  const api = currentApiMock();
  let finish!: () => void;
  api.override('sshWorkspace.connect', () => new Promise(resolve => {
    finish = () => resolve({ ok: true, id: 'late' });
  }));
  const { onConnected, unmount } = await open();
  fill();
  fireEvent.click(button('连接'));
  expect(screen.getByRole('status').textContent).toContain('正在连接');
  const requestId = api.mockOf('sshWorkspace.connect').mock.calls[0][0].requestId;
  if (method === 'button') fireEvent.click(button('取消连接'));
  if (method === 'escape') act(() => { closeTopOverlay(); });
  if (method === 'unmount') unmount();
  await act(async () => { finish(); });
  expect(api.mockOf('sshWorkspace.cancel')).toHaveBeenCalledExactlyOnceWith(requestId);
  expect(onConnected).not.toHaveBeenCalled();
});

it('distinguishes gateways on the same SSH host in history actions and in the confirmation', async () => {
  const second = { ...profile, id: 'other', webPort: 8099 };
  const { dialog } = await open([profile, second]);
  const forget = within(dialog).getAllByRole('button', { name: '忘记' });
  expect(forget).toHaveLength(2);
  const description = (el: HTMLElement) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent;
  expect(description(forget[0])).toContain('网页端口 7950');
  expect(description(forget[1])).toContain('网页端口 8099');
  fireEvent.click(forget[1]);
  expect(description(button('忘记连接'))).toContain('demo@workstation.example:22');
  expect(description(button('忘记连接'))).toContain('网页端口 8099');
  fireEvent.click(button('忘记连接'));
  expect(currentApiMock().mockOf('sshWorkspace.forget')).toHaveBeenCalledExactlyOnceWith('other');
});

it('refreshes live status, confirms disconnect and forget separately, and never closes a local workspace', async () => {
  const api = currentApiMock();
  const profiles: SshWorkspaceProfile[] = [{ ...profile, state: 'connected' }];
  api.override('sshWorkspace.disconnect', async () => { profiles[0] = profile; return { ok: true }; });
  api.override('sshWorkspace.forget', async () => { profiles.length = 0; return { ok: true }; });
  await open(profiles);
  expect(button('打开窗口')).toBeTruthy();
  profiles[0] = { ...profile, state: 'interrupted', error: '网络中断' };
  act(() => api.emit('sshWorkspace:changed', {}));
  await screen.findByText('网络中断');
  expect(button('重新连接')).toBeTruthy();
  fireEvent.click(button('断开'));
  expect(api.mockOf('sshWorkspace.disconnect')).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button('取消'));
  fireEvent.click(button('取消'));
  fireEvent.click(button('断开'));
  fireEvent.click(button('断开连接'));
  await screen.findByRole('button', { name: '忘记' });
  expect(api.mockOf('sshWorkspace.disconnect')).toHaveBeenCalledExactlyOnceWith('saved');
  fireEvent.click(button('忘记'));
  expect(api.mockOf('sshWorkspace.forget')).not.toHaveBeenCalled();
  fireEvent.click(button('忘记连接'));
  await screen.findByLabelText('SSH 主机');
  expect(api.mockOf('sshWorkspace.forget')).toHaveBeenCalledExactlyOnceWith('saved');
  expect(api.mockOf('workspaces.close')).not.toHaveBeenCalled();
});

it('opens from Create without submitting or dismissing the underlying workspace form on cancellation', async () => {
  const close = vi.fn(), save = vi.fn();
  currentApiMock().override('sshWorkspace.list', async () => ({ ok: true, profiles: [] }));
  render(<CreateWorkspaceModal onClose={close} onSave={save} />);
  fireEvent.change(screen.getByPlaceholderText('名称'), { target: { value: '本地项目草稿' } });
  fireEvent.click(button('打开远程工作区'));
  const dialog = within(await screen.findByRole('dialog', { name: '打开远程工作区' }));
  await dialog.findByLabelText('SSH 主机');
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '打开远程工作区' })).toBeNull());
  expect(close).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  const create = within(screen.getByRole('dialog', { name: '新建工作区' }));
  expect(create.getByDisplayValue('本地项目草稿')).toBeTruthy();
});

it('never exposes desktop SSH controls in gateway clients', () => {
  vi.spyOn(gateway, 'isWebGateway').mockReturnValue(true);
  render(<SshWorkspaceButton />);
  expect(screen.queryByRole('button', { name: '打开远程工作区' })).toBeNull();
  expect(currentApiMock().mockOf('sshWorkspace.list')).not.toHaveBeenCalled();
});

const connected: SshWorkspaceProfile = {
  ...profile, hasSavedLink: false, automatic: true, state: 'connected', windowOpen: false
};
const checkout = { id: 'remote-root', name: '控制台', path: '/home/demo/project', limit: 3, hasBase: true };
async function devices(options: { empty?: boolean; multiple?: boolean; unavailable?: boolean } = {}) {
  const api = currentApiMock();
  const list = options.empty ? [] : [connected];
  const candidates = options.unavailable ? [] : [checkout];
  if (options.multiple) candidates.push({ ...checkout, name: '控制台 2', id: 'other-root', limit: 1, path: 'D:\\code\\project' });
  let share = { enabled: false, limit: 2, checkout: '', candidates, message: options.unavailable ? '未找到同一仓库' : '' };
  api.override('sshWorkspace.list', async () => ({ ok: true, profiles: [...list] }));
  api.override('sshWorkspace.overview', async () => ({
    ok: true, overview: { workspace: '本机项目', source: 'local-root', receive: 0, devices: { saved: share } }
  }));
  api.override('sshWorkspace.change', async (_, change) => {
    share = { ...share, enabled: !!change.limit, limit: change.limit, checkout: change.checkout };
    return { ok: true };
  });
  api.override('sshWorkspace.attach', async () => {
    list.push(connected);
    return { ok: true, id: connected.id };
  });
  const onConnected = vi.fn();
  const user = userEvent.setup();
  render(<SshWorkspaceButton workspaceId="current" onConnected={onConnected} />);
  await user.click(button('执行设备'));
  const dialog = await screen.findByRole('dialog', { name: '执行设备' });
  await screen.findByLabelText(options.empty ? 'SSH 主机' : '让 workstation.example 分担本机任务');
  return { user, api, dialog, onConnected };
}
const switchName = '让 workstation.example 分担本机任务';
const sharing = () => screen.getByRole('switch', { name: switchName }) as HTMLInputElement;

it('connects the device once without selecting a project, switching the host or granting permission', async () => {
  const { user, api, dialog, onConnected } = await devices({ empty: true });
  api.override('sshWorkspace.discover', async () => ({ ok: true, choices: found.choices.map(item => ({ ...item, webPort: 7950 })) }));
  fillSsh();
  await user.click(button('连接设备'));
  await screen.findByText('已匹配同一仓库');
  expect(api.mockOf('sshWorkspace.attach')).toHaveBeenCalledExactlyOnceWith(
    api.mockOf('sshWorkspace.discover').mock.calls[0][0].requestId, 'opaque-a');
  expect(api.mockOf('sshWorkspace.select')).not.toHaveBeenCalled();
  expect(api.mockOf('sshWorkspace.change')).not.toHaveBeenCalled();
  expect(sharing().checked).toBe(false);
  expect(dialog.hasAttribute('open')).toBe(true);
  expect(onConnected).not.toHaveBeenCalled();
});

it('opens another workspace on a connected device even if there is no matching repository', async () => {
  const { user, api, onConnected } = await devices({ unavailable: true });
  api.override('sshWorkspace.browse', async () => found);
  api.override('sshWorkspace.select', async () => ({ ok: true, id: connected.id }));
  await screen.findByText('未找到同一仓库');
  expect(sharing().disabled).toBe(true);
  await user.click(button('选择工作区…'));
  const request = api.mockOf('sshWorkspace.browse').mock.calls[0];
  expect(request[0]).toBe(connected.id);
  await user.click(await screen.findByText('/work/two'));
  expect(api.mockOf('sshWorkspace.select')).toHaveBeenCalledExactlyOnceWith(request[1], 'opaque-b');
  expect(api.mockOf('sshWorkspace.discover')).not.toHaveBeenCalled();
  expect(api.mockOf('sshWorkspace.change')).not.toHaveBeenCalled();
  expect(onConnected).toHaveBeenCalledOnce();
});

it('requires explicit consent to share, enforces capacity, supports adjustments and pauses future jobs', async () => {
  const { user, api } = await devices();
  await screen.findByText('已匹配同一仓库');
  const save = api.mockOf('sshWorkspace.change');
  sharing().focus();
  await user.keyboard(' ');
  expect(sharing().checked).toBe(false);
  await user.click(button('取消'));
  expect(save).not.toHaveBeenCalled();
  await user.click(sharing());
  expect(screen.getByText(checkout.path)).toBeTruthy();
  await user.click(button('增加并发数'));
  expect((button('增加并发数') as HTMLButtonElement).disabled).toBe(true);
  await user.click(button('开启分担'));
  await screen.findByText('最多同时执行 3 项');
  const change = { action: 'share', source: 'local-root', profileId: connected.id, checkout: checkout.id };
  expect(save).toHaveBeenCalledExactlyOnceWith('current', { ...change, limit: 3 });
  expect(sharing().checked).toBe(true);
  await user.click(button('调整'));
  await user.click(button('减少并发数'));
  await user.click(button('保存'));
  await screen.findByText('最多同时执行 2 项');
  expect(save).toHaveBeenLastCalledWith('current', { ...change, limit: 2 });
  await user.click(sharing());
  await waitFor(() => expect(sharing().checked).toBe(false));
  expect(save).toHaveBeenLastCalledWith('current', { ...change, limit: 0 });
  expect(api.mockOf('sshWorkspace.disconnect')).not.toHaveBeenCalled();
  expect(api.mockOf('sshWorkspace.select')).not.toHaveBeenCalled();
});

it('binds approval to the selected checkout, clamps its limit and never displays a failed grant as enabled', async () => {
  const { user, api } = await devices({ multiple: true });
  await screen.findByText('已匹配同一仓库');
  api.override('sshWorkspace.change', async () => ({ ok: false, error: '目标已变更' }));
  await user.click(sharing());
  fireEvent.click(field('远端项目目录'));
  fireEvent.click(await screen.findByRole('option', { name: /控制台 2/ }));
  expect((button('减少并发数') as HTMLButtonElement).disabled).toBe(true);
  expect((button('增加并发数') as HTMLButtonElement).disabled).toBe(true);
  await user.click(button('开启分担'));
  await screen.findByText('目标已变更');
  expect(api.mockOf('sshWorkspace.change')).toHaveBeenCalledExactlyOnceWith('current', {
    action: 'share', source: 'local-root', profileId: 'saved', checkout: 'other-root', limit: 1
  });
  expect(sharing().checked).toBe(false);
});
