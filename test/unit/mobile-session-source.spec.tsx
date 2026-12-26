import { renderWithAppTips as render, getAppTip } from './helpers/app-tips';
import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { WorkspaceInfo } from '../../src/shared/types';
import { StoreProvider } from '../../src/renderer/src/store';
import { getOrchestratorSurface } from '../../src/renderer/src/chatSurface/orchestratorSurface';
import { WorkspaceDetailPage } from '../../src/renderer/src/mobile/pages/WorkspaceDetailPage';
import { currentApiMock } from './helpers/api-mock';

const ws: WorkspaceInfo = { id: 'own', name: 'Own', path: 'E:/A', openedAt: 0, roots: [
  { id: 'a', path: 'E:/A', label: 'Same' }, { id: 'b', path: 'D:/B', label: 'Same' }
], defaultRootId: 'b', controlRoot: 'E:/A', rootsRevision: 3 };
const other: WorkspaceInfo = { id: 'active', name: 'Active', path: 'F:/Other', openedAt: 0 };
const p = () => ({ wsId: 'own', onBack: vi.fn(), onTip: vi.fn(), onOpenChat: vi.fn() });
const data = (workspaces = [ws, other]) => ({ workspaces, activeWorkspaceId: other.id });
beforeEach(() => {
  const api = currentApiMock(); api.override('config.get', async () => data()); api.override('workspaces.list', async () => data());
  api.override('runtimes.list', async () => [{ id: 'pi', label: 'Pi', enabled: true, surface: 'chat' }]);
  api.override('runtimes.availability', async () => ({ runtimes: [{ id: 'pi', label: 'Pi', enabled: true, surface: 'chat' }], acpAgents: [], checkedAt: 1 }));
  api.override('sessions.create', async () => ({ id: 'created' }));
});
it('手机沿用看板判定，已读问题仍在最前，旧完成胶囊不能盖过检查失败', async () => {
  const now = Date.now();
  const base = { type: 'terminal', workspaceId: 'own', runtime: 'pi', lifecycle: 'idle', createdAt: now };
  const rows = [
    { ...base, id: 'idle', name: '空会话', pinned: true },
    { ...base, id: 'worker', name: '报告', phase: { value: 'done', source: 'model', ts: now },
      meta: { workerCompletionNotice: 'enabled' }, liveStatus: { label: '已完成', kind: 'done', ts: now },
      workerDelivery: { assignmentId: 'worker:worker', origin: { requestId: 'r', inputId: 'i' }, review: 'pending',
        revision: 3, round: 1, deliveryRef: 'report', checks: [{ required: true, status: 'fail' }] } },
    { ...base, id: 'sent', name: '等待核验的报告', meta: { workerCompletionNotice: 'enabled' },
      workerDelivery: { assignmentId: 'worker:sent', origin: { requestId: 'r', inputId: 'i' }, review: 'pending',
        revision: 1, round: 1, deliveryRef: 'v1', pendingSince: now - 30000,
        mail: { messageId: 'm', mailboxWorkspaceId: 'own', storedAt: now - 30000 } } },
    { ...base, id: 'ask', name: '确认', boardRequests: [{ id: 'a', kind: 'question', desktopOnly: true }] },
    { ...base, id: 'result', name: '回复', boardReply: { id: 'a1', finishedAt: now } },
    { ...base, id: 'attention', name: '中断', lifecycle: 'starting', createdAt: 1 }
  ];
  currentApiMock().override('sessions.list', async () => ({ sessions: rows, activeId: 'ask',
    boardQueues: [{ workspaceId: 'own', queued: 3, starting: 0, since: now }] }));
  const props = p(); render(view(props));
  await screen.findByText('检查未通过');
  expect([...document.querySelectorAll('.ma-session-row .session-capsule-label')].map(n => n.textContent))
    .toEqual(['待答复', '暂无信号', '检查未通过', '待调度处理', '已回复', '空闲']);
  expect(screen.queryByText('已完成')).toBeNull();
  expect(screen.getByText(/3 项排队中/)).toBeTruthy();
  const add = screen.getByRole('button', { name: '新建会话' });
  expect(add.closest('.ma-topbar')).toBeTruthy();
  expect(add.closest('.ma-scroll')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(props.onBack).toHaveBeenCalledOnce();
  const first = document.querySelector('.ma-session-row')!;
  expect(first.textContent).toContain('请在电脑端处理');
  fireEvent.click(first);
  expect(props.onOpenChat).toHaveBeenCalledWith('own', { kind: 'session', sessionId: 'ask' });
});

it('手机工作区展示尚在有效期的归档成果，显示合入数量且不唤醒已归档会话', async () => {
  const now = Date.now();
  const row = { type: 'terminal', workspaceId: 'own', runtime: 'pi', archived: true, createdAt: 1 };
  const receipt = { actor: 'human', decision: 'passed', at: now, repositoryCount: 2,
    results: [{ repo: 'a', status: 'merged' }, { repo: 'b', status: 'already-merged' }] };
  currentApiMock().override('sessions.list', async () => ({ activeId: null, sessions: [
    { ...row, id: 'ok', name: '手机同步', acceptanceLog: [receipt] },
    { ...row, id: 'old', name: '过期记录', acceptanceLog: [{ ...receipt, at: 1 }] },
    { ...row, id: 'archived', name: '手动收起' }
  ] }));
  const props = p();
  render(view(props));
  expect(await screen.findByText('已合入')).toBeTruthy();
  expect(screen.getByText(/2\/2 个仓库已完成合入/)).toBeTruthy();
  expect(screen.queryByText(/过期记录/)).toBeNull();
  expect(screen.queryByText(/手动收起/)).toBeNull();
  const result = screen.getByText(/手机同步/);
  expect(result.closest('button')).toBeNull();
  fireEvent.click(result);
  expect(props.onOpenChat).not.toHaveBeenCalled();
});

it('调度卡只呈现当前授权和可见回复，下一次采样撤销已答复的提示', async () => {
  vi.useFakeTimers();
  const surface = getOrchestratorSurface(ws.id);
  const original = surface.getSnapshot();
  const snapshot = vi.spyOn(surface, 'getSnapshot');
  try {
    const question = { role: 'assistant', createdAt: Date.now(), content: 'local details',
      userQuestion: { status: 'pending', questionId: 'qa', approval: true, localOnly: true } };
    snapshot.mockReturnValue({ ...original, busy: true, messages: [question] });
    const props = p();
    const { container, unmount } = render(view(props));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const card = container.querySelector('.ma-dispatch-card')!;
    expect(card.textContent).toContain('待授权');
    expect(card.textContent).toContain('请在电脑端处理');
    expect(card.textContent).not.toContain('local details');
    snapshot.mockReturnValue({ ...original, busy: false, messages: [
      { role: 'assistant', content: '检查**已恢复** [详情](https://example.org/' + 'long/'.repeat(24) + ')', finishedAt: Date.now() }, { host: true, content: 'hidden' }
    ] });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(card.textContent).toContain('已回复');
    expect(card.textContent).toContain('检查已恢复 详情');
    expect(card.querySelector('strong')?.textContent).toBe('已恢复');
    expect(card.querySelector('a')).toBeNull();
    expect(card.textContent).not.toContain('https:');
    expect(card.textContent).not.toContain('待授权');
    fireEvent.click(card);
    expect(props.onOpenChat).toHaveBeenCalledWith('own', { kind: 'dispatch' });
    unmount();
  } finally {
    snapshot.mockRestore();
    vi.useRealTimers();
  }
});

const open = async () => {
  const button = screen.getByRole('button', { name: '新建会话' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button); await screen.findByRole('button', { name: 'Pi' });
};
const view = (props: ReturnType<typeof p>) => <StoreProvider><WorkspaceDetailPage {...props} /></StoreProvider>;

it('工作区清单未加载时不能创建，加载后选择正确默认根', async () => {
  let finish!: (v: ReturnType<typeof data>) => void;
  const pending = new Promise<ReturnType<typeof data>>(resolve => { finish = resolve; });
  const api = currentApiMock(); api.override('config.get', () => pending); api.override('workspaces.list', () => pending);
  render(view(p())); expect(screen.getByRole('button', { name: '新建会话' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '新建会话' })); expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => finish(data())); await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(api.mockOf('sessions.create')).toHaveBeenCalledWith({ runtime: 'pi', workspaceId: 'own', rootId: 'b', rootsRevision: 3 }));
});

