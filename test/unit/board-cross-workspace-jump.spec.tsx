/**
 * 全局看板跨工作区跳转并行化与原子切换回归（组件级）：
 * 1. 点击跨工作区会话卡片瞬间：onClose（看板收起动画）与 WorkspaceTransit arm（工作区切换动画）
 *    在同一次点击里并行启动，不再等工作区切换播完才关闭看板；
 * 2. 滑动期间并行发出 sessions.prepareJump 预热目标会话；
 * 3. 切区回执自带 sessions/activeId/targetSessionActivated=true 时，零冗余 sessions.list() 与零二次 sessions.select()；
 * 4. 切区失败时仍严格不标已读、不调 sessions.select；旧 mock 未带回执扩展字段时安全回落。
 */
import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { StoreProvider, useWorkspaceStore } from '../../src/renderer/src/store';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import {
  createWorkspaceTransit,
  WorkspaceTransitContext,
  type SwitchResult
} from '../../src/renderer/src/workspaceTransit';
import {
  clearWorkspaceConfigCacheForTest,
  getCachedWorkspaceConfig,
  prewarmWorkspaceConfigs,
  rememberWorkspaceConfig
} from '../../src/renderer/src/hooks/useWorkspaceFile';
import { isNeedsRead, retainNeedsRead } from '../../src/renderer/src/panels/needsReadStore';
import { setFilterActiveWorkspace, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { jumpToSession } from '../../src/renderer/src/sessionJump';
import { currentApiMock } from './helpers/api-mock';
import type { SessionMeta, WorkspaceSwitchOptions } from '../../src/shared/types';

const WORKSPACES = [
  { id: 'ws-a', path: 'E:/demo/a', name: 'Alpha', openedAt: 1 },
  { id: 'ws-b', path: 'E:/demo/b', name: 'Beta', openedAt: 2 }
];

function makeSession(id: string, name: string, workspaceId: string): SessionMeta {
  return {
    id,
    type: 'terminal',
    name,
    createdAt: 1,
    lastUsedAt: 1,
    launchKind: 'agent',
    runtime: 'pi',
    workspaceId,
    status: 'running',
    lifecycle: 'idle',
    phase: { value: 'needs_you', source: 'model', ts: 1 }
  };
}

beforeEach(() => {
  retainNeedsRead([]);
  clearWorkspaceConfigCacheForTest();
  setFilterActiveWorkspace(false);
  setFreeViewMode('status');
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false
      })) as typeof window.matchMedia;
  }
});

