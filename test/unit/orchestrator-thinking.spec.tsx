import { mockHistoryRange } from './helpers/chat-history-mock';
/**
 * 调度面思考档：status.thinking 推送、actions.setThinking 接线和用量环提示。
 * 回归：orchestratorSurface 不接 thinking / 不把 available 推到 ChatSurfaceView，本文件应转红。
 * 运行: npx vitest run test/unit/orchestrator-thinking.spec.tsx
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { TooltipHost } from '../../src/renderer/src/components/Tooltip';
import {
  ensureOrchestratorHistory,
  getOrchestratorSurface
} from '../../src/renderer/src/chatSurface/orchestratorSurface';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

const CONTEXT = {
  modelId: 'deepseek-chat',
  modelName: 'DeepSeek',
  provider: 'deepseek',
  tokens: null,
  contextWindow: 128000,
  percent: null
};

describe('调度面思考档', () => {
  beforeEach(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  it('orchestratorSurface 接线 setThinking，context 推 status.thinking', async () => {
    mockHistoryRange(currentApiMock(), async () => []);
    currentApiMock().override('chat.getMode', async () => 'default');
    currentApiMock().override('chat.context', async () => ({
      ...CONTEXT,
      thinking: { level: null, available: true }
    }));
    const wsId = 'ws-orch-thinking-status';
    const surface = getOrchestratorSurface(wsId);
    expect(typeof surface.actions.setThinking).toBe('function');
    ensureOrchestratorHistory(wsId);
    await waitFor(() => {
      expect(surface.getSnapshot().status?.thinking).toEqual({ level: null, available: true });
    });
  });

  it('setThinking 走 chat.setThinking 并回写 level', async () => {
    mockHistoryRange(currentApiMock(), async () => []);
    currentApiMock().override('chat.getMode', async () => 'default');
    currentApiMock().override('chat.context', async () => ({
      ...CONTEXT,
      thinking: { level: null, available: true }
    }));
    currentApiMock().override('chat.setThinking', async () => ({
      ok: true,
      thinkingLevel: 'high',
      available: true
    }));
    const wsId = 'ws-orch-thinking-set';
    const surface = getOrchestratorSurface(wsId);
    ensureOrchestratorHistory(wsId);
    await waitFor(() => {
      expect(surface.getSnapshot().status?.thinking?.available).toBe(true);
    });
    const r = await surface.actions.setThinking!('high');
    expect(r.ok).toBe(true);
    expect(currentApiMock().mockOf('chat.setThinking')).toHaveBeenCalledWith('high', wsId);
    expect(surface.getSnapshot().status?.thinking).toEqual({ level: 'high', available: true });
  });

  it('用量环悬停时展示当前思考档，点击不会打开菜单', async () => {
    const user = userEvent.setup();
    mockHistoryRange(currentApiMock(), async () => []);
    currentApiMock().override('chat.getMode', async () => 'default');
    currentApiMock().override('chat.context', async () => ({
      ...CONTEXT,
      thinking: { level: 'max', available: true }
    }));
    const wsId = 'ws-orch-thinking-hint';
    const surface = getOrchestratorSurface(wsId);
    ensureOrchestratorHistory(wsId);
    await waitFor(() => {
      expect(surface.getSnapshot().status?.thinking?.available).toBe(true);
    });
    render(
      <StoreProvider>
        <ChatSurfaceView surface={surface} workspaceId={wsId} />
        <TooltipHost />
      </StoreProvider>
    );
    const ring = await screen.findByRole('img', { name: '上下文用量' });
    expect(ring.getAttribute('aria-description')).toContain('思考强度 · 最高');
    await user.hover(ring);
    expect((await screen.findByRole('tooltip')).textContent).toContain('思考强度 · 最高');
    await user.click(ring);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(currentApiMock().mockOf('chat.setThinking')).not.toHaveBeenCalled();
  });

  it('available=false 时用量环提示省略思考档', async () => {
    mockHistoryRange(currentApiMock(), async () => []);
    currentApiMock().override('chat.getMode', async () => 'default');
    currentApiMock().override('chat.context', async () => ({
      ...CONTEXT,
      thinking: { level: 'high', available: false }
    }));
    const wsId = 'ws-orch-thinking-hidden';
    const surface = getOrchestratorSurface(wsId);
    ensureOrchestratorHistory(wsId);
    await waitFor(() => {
      expect(surface.getSnapshot().status?.thinking).toEqual({ level: 'high', available: false });
    });
    render(
      <StoreProvider>
        <ChatSurfaceView surface={surface} workspaceId={wsId} />
      </StoreProvider>
    );
    const ring = await screen.findByRole('img', { name: '上下文用量' });
    expect(ring.title).toContain('上下文用量');
    expect(ring.getAttribute('aria-description')).not.toContain('思考强度');
  });
});
