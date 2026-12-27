import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { currentApiMock } from './helpers/api-mock';
import { AccountSyncPane } from '../../src/renderer/src/components/settings/AccountSyncPane';
import type { AccountAction, AccountResult, AccountStatus } from '../../src/shared/accountSync';
import * as environment from '../../src/renderer/src/webGatewayEnvironment';

const ready: AccountStatus = {
  state: 'ready', origin: 'https://sync.example.test', managedOrigin: true, email: 'test@example.test', device: 'this',
  selection: { preferences: true, models: true, keys: [] }, enabled: true, paused: false,
  devices: [{ id: 'this', label: 'Notebook', seen: 1000000, trusted: true },
    { id: 'new', label: 'Computer B', seen: 100000, trusted: false }],
  providers: [
    { id: 'a', name: 'Provider A', localKey: true, cloudKey: false, localModels: 1, cloudModels: 0 },
    { id: 'b', name: 'Provider B', localKey: false, cloudKey: true, localModels: 0, cloudModels: 2 },
    { id: 'c', name: 'Local only', localKey: true, cloudKey: false, localModels: 1, cloudModels: 0, excluded: true }
  ]
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
function setup(status: AccountStatus, respond: (action: AccountAction) => AccountResult, dirty = false) {
  const api = currentApiMock();
  api.override('accountSync.run', async (action: AccountAction) =>
    action.type === 'status' ? { ok: true, status } : respond(action));
  const view = render(<AccountSyncPane dirty={dirty} />);
  return { run: api.mockOf('accountSync.run'), view };
}

it('uses no account IPC from a browser gateway', () => {
  const web = vi.spyOn(environment, 'isWebGateway').mockReturnValue(true);
  try {
    const { run } = setup(ready, () => ({ ok: true, status: ready }));
    expect(screen.getByText('请在桌面工作台中管理账号与同步。')).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  } finally { web.mockRestore(); }
});

const examplePassword = 'winter fog, three orange cats';
const signedOut: AccountStatus = { ...ready, email: undefined, state: 'signedOut', enabled: false, origin: 'https://signal.musterconsole.cn' };
const passwordReady: AccountStatus = { ...ready, passwordEnabled: true, devices: ready.devices.map(d => ({ ...d, trusted: true })) };

it('signs in with email and password alone, clears a failed password and restores without approval', async () => {
  let attempts = 0;
  const { run } = setup(signedOut, () => ++attempts === 1 ? { ok: false, error: 'Try again', status: signedOut }
    : { ok: true, status: passwordReady });
  await screen.findByText(signedOut.origin);
  expect(screen.queryByLabelText('账号服务地址')).toBeNull();
  expect(screen.queryByLabelText('邮箱验证码')).toBeNull();
  expect(button('登录并恢复').disabled).toBe(true);
  fill('登录邮箱', ready.email!);
  fill('账号密码', 'mistyped password');
  click('登录并恢复');
  await screen.findByRole('alert');
  expect(screen.getByLabelText<HTMLInputElement>('账号密码').value).toBe('');
  fill('账号密码', examplePassword);
  fireEvent.submit(button('登录并恢复').form!);
  await screen.findByText(/已恢复云端设置/);
  expect(run).toHaveBeenLastCalledWith({ type: 'passwordLogin', email: ready.email, origin: signedOut.origin, password: examplePassword, label: '我的电脑' });
  expect(run.mock.calls.map(call => call[0].type)).toEqual(['status', 'passwordLogin', 'passwordLogin']);
  expect(screen.queryByText('批准设备')).toBeNull();
  expect(screen.queryByLabelText('恢复码')).toBeNull();
  click('退出登录');
  await screen.findByText(/请确认记得密码/);
  expect(screen.queryByText(/恢复码/)).toBeNull();
});

it('registers only with a valid matching passphrase and a mailbox code, without enabling any key', async () => {
  const status = { ...signedOut, managedOrigin: false, origin: '' };
  const { run } = setup(status, a => a.type === 'register' ? { ok: true, status: { ...passwordReady, enabled: false } }
    : { ok: true, status });
  await screen.findByText('登录并恢复');
  click('注册');
  await screen.findByLabelText('邮箱验证码');
  expect(button('发送验证码').disabled).toBe(true);
  fill('账号服务地址', ready.origin); fill('登录邮箱', ready.email!); fill('这台电脑的名称', 'Notebook');
  click('发送验证码');
  await screen.findByText(/验证码已发送/);
  expect(run).toHaveBeenCalledWith({ type: 'code', email: ready.email, origin: ready.origin, purpose: 'register' });
  fill('邮箱验证码', '123a'); expect(button('创建账号').disabled).toBe(true);
  fill('邮箱验证码', '12345678');
  fill('新密码', 'too short'); fill('确认新密码', 'too short');
  expect(button('创建账号').disabled).toBe(true);
  fill('新密码', examplePassword);
  expect(screen.getByText('两次输入的密码不一致。')).toBeTruthy();
  expect(button('创建账号').disabled).toBe(true);
  fill('确认新密码', examplePassword);
  click('创建账号');
  await screen.findByText('预览同步');
  expect(run).toHaveBeenLastCalledWith({ type: 'register', code: '12345678', email: ready.email, origin: ready.origin,
    label: 'Notebook', password: examplePassword });
  expect(screen.queryByLabelText('邮箱验证码')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Provider A · API Key' }).checked).toBe(false);
});

it('requires fresh consent for destructive reset after an email change and never reuses the login password', async () => {
  const { run } = setup(signedOut, a => ({ ok: true, status: a.type === 'resetPassword' ? passwordReady : signedOut }));
  await screen.findByText('登录并恢复');
  fill('登录邮箱', ready.email!); fill('账号密码', examplePassword);
  click('忘记密码');
  await screen.findByLabelText('新密码');
  expect(screen.getByLabelText<HTMLInputElement>('新密码').value).toBe('');
  const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: /永久清空/ });
  expect(button('发送验证码').disabled).toBe(true);
  fireEvent.click(consent);
  fill('登录邮箱', 'other@example.test');
  expect(consent.checked).toBe(false);
  expect(button('发送验证码').disabled).toBe(true);
  fireEvent.click(consent);
  click('发送验证码');
  await screen.findByText(/验证码已发送/);
  expect(run).toHaveBeenLastCalledWith({ type: 'code', purpose: 'reset', email: 'other@example.test', origin: signedOut.origin });
  fill('邮箱验证码', '12345678'); fill('新密码', examplePassword); fill('确认新密码', examplePassword);
  fireEvent.click(consent);
  expect(button('清空云端数据并重设密码').disabled).toBe(true);
  fireEvent.click(consent);
  click('清空云端数据并重设密码');
  await screen.findByText(/云端数据已清空/);
  expect(run).toHaveBeenLastCalledWith({ type: 'resetPassword', code: '12345678', password: examplePassword, discardCloud: true,
    email: 'other@example.test', origin: signedOut.origin, label: '我的电脑' });
});