describe('全局看板跨工作区跳转并行化与原子切换', () => {
  it('点击跨区卡片瞬间并行启动看板收起与工作区过场，预热目标会话，且零冗余 sessions.list / sessions.select', async () => {
    const sA = makeSession('s-a1', '甲会话', 'ws-a');
    const sB = makeSession('s-b2', '乙会话', 'ws-b');
    const sessions = [sA, sB];
    const mock = currentApiMock();
    mock.override('workspaces.list', () =>
      Promise.resolve({ workspaces: WORKSPACES, activeWorkspaceId: 'ws-a' })
    );
    mock.override('config.get', () =>
      Promise.resolve({ workspaces: WORKSPACES, activeWorkspaceId: 'ws-a', locale: 'zh-CN' })
    );
    mock.override('sessions.list', () =>
      Promise.resolve({ sessions, activeId: 's-a1' })
    );
    mock.override('workspaces.switch', (_id: string, opts?: WorkspaceSwitchOptions) =>
      Promise.resolve({
        ok: true,
        workspaces: WORKSPACES,
        activeWorkspaceId: 'ws-b',
        sessions,
        boardQueues: [],
        activeId: opts?.targetSessionId ?? 's-b2',
        targetSessionActivated: opts?.targetSessionId === 's-b2'
      })
    );

    // 预热 ws-b 布局缓存（模拟打开看板/空闲预热）
    rememberWorkspaceConfig('ws-b', {});

    const timeline: string[] = [];
    let releaseSlide!: () => void;
    const slideGate = new Promise<void>((resolve) => { releaseSlide = resolve; });

    function Harness(): React.JSX.Element {
      const { switchWorkspace } = useWorkspaceStore();
      const transit = React.useMemo(
        () =>
          createWorkspaceTransit({
            setPhase: (phase, toId) => timeline.push(`transit:${phase ?? 'null'}:${toId}`),
            doSwitch: (id, opts) =>
              opts !== undefined ? switchWorkspace(id, opts) : switchWorkspace(id),
            sleep: () => slideGate,
            nextFrame: () => Promise.resolve(),
            reducedMotion: () => false,
            resolveLayout: (id) => {
              const cached = getCachedWorkspaceConfig(id);
              timeline.push(`layout:${id}:${cached ? 'sync-hit' : 'miss'}`);
              return cached
                ? { leftW: 260, virtualScreen: false, hDock: 'terminal', termRatio: 0.6, gitRatio: 0.4 }
                : null;
            }
          }),
        [switchWorkspace]
      );
      const runTransit = React.useCallback(
        (id: string, opts?: WorkspaceSwitchOptions): Promise<SwitchResult> =>
          opts !== undefined ? transit.run(id, opts) : transit.run(id),
        [transit]
      );
      return (
        <WorkspaceTransitContext.Provider value={runTransit}>
          <BoardPanel onClose={() => timeline.push('board:close')} />
        </WorkspaceTransitContext.Provider>
      );
    }

    render(
      <StoreProvider>
        <Harness />
      </StoreProvider>
    );

    await waitFor(() => {
      expect(document.querySelectorAll('.board-column[data-zone="needsYou"] .board-card').length).toBe(2);
    });
    const listCallsBeforeClick = mock.mockOf('sessions.list').mock.calls.length;

    const targetCard = Array.from(document.querySelectorAll('.board-column[data-zone="needsYou"] .board-card')).find((el) =>
      el.textContent?.includes('乙会话')
    ) as HTMLElement;
    expect(targetCard).toBeTruthy();

    fireEvent.click(targetCard);

    // 关键断言 1：点击后不等 360ms 滑动结束，看板收起、布局同步命中、过场 arm 与后台 prepareJump 全部立即并行启动！
    expect(timeline.slice(0, 3)).toEqual([
      'board:close',
      'layout:ws-b:sync-hit',
      'transit:arm:ws-b'
    ]);
    expect(mock.mockOf('sessions.prepareJump')).toHaveBeenCalledWith('s-b2');
    // 滑动尚未完成前绝不提前发 workspaces.switch，也不提前标已读
    expect(mock.mockOf('workspaces.switch')).not.toHaveBeenCalled();
    expect(isNeedsRead('s-b2')).toBe(false);

    // 放行滑动与淡出
    releaseSlide();

    await waitFor(() => {
      expect(isNeedsRead('s-b2')).toBe(true);
    });
    expect(mock.mockOf('workspaces.switch')).toHaveBeenCalledWith('ws-b', {
      targetSessionId: 's-b2'
    });
    // 关键断言 2：切区回执已带 sessions 与 targetSessionActivated=true，零额外 sessions.list / sessions.select
    expect(mock.mockOf('sessions.list').mock.calls.length).toBe(listCallsBeforeClick);
    expect(mock.mockOf('sessions.select')).not.toHaveBeenCalled();
  });

  it('旧协议/单测切区未返回 targetSessionActivated 时自动回落 sessions.select，失败则不标已读', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.switch', () =>
      Promise.resolve({ ok: true, workspaces: WORKSPACES, activeWorkspaceId: 'ws-b' })
    );
    const okRes = await jumpToSession({
      sessionId: 's-b2',
      workspaceId: 'ws-b',
      activeWorkspaceId: 'ws-a',
      switchWorkspace: (id, opts) => window.api.workspaces.switch(id, opts)
    });
    expect(okRes.ok).toBe(true);
    expect(isNeedsRead('s-b2')).toBe(true);
    expect(mock.mockOf('sessions.select')).toHaveBeenCalledWith('s-b2');

    retainNeedsRead([]);
    mock.mockOf('sessions.select').mockClear();
    mock.override('workspaces.switch', () =>
      Promise.resolve({ ok: false, message: '工作区已关闭' })
    );
    const failRes = await jumpToSession({
      sessionId: 's-b3',
      workspaceId: 'ws-b',
      activeWorkspaceId: 'ws-a',
      switchWorkspace: (id, opts) => window.api.workspaces.switch(id, opts)
    });
    expect(failRes.ok).toBe(false);
    expect(isNeedsRead('s-b3')).toBe(false);
    expect(mock.mockOf('sessions.select')).not.toHaveBeenCalled();
  });

  it('prewarmWorkspaceConfigs 按 workspaceId 并发去重并写入缓存', async () => {
    const mock = currentApiMock();
    mock.override('workspaceFile.getForWorkspace', async (id: string) => ({
      workspaceId: id,
      config: { leftColumnWidth: id === 'ws-b' ? 320 : 260 }
    }));
    prewarmWorkspaceConfigs(['ws-a', 'ws-b', 'ws-b']);
    await waitFor(() => {
      expect(getCachedWorkspaceConfig('ws-b')?.leftColumnWidth).toBe(320);
    });
    expect(mock.mockOf('workspaceFile.getForWorkspace')).toHaveBeenCalledTimes(2);
  });
});
