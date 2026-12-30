import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useSetupProgressRecord } from '../../src/renderer/src/onboarding/useSetupProgressRecord';
import { SetupCompletion } from '../../src/renderer/src/onboarding/WorkbenchSetupGuide';
import { FirstRun, WorkspaceRecovery } from '../../src/renderer/src/onboarding/FirstRun';
import { getSetupModelIssue, readSetupProgress, reconcileSetupStep, writeSetupProgress } from '../../src/renderer/src/onboarding/setupProgress';
import type { LlmConfig } from '../../src/shared/types';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

const dialogPrototype = HTMLDialogElement.prototype;
const showModalDescriptor = Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal');
const closeDescriptor = Object.getOwnPropertyDescriptor(dialogPrototype, 'close');
beforeAll(() => Object.defineProperties(dialogPrototype, {
  showModal: { configurable: true, writable: true, value(this: HTMLDialogElement) { this.open = true; } },
  close: { configurable: true, writable: true, value(this: HTMLDialogElement) { this.open = false; } }
}));
afterAll(() => {
  if (showModalDescriptor) Object.defineProperty(dialogPrototype, 'showModal', showModalDescriptor);
  else Reflect.deleteProperty(dialogPrototype, 'showModal');
  if (closeDescriptor) Object.defineProperty(dialogPrototype, 'close', closeDescriptor);
  else Reflect.deleteProperty(dialogPrototype, 'close');
});
beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false; });
});
afterEach(() => vi.restoreAllMocks());

function start(step: 'tools' | 'model' = 'tools') {
  const props = { step, onAdvanceTools: vi.fn(), onBack: vi.fn(), onSkipModel: vi.fn(), onOpenModelSettings: vi.fn() };
  const view = render(<FirstRun {...props} />);
  return { ...view, props };
}