it('distinguishes authenticated password changes from signed-out reset and respects unsaved settings', async () => {
  const { run, view } = setup(passwordReady, () => ({ ok: true, status: passwordReady }), true);
  await screen.findByText('修改密码');
  expect(button('修改密码').disabled).toBe(true);
  view.rerender(<AccountSyncPane />);
  click('修改密码');
  await screen.findByLabelText('新密码');
  click('发送验证码');
  await screen.findByText(/验证码已发送/);
  expect(run).toHaveBeenLastCalledWith({ type: 'code', purpose: 'change', email: ready.email });
  fill('邮箱验证码', '12345678'); fill('新密码', examplePassword);
  expect(button('保存密码并退出其他设备').disabled).toBe(true);
  fill('确认新密码', examplePassword);
  click('保存密码并退出其他设备');
  await screen.findByText(/密码已更新/);
  expect(run).toHaveBeenLastCalledWith({ type: 'setPassword', password: examplePassword, code: '12345678' });
  await waitFor(() => expect(screen.queryByLabelText('新密码')).toBeNull());
});

it('requires the current password for revoking a trusted computer with no recovery step', async () => {
  const { run } = setup(passwordReady, a => a.type === 'revoke' ? { ok: true, status: passwordReady, preview: {
    ticket: 'ticket', requirePassword: true, removingDevice: 'new', changes: [] }
  } : { ok: true, status: passwordReady });
  await screen.findByText('移除设备');
  click('移除设备');
  await screen.findByText('确认移除');
  expect(button('确认移除').disabled).toBe(true);
  expect(screen.queryByText('保存新恢复码')).toBeNull();
  fill('账号密码', examplePassword);
  click('确认移除');
  await screen.findByText('已移除设备。');
  expect(run).toHaveBeenLastCalledWith({ type: 'apply', ticket: 'ticket', conflicts: {}, savedCode: false, password: examplePassword });
});

