/**
 * Composer 上下文用量环在悬浮提示里显示用量、思考档和更新时间。
 * 运行: npx vitest run test/unit/agent-composer-usage.spec.tsx
 */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

vi.mock('../../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }));

function renderComposer(usage: {
  tokens: number | null;
  contextWindow: number;
  ts?: number;
  stale?: boolean;
}) {
  return render(
    <StoreProvider>
      <AgentComposer
        workspaceId="ws-1"
        busy={false}
        surfaceKind="gui-session"
        onSend={async () => true}
        onClear={async () => undefined}
        chatStatus={{
          modelLabel: 'GLM',
          usage
        }}
      />
    </StoreProvider>
  );
}

describe('AgentComposer 上下文用量', () => {
  it('陈旧用量的悬浮提示显示最后更新时间', () => {
    renderComposer({
      tokens: 88000,
      contextWindow: 200000,
      ts: Date.now() - 60_000,
      stale: true
    });
    expect(screen.getByRole('img', { name: '上下文用量' }).title).toContain('最后更新');
  });

  it('实时用量不显示最后更新', () => {
    renderComposer({
      tokens: 88000,
      contextWindow: 200000,
      ts: Date.now(),
      stale: false
    });
    expect(screen.getByRole('img', { name: '上下文用量' }).title).not.toContain('最后更新');
  });

  it.each(['dispatch', 'gui-session'] as const)('%s 用量只在悬浮提示里显示，点击圆环不打开面板', surfaceKind => {
    render(<StoreProvider><AgentComposer workspaceId="ws-compact" surfaceKind={surfaceKind} busy={false}
      mode="default" onModeChange={() => {}} onSend={async () => true}
      chatStatus={{ modelLabel: 'Core', thinkingLevel: 'high', usage: { tokens: 170_000, contextWindow: 1_000_000 } }} /></StoreProvider>);
    const ring = screen.getByRole('img', { name: '上下文用量' });
    expect(ring.textContent).toBe('');
    expect(ring.querySelector('svg')).not.toBeNull();
    expect(ring.title).toBe('上下文用量\n17% · 170k/1M\n思考强度 · 高');
    expect(ring.tabIndex).toBe(0);
    fireEvent.click(ring);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    const mode = screen.getByRole('button', { name: '权限模式 · 默认' });
    expect(mode.textContent).toBe('');
    fireEvent.click(mode);
    expect(screen.getByText('默认')).toBeTruthy();
  });

  it.each([
    ['dispatch', 'orchestrator:ws-compact'], ['gui-session', 'worker-compact']
  ] as const)('%s 的后台任务用图标和数量，仍可打开面板并标为已读', async (surfaceKind, sessionId) => {
    const api = currentApiMock();
    api.override('bgTasks.list', async () => ({ tasks: [{ id: 'bg1', parentSessionId: sessionId,
      kind: 'timer', label: '检查进度', detail: '检查进度', status: 'running', createdAt: 1, unread: true }], messages: {} }));
    render(<StoreProvider><AgentComposer workspaceId="ws-compact" surfaceKind={surfaceKind} busy={false} onSend={async () => true}
      bgTasks={{ sessionId }} /></StoreProvider>);
    const trigger = await screen.findByRole('button', { name: '后台任务' });
    expect(trigger.textContent).toBe('1');
    expect(trigger.querySelector('svg')).not.toBeNull();
    expect(trigger.getAttribute('title')).toContain('检查进度');
    fireEvent.click(trigger);
    const panel = await screen.findByRole('dialog', { name: '后台任务' }, { timeout: 3500 });
    expect(within(panel).getAllByText('检查进度').length).toBeGreaterThan(0);
    fireEvent.click(trigger);
    expect(api.mockOf('bgTasks.markRead')).toHaveBeenCalledWith(sessionId);
  });
});