describe('首次设置弹窗', () => {
  it('自动检测并合并工具，回到工具页会重新检测', async () => {
    const api = currentApiMock();
    api.override('agentSession.listHarnessPickerChoices', async () => ({ checkedAt: 1, choices: [
      { harnessId: 'codex', runtimeId: 'codex-gui', label: 'Codex', surface: 'gui', available: true, status: 'available' },
      { harnessId: 'codex', runtimeId: 'codex', label: 'Codex', surface: 'cli', available: false, status: 'disabled' }
    ] }));
    const { props, rerender } = start();
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '跳过检测' })).toBeNull();
    expect(screen.queryByRole('button', { name: '稍后继续' })).toBeNull();
    await screen.findByText('发现 1 个本机工具，登录状态由工具管理。');
    expect(api.mockOf('runtimes.availability')).toHaveBeenCalledWith(true);
    expect(screen.getAllByText('Codex', { exact: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    expect(props.onAdvanceTools).toHaveBeenCalledOnce();
    rerender(<FirstRun {...props} step="model" />);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '让 Muster Core 使用你的模型' }));
    expect(screen.queryByRole('button', { name: '重新检测' })).toBeNull();
    rerender(<FirstRun {...props} step="tools" />);
    expect(await screen.findByRole('button', { name: '重新检测' })).toBeTruthy();
    expect(api.mockOf('runtimes.availability')).toHaveBeenCalledTimes(2);
  });
  it('等待检测，失败只能重试；没有外部 Harness 可以继续', async () => {
    const api = currentApiMock();
    let fail!: (error: Error) => void;
    api.override('runtimes.availability', () => new Promise((_, reject) => { fail = reject; }));
    const { props } = start();
    const next = screen.getByRole<HTMLButtonElement>('button', { name: '继续' });
    expect(next.disabled).toBe(true);
    expect(screen.getByText('正在检测本机 AI 工具…')).toBeTruthy();
    await act(async () => fail(new Error('offline')));
    expect(screen.getByRole('alert').textContent).toContain('offline');
    fireEvent.click(next);
    expect(props.onAdvanceTools).not.toHaveBeenCalled();
    expect(api.mockOf('agentSession.listHarnessPickerChoices')).not.toHaveBeenCalled();
    api.override('runtimes.availability', async () => ({}));
    api.override('agentSession.listHarnessPickerChoices', async () => ({ choices: [] }));
    fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
    await screen.findByText(/未发现可接入的外部工具/);
    fireEvent.click(next);
    expect(props.onAdvanceTools).toHaveBeenCalledOnce();
  });
  it('检测卡住时可以重试，过期结果不能解锁本次检测', async () => {
    vi.useFakeTimers();
    try {
      const api = currentApiMock();
      let finish!: () => void;
      api.override('runtimes.availability', () => new Promise<void>(resolve => { finish = resolve; }));
      start();
      const stale = finish;
      await act(async () => vi.advanceTimersByTimeAsync(45_000));
      fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => stale());
      expect(api.mockOf('agentSession.listHarnessPickerChoices')).not.toHaveBeenCalled();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: '继续' }).disabled).toBe(true);
      api.override('agentSession.listHarnessPickerChoices', async () => ({ choices: [] }));
      await act(async () => finish());
      expect(screen.getByRole<HTMLButtonElement>('button', { name: '继续' }).disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('从连接模型进入账号恢复，等待引导退场后只交接一次', async () => {
    const restore = vi.fn(), manual = vi.fn();
    render(<FirstRun step="model" onAdvanceTools={vi.fn()} onSkipModel={vi.fn()} onBack={vi.fn()}
      onOpenModelSettings={manual} onRestoreFromAccount={restore} />);
    fireEvent.click(screen.getByRole('button', { name: '从账号恢复' }));
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(manual).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('模型可以稍后配置，也可直接交接实际设置', async () => {
    const { props } = start('model');
    expect(screen.queryByLabelText('API Key')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    expect(props.onBack).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '稍后配置' }));
    expect(props.onSkipModel).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '去模型设置' }));
    await waitFor(() => expect(props.onOpenModelSettings).toHaveBeenCalledOnce());
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalled();
  });
  it('首屏和完成页都不能通过关闭或原生取消退出', () => {
    const view = start('model');
    const cancel = () => {
      const dialog = screen.getByRole('dialog');
      expect(dialog.getAttribute('closedby')).toBe('none');
      expect(screen.queryByRole('button', { name: '稍后继续' })).toBeNull();
      expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
      expect(dialog.hasAttribute('open')).toBe(true);
    };
    cancel();
    view.unmount();
    const finish = vi.fn();
    render(<SetupCompletion setup={{ step: 'finish', hasWorkspace: true, hasSession: false, configuredModel: false,
      deferred: [], move: vi.fn(), onModelReturn: vi.fn(), onToolsChecked: vi.fn(), onVirtualPracticed: vi.fn() }}
      onOpenSettings={vi.fn()} onFinish={finish} onReleased={vi.fn()} />);
    cancel();
    expect(finish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '开始使用集序' }));
    expect(finish).toHaveBeenCalledOnce();
  });
  it('完成后的空工作区恢复仍使用真实目录表单', async () => {
    currentApiMock().override('workspaces.list', async () => ({ workspaces: [], activeWorkspaceId: '', recommendedRoot: '/home/test/Muster' }));
    const restart = vi.fn();
    render(<StoreProvider><WorkspaceRecovery onRestart={restart} /></StoreProvider>);
    expect(await screen.findByRole('button', { name: /使用推荐文件夹/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '创建工作区' })).toBeTruthy();
    currentApiMock().override('sshWorkspace.list', async () => ({ ok: true, profiles: [] }));
    fireEvent.click(screen.getByRole('button', { name: '通过 SSH 连接' }));
    expect(await screen.findByLabelText('SSH 主机')).toBeTruthy();
    expect(currentApiMock().mockOf('workspaces.open')).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'SSH 工作区' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '重新开始新手引导' }));
    expect(restart).toHaveBeenCalledOnce();
  });
});