it('keeps code-only sign in behind the explicit migration option', async () => {
  const { run } = setup(signedOut, a => ({ ok: true, status: a.type === 'login' ? ready : signedOut }));
  await screen.findByText('登录并恢复');
  click('旧版账号迁移');
  await screen.findByLabelText('邮箱验证码');
  fill('登录邮箱', ready.email!);
  click('发送验证码');
  await screen.findByText(/验证码已发送/);
  expect(run).toHaveBeenLastCalledWith({ type: 'code', purpose: 'legacy', email: ready.email, origin: signedOut.origin });
  fill('邮箱验证码', '12345678'); click('验证并登录');
  await screen.findByText('设置账号密码');
  expect(run).toHaveBeenLastCalledWith({ type: 'login', code: '12345678', email: ready.email, origin: signedOut.origin, label: '我的电脑' });
});

it('prevents duplicate mail for one minute and keeps entered digits if resending fails', async () => {
  const status: AccountStatus = { ...ready, state: 'signedOut', email: undefined };
  let attempts = 0;
  setup(status, () => ++attempts === 1 ? { ok: true, status } : { ok: false, status, error: 'Try later' });
  await screen.findByText('登录并恢复');
  click('注册');
  await screen.findByLabelText('邮箱验证码');
  fill('登录邮箱', ready.email!);
  vi.useFakeTimers();
  try {
    await act(async () => { click('发送验证码'); });
    expect(button('60 秒后重发').disabled).toBe(true);
    click('60 秒后重发');
    expect(attempts).toBe(1);
    fill('登录邮箱', 'other@example.test');
    expect(button('发送验证码').disabled).toBe(false);
    fill('登录邮箱', ready.email!.toUpperCase());
    act(() => { vi.advanceTimersByTime(59000); });
    expect(button('1 秒后重发').disabled).toBe(true);
    act(() => { vi.advanceTimersByTime(1000); });
    fill('邮箱验证码', '12345678');
    await act(async () => { click('发送验证码'); });
    expect(attempts).toBe(2);
    expect(screen.getByRole('alert').textContent).toBe('Try later');
    expect(screen.getByLabelText<HTMLInputElement>('邮箱验证码').value).toBe('12345678');
  } finally { vi.useRealTimers(); }
});

it('requires opt-in, a conflict decision and recovery confirmation, and retains choices when returning from preview', async () => {
  const { run } = setup(ready, a => a.type === 'preview' ? { ok: true, status: ready, preview: {
    ticket: 'ticket', recoveryCode: 'MS1-TEST-ONLY', changes: [{ id: 'key:b', title: 'Provider B · API Key',
      action: 'conflict', local: '已配置', cloud: '已配置' }]
  } } : { ok: true, status: { ...ready, selection: { ...ready.selection, keys: ['a', 'b'] } } });
  await screen.findByText('全选 Key');
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Provider A · API Key' }).checked).toBe(false);
  expect(screen.queryByRole('checkbox', { name: 'Local only · API Key' })).toBeNull();
  click('全选 Key'); click('预览同步');
  await screen.findByText('MS1-TEST-ONLY');
  expect(run).toHaveBeenLastCalledWith({ type: 'preview', selection: { preferences: true, models: true, keys: ['a', 'b'] } });
  click('返回');
  await screen.findByRole('button', { name: '取消全选' });
  click('预览同步');
  await screen.findByRole('button', { name: '确认同步' });
  expect(button('确认同步').disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('我已离线保存恢复码'));
  expect(button('确认同步').disabled).toBe(true);
  click('使用云端'); click('确认同步');
  await screen.findByText(/已同步，后续/);
  expect(run).toHaveBeenLastCalledWith({ type: 'apply', ticket: 'ticket', savedCode: true, conflicts: { 'key:b': 'cloud' } });
  await waitFor(() => expect(screen.queryByText('MS1-TEST-ONLY')).toBeNull());
});

it('protects dirty settings, approves only the selected device and confirms removal of a cloud key', async () => {
  const { run, view } = setup(ready, a => a.type === 'removeKey' ? {
    ok: true, status: ready, preview: { ticket: 'remove', changes: [], removingKey: 'b' }
  } : { ok: true, status: ready }, true);
  await screen.findByText(/请先保存或撤销/);
  expect(button('预览同步').disabled).toBe(true);
  expect(button('移除云端 Key').disabled).toBe(true);
  expect(button('批准设备').disabled).toBe(true);
  fill('新电脑上的校验码', 'TEST');
  click('批准设备');
  await screen.findByText(/已批准，请在新电脑/);
  expect(run).toHaveBeenLastCalledWith({ type: 'approve', device: 'new', code: 'TEST' });
  view.rerender(<AccountSyncPane />);
  click('移除云端 Key');
  await screen.findByText('确认移除');
  expect(run).toHaveBeenLastCalledWith({ type: 'removeKey', provider: 'b' });
  click('确认移除');
  await screen.findByText('已移除云端 Key。');
  expect(run).toHaveBeenLastCalledWith({ type: 'apply', ticket: 'remove', savedCode: false, conflicts: {} });
});