it('手机新会话绑定显示的工作区和默认第二根，不使用全局活动工作区', async () => {
  const props = p(); render(view(props)); await waitFor(() => expect(currentApiMock().mockOf('workspaces.list')).toHaveBeenCalled());
  await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(props.onOpenChat).toHaveBeenCalledWith('own', { kind: 'session', sessionId: 'created' }));
  expect(currentApiMock().mockOf('sessions.create')).toHaveBeenCalledWith({ runtime: 'pi', workspaceId: 'own', rootId: 'b', rootsRevision: 3 });
});

it('手选根和默认变更保持选择，根移除后须显式重选', async () => {
  render(view(p())); await open();
  await act(async () => currentApiMock().emit('workspaces:changed', data([{ ...ws, defaultRootId: 'a', rootsRevision: 4 }, other])));
  expect(screen.getByText('D:/B')).toBeTruthy();
  await act(async () => currentApiMock().emit('workspaces:changed', data([{ ...ws, defaultRootId: 'a', roots: [ws.roots![0]], rootsRevision: 5 }, other])));
  expect(getAppTip().textContent).toMatch(/所选源文件夹已失效/);
  expect(screen.getByRole('button', { name: 'Pi' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '运行位置' }));
  fireEvent.click(await screen.findByRole('option', { name: 'E:/A' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(currentApiMock().mockOf('sessions.create')).toHaveBeenCalledWith({ runtime: 'pi', workspaceId: 'own', rootId: 'a', rootsRevision: 5 }));
});

it('创建失败保留抽屉/目录并显示原因，重试不会重复创建', async () => {
  const props = p(); const api = currentApiMock(); api.mockOf('sessions.create').mockRejectedValueOnce(new Error('offline'));
  render(view(props)); await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(props.onTip).toHaveBeenCalledWith('offline'));
  expect(screen.getByRole('button', { name: 'Pi' })).toBeTruthy(); expect(props.onOpenChat).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(props.onOpenChat).toHaveBeenCalledOnce()); expect(api.mockOf('sessions.create')).toHaveBeenCalledTimes(2);
});

