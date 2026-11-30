import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { ensureOrchestratorHistory, getOrchestratorSurface, resetOrchestratorListenersForTest } from '../../src/renderer/src/chatSurface/orchestratorSurface';
import { useSchedulerReplySnapshots } from '../../src/renderer/src/panels/SchedulerReplyBubble';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';
import { mockHistoryRange } from './helpers/chat-history-mock';

const previous = { id: 'visible-reply', role: 'assistant' as const, content: '前台回答保留', createdAt: 1, finishedAt: 2 };
function Preview({ workspaceId }: { workspaceId: string }) {
  const reply = useSchedulerReplySnapshots([workspaceId])[workspaceId];
  return <output data-testid="preview">{reply && !reply.busy ? reply.text : ''}</output>;
}

describe('调度后台活动', () => {
  beforeEach(() => {
    resetOrchestratorListenersForTest();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    mockHistoryRange(currentApiMock(), async () => [previous]);
  });

  it('重开时由输入框和原停止按钮呈现后台状态，显式发布立即更新前台预览', async () => {
    const workspaceId = 'scheduler-background-cold';
    const api = currentApiMock();
    api.override('chat.state', async () => ({ busy: true, schedulerBackground: true }));
    const surface = getOrchestratorSurface(workspaceId);
    ensureOrchestratorHistory(workspaceId);
    const view = render(<StoreProvider><ChatSurfaceView surface={surface} workspaceId={workspaceId} findEnabled={false} />
      <Preview workspaceId={workspaceId} /></StoreProvider>);
    const stop = await screen.findByRole('button', { name: '停止后台处理' });
    expect(stop.title).toContain('排队');
    expect(stop.title).toContain('Enter 加入自动队列');
    expect(view.container.querySelector('.composer-scheduler-activity')).toBeNull();
    const editor = screen.getByRole('textbox');
    expect(editor.getAttribute('aria-placeholder')).toMatch(/后台.*排队/);
    expect(editor.getAttribute('data-placeholder')).toBe(editor.getAttribute('aria-placeholder'));
    fireEvent.click(stop);
    expect(api.mockOf('chat.stop')).toHaveBeenCalledWith(workspaceId);
    editor.textContent = '我还没发送的草稿';
    fireEvent.input(editor);
    await waitFor(() => expect(screen.getByTestId('preview').textContent).toBe(previous.content));
    const msg = { ...previous, id: 'public', content: '需要确认下一阶段', createdAt: 3, finishedAt: 4 };
    act(() => api.emit('agent:message', { workspaceId, ...msg }));
    expect(screen.getByTestId('preview').textContent).toBe(msg.content);
    expect(screen.getByRole('button', { name: '停止后台处理' })).toBe(stop);
    act(() => api.emit('agent:schedulerBackground', { workspaceId, schedulerBackground: false }));
    expect(screen.queryByRole('button', { name: '停止后台处理' })).toBeNull();
    expect(editor.textContent).toBe('我还没发送的草稿');
    expect(editor.getAttribute('data-empty')).toBe('false');
    expect(editor.getAttribute('aria-placeholder')).not.toContain('后台');
    expect(screen.getByTestId('preview').textContent).toBe(msg.content);
    act(() => api.emit('agent:message', { workspaceId, id: 'foreground', role: 'assistant', content: '', createdAt: 5 }));
    const foregroundStop = screen.getByRole('button', { name: '停止' });
    expect(foregroundStop.title).toContain('Enter 加入自动队列');
    expect(editor.getAttribute('aria-placeholder')).not.toContain('后台');
    expect(editor.textContent).toBe('我还没发送的草稿');
    fireEvent.click(foregroundStop);
    expect(api.mockOf('chat.stop')).toHaveBeenCalledTimes(2);
    expect(api.mockOf('chat.stop')).toHaveBeenLastCalledWith(workspaceId);
  });

  it('后台保留提问、自定义占位和禁用输入的语义', async () => {
    const base = { workspaceId: 'scheduler-placeholders', surfaceKind: 'dispatch' as const, busy: true, schedulerBackground: true,
      onSend: vi.fn(), onStop: vi.fn() };
    const component = (props: Partial<React.ComponentProps<typeof AgentComposer>>) =>
      <StoreProvider><AgentComposer {...base} {...props} /></StoreProvider>;
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(component({ pendingQuestion: true })); });
    expect(screen.getByRole('textbox').getAttribute('aria-placeholder')).toBe('输入选项作答，或发送新消息');
    await act(async () => { view.rerender(component({ disabled: true })); });
    const locked = screen.getByRole('textbox');
    expect(locked.getAttribute('aria-disabled')).toBe('true');
    expect(locked.getAttribute('contenteditable')).toBe('false');
    await act(async () => { view.rerender(component({ creation: {
      initialText: '', attachments: { images: [], loading: false, setImages: vi.fn(), setLoading: vi.fn() },
      label: '任务', placeholder: '请输入任务目标', submitLabel: '开始任务', submitDisabled: false,
      allowEmpty: false, cli: false, skillFileReference: false, targetButton: null
    } })); });
    expect(screen.getByRole('textbox', { name: '任务' }).getAttribute('aria-placeholder')).toBe('请输入任务目标');
  });

  it('进出后台不改消息数组和绝对行数，晚到的忙闲快照不能重开后台状态', async () => {
    const workspaceId = 'scheduler-background-race';
    const api = currentApiMock();
    let resolveState!: (s: { busy: boolean; schedulerBackground: boolean }) => void;
    api.override('chat.state', () => new Promise(resolve => { resolveState = resolve; }));
    const surface = getOrchestratorSurface(workspaceId);
    ensureOrchestratorHistory(workspaceId);
    await waitFor(() => expect(surface.getSnapshot().messages).toEqual([previous]));
    const rows = surface.getSnapshot().messages;
    for (const schedulerBackground of [true, false]) {
      api.emit('agent:schedulerBackground', { workspaceId, schedulerBackground });
      const snap = surface.getSnapshot();
      expect(snap.messages).toBe(rows);
      expect(snap.page?.total).toBe(1);
      expect(snap.busy).toBe(schedulerBackground);
    }
    resolveState({ busy: true, schedulerBackground: true });
    await Promise.resolve();
    expect(surface.getSnapshot().busy).toBe(false);
  });
});