it('locks the vault until approval or recovery and clears a rejected recovery code', async () => {
  const locked: AccountStatus = { ...ready, state: 'locked', approvalCode: 'FAKE1-FAKE2' };
  const { run } = setup(locked, a => a.type === 'recover'
    ? { ok: false, status: locked, error: 'Invalid recovery code' } : { ok: true, status: ready });
  await screen.findByText('FAKE1-FAKE2');
  expect(screen.queryByText('预览同步')).toBeNull();
  fill('恢复码', 'MS1-invalid');
  click('用恢复码解锁');
  await screen.findByRole('alert');
  expect((screen.getByLabelText('恢复码') as HTMLInputElement).value).toBe('');
  click('已批准，重新检查');
  await screen.findByText('预览同步');
  expect(run).toHaveBeenLastCalledWith({ type: 'refresh' });
});

it('requires a separate deletion confirmation and an eight-digit code', async () => {
  const { run } = setup(ready, () => ({ ok: true, status: ready }));
  await screen.findByText('删除云端账号');
  click('删除云端账号');
  await screen.findByText('永久删除云端账号');
  expect(button('永久删除云端账号').disabled).toBe(true);
  click('发送验证码');
  await screen.findByText(/验证码已发送/);
  expect(run).toHaveBeenLastCalledWith({ type: 'code', email: ready.email });
  fill('邮箱验证码', '87654321');
  click('永久删除云端账号');
  await screen.findByText('已删除云端账号。');
  expect(run).toHaveBeenLastCalledWith({ type: 'delete', code: '87654321' });
});

it('shows the relay host, skips local addresses and requires a single explicit address and key decision', async () => {
  const status: AccountStatus = { ...passwordReady, providers: [
    { id: 'custom', name: '团队中转', customHost: 'relay.example.test:8443', differentAddress: true,
      localKey: true, cloudKey: true, localModels: 1, cloudModels: 1 },
    ready.providers[2]
  ] };
  const { run } = setup(status, action => action.type === 'preview' ? { ok: true, status, preview: {
    ticket: 'relay-choice', changes: action.selection.keys.length ? [{
      id: 'provider:custom', title: '团队中转', action: 'conflict', differentAddress: true,
      local: '团队中转 · https://relay.example.test:8443/a/v1 · 已配置 Key',
      cloud: '个人中转 · https://relay.example.test:8443/b/v1 · 已配置 Key'
    }] : [], retainedProviders: action.selection.keys.length ? [] : ['团队中转']
  } } : { ok: true, status });
  await screen.findByText('relay.example.test:8443');
  expect(screen.getByText(/自定义服务商.*显示名称/)).toBeTruthy();
  expect(screen.getByText(/两端地址不同，请在预览中选择/)).toBeTruthy();
  expect(screen.getByText(/本机地址和不支持的配置/)).toBeTruthy();
  expect(screen.queryByLabelText('Local only · API Key')).toBeNull();
  click('预览同步');
  await screen.findByText(/两端配置均已保留/);
  click('返回');
  const relay = await screen.findByRole<HTMLInputElement>('checkbox', { name: '团队中转 · API Key' });
  expect(relay.checked).toBe(false);
  fireEvent.click(relay);
  click('预览同步');
  await screen.findByText(/另一端的 Key 也会被清除/);
  expect(run).toHaveBeenLastCalledWith({ type: 'preview', selection: { preferences: true, models: true, keys: ['custom'] } });
  const review = screen.getByRole('group', { name: '团队中转' }).closest('.s-row')!;
  expect(review.textContent).toContain('/a/v1');
  expect(review.textContent).toContain('/b/v1');
  expect(button('确认同步').disabled).toBe(true);
  click('使用云端');
  expect(button('使用云端').getAttribute('aria-pressed')).toBe('true');
  click('确认同步');
  await screen.findByText(/已同步，后续/);
  expect(run).toHaveBeenLastCalledWith({ type: 'apply', ticket: 'relay-choice', savedCode: false,
    conflicts: { 'provider:custom': 'cloud' } });
});