it('页面切换或卸载后的创建返回不跳转、不向其他工作区发提示', async () => {
  const props = p(); let resolve!: (v: unknown) => void;
  currentApiMock().mockOf('sessions.create').mockImplementation(() => new Promise(done => { resolve = done; }));
  const instance = render(view(props)); await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(currentApiMock().mockOf('sessions.create')).toHaveBeenCalledOnce());
  instance.rerender(view({ ...props, wsId: 'active' })); await act(async () => resolve({ id: 'late' }));
  expect(props.onOpenChat).not.toHaveBeenCalled(); expect(props.onTip).not.toHaveBeenCalled();
  await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(currentApiMock().mockOf('sessions.create')).toHaveBeenCalledTimes(2)); instance.unmount();
  await act(async () => resolve({ id: 'unmounted' })); expect(props.onOpenChat).not.toHaveBeenCalled();
});

it('关闭工作区后不回落活动区，旧单根使用稳定 ID', async () => {
  const props = p(); const instance = render(view(props)); await open();
  await act(async () => currentApiMock().emit('workspaces:changed', data([other])));
  expect(getAppTip().textContent).toMatch(/请先打开工作区/);
  expect(screen.getByRole('button', { name: 'Pi' }).hasAttribute('disabled')).toBe(true);
  instance.rerender(view({ ...props, wsId: 'active' })); await open(); fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(currentApiMock().mockOf('sessions.create')).toHaveBeenCalledWith({ runtime: 'pi', workspaceId: 'active', rootId: 'root-active', rootsRevision: undefined }));
});

it('手机新建的检测失败不回落注册类型，重新检测保留源文件夹', async () => {
  const api = currentApiMock(); let reject!: (error: Error) => void;
  api.override('runtimes.availability', () => new Promise((_resolve, fail) => { reject = fail; }));
  const props = p(); render(view(props));
  const fab = screen.getByRole('button', { name: '新建会话' });
  await waitFor(() => expect((fab as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(fab);
  expect(screen.getByText('正在检测 Worker…')).toBeTruthy(); expect(screen.queryByRole('button', { name: 'Pi' })).toBeNull();
  await act(async () => reject(new Error('probe offline')));
  expect(screen.getByText('Worker 检测失败：probe offline')).toBeTruthy();
  api.override('runtimes.availability', async () => ({ runtimes: [], acpAgents: [], checkedAt: 2 }));
  fireEvent.click(screen.getByRole('button', { name: '重新检测 Worker' }));
  await screen.findByText('暂无可用 Worker，请在设置中安装或配置');
  expect(screen.getByRole('button', { name: '运行位置' }).textContent).toContain('D:/B');
  expect(api.mockOf('sessions.create')).not.toHaveBeenCalled(); expect(props.onOpenChat).not.toHaveBeenCalled();
});

it('手机提交前重检失败不创建，重新检测后用实际可用 ACP 预设', async () => {
  const api = currentApiMock(); const props = p(); render(view(props)); await open();
  api.override('runtimes.availability', async () => ({ runtimes: [], acpAgents: [], checkedAt: 2 }));
  fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
  await waitFor(() => expect(props.onTip).toHaveBeenCalledWith('所选 Worker 已不可用，请重新选择'));
  expect(api.mockOf('sessions.create')).not.toHaveBeenCalled();
  const acp = { id: 'acp', label: 'ACP', enabled: true, surface: 'chat' };
  api.override('runtimes.availability', async () => ({ runtimes: [acp], acpAgents: [{ id: 'codex', name: 'Codex' }], checkedAt: 3 }));
  act(() => api.emit('runtimes:changed', [acp]));
  fireEvent.click(await screen.findByRole('button', { name: 'ACP' }));
  await waitFor(() => expect(api.mockOf('sessions.create')).toHaveBeenCalledWith({ runtime: 'acp', piModeId: 'codex', workspaceId: 'own', rootId: 'b', rootsRevision: 3 }));
});

it('keeps the mobile session choices visible and disabled while rechecking Workers', async () => {
  const api = currentApiMock();
  render(view(p()));
  await open();
  const button = screen.getByRole('button', { name: 'Pi' });
  let finish!: (value: unknown) => void;
  api.override('runtimes.availability', () => new Promise(resolve => { finish = resolve; }));
  act(() => api.emit('runtimes:availabilityChanged', {}));
  expect(screen.getByRole('button', { name: 'Pi' })).toBe(button);
  expect(button).toHaveProperty('disabled', true);
  expect(screen.queryByText('正在检测 Worker…')).toBeNull();
  await act(async () => finish({ runtimes: [], acpAgents: [], checkedAt: 2 }));
  expect(screen.queryByRole('button', { name: 'Pi' })).toBeNull();
  expect(screen.getByRole('button', { name: '重新检测 Worker' })).toBeTruthy();
});