describe('首装进度', () => {
  const storageKey = 'muster.firstRun.v1';
  afterEach(() => localStorage.removeItem(storageKey));

  it('旧版暂停或跳过工具的进度回到检测，旧完成状态继续保留', () => {
    localStorage.setItem(storageKey, '{"step":"finish","paused":true,"deferred":["model","tools"]}');
    expect(readSetupProgress()).toEqual({ step: 'finish', deferred: ['model'] });
    expect(reconcileSetupStep(readSetupProgress(), 'ws', true)).toBe('tools');
    localStorage.setItem(storageKey, '{"step":"done","deferred":["model"],"dismissed":true}');
    expect(reconcileSetupStep(readSetupProgress(), null, false)).toBe('done');
    localStorage.setItem(storageKey, 'remote');
    expect(readSetupProgress()).toEqual({ step: 'workspace', deferred: [] });
    expect(reconcileSetupStep(readSetupProgress(), 'ws', false)).toBe('tools');
  });

  it('产品中已有工作区或会话也不能推断已完成，开发沙箱预置项目例外', async () => {
    currentApiMock().override('sandbox.getInfo', async () => ({ enabled: false }));
    const view = renderHook(() => useSetupProgressRecord(true, true, 'ws', true));
    await waitFor(() => expect(view.result.current.checkingSandbox).toBe(false));
    expect(view.result.current.progress).toBe('tools');
    expect(readSetupProgress()).toBeNull();
    view.unmount();
    currentApiMock().override('sandbox.getInfo', async () => ({ enabled: true }));
    const sandbox = renderHook(() => useSetupProgressRecord(true, true, 'ws', false));
    await waitFor(() => expect(sandbox.result.current.progress).toBe('done'));
  });

  it('要求有效工作区和虚拟屏练习，跨重启保持已完成的步骤', () => {
    const workspace = { step: 'workspace', toolsChecked: true, deferred: [] } as const;
    expect(writeSetupProgress({ ...workspace, deferred: [] })).toBe(true);
    const saved = readSetupProgress()!;
    expect(reconcileSetupStep(saved, null, false)).toBe('workspace');
    expect(reconcileSetupStep({ ...saved, existingWorkspaceId: 'ws' }, 'ws', false)).toBe('workspace');
    expect(reconcileSetupStep(saved, 'ws', false)).toBe('session');
    expect(reconcileSetupStep(saved, 'ws', true)).toBe('left');
    for (const step of ['board', 'theme', 'finish'] as const) {
      expect(reconcileSetupStep({ ...saved, step }, 'ws', true)).toBe('virtual');
    }
    writeSetupProgress({ ...saved, step: 'finish', virtualPracticed: true });
    expect(reconcileSetupStep(readSetupProgress(), 'ws', false)).toBe('finish');
    expect(reconcileSetupStep(readSetupProgress(), null, true)).toBe('workspace');
  });

  it('已保存的默认模型缺少连接信息时返回具体修正位置', () => {
    const provider = { id: 'custom', name: 'Fixture', baseUrl: 'https://example.invalid', apiKey: 'fixture', models: [{ id: 'model', name: 'Model' }] };
    const issue = (patch: Partial<typeof provider> & { enabled?: boolean }, modelId = 'model') => {
      const llm: LlmConfig = { providers: [{ ...provider, ...patch }], activeProviderId: 'custom', activeModelId: modelId };
      return getSetupModelIssue(llm);
    };
    expect(getSetupModelIssue(undefined)?.settingsItem).toBe('agent-provider');
    expect(issue({ enabled: false })?.settingsItem).toBe('agent-provider-enabled');
    expect(issue({ baseUrl: '' })?.settingsItem).toBe('agent-base-url');
    expect(issue({ apiKey: ' ' })?.settingsItem).toBe('agent-api-key');
    expect(issue({}, 'missing')?.settingsItem).toBe('agent-model-actions');
    expect(issue({})).toBeUndefined();
  });
});
