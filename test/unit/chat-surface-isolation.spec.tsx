/**
 * 会话壳保活与订阅隔离回归：
 * 1. live=false 时 ChatSurfaceView 退订 surface.subscribe，后台高频流式快照零重渲染；
 *    切回 live=true 后立即恢复订阅并同步到最新快照；
 * 2. Store sessions:changed 心跳与 activeId 切换不触发保活 GUI ChatSurfaceView 重渲染，
 *    也不破坏 onFileLink 引用稳定性。
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { StoreProvider } from '../../src/renderer/src/store';
import type { ChatSurface, ChatSurfaceSnapshot } from '../../src/shared/chatSurface';
import { currentApiMock } from './helpers/api-mock';

const transcriptSpy = vi.hoisted(() => ({ renders: vi.fn() }));

vi.mock('../../src/renderer/src/components/AgentComposer', async () => {
  const React = await import('react');
  return { AgentComposer: React.memo(() => null) };
});

vi.mock('../../src/renderer/src/chatSurface/ChatTranscript', async () => {
  const React = await import('react');
  return {
    ChatTranscript: React.memo((props: Record<string, unknown>) => {
      transcriptSpy.renders(props);
      return null;
    })
  };
});

vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });

function makeGuiSurface(sessionId: string) {
  let snapshot: ChatSurfaceSnapshot = {
    messages: [{ id: 'm0', role: 'user', ts: 1, parts: [{ kind: 'text', text: 'initial' }] }],
    busy: false,
    queuedCount: 0,
    queuedItems: [],
    status: null,
    mode: 'auto',
    preset: null
  };
  const listeners = new Set<() => void>();
  const surface: ChatSurface = {
    sessionId,
    caps: { surfaceKind: 'gui-session', draftKey: sessionId },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    actions: {
      send: async () => true,
      stop: () => {},
      clear: async () => {},
      retry: () => {},
      cancelQueued: () => {}
    }
  };
  return {
    surface,
    listeners,
    push(next: Partial<ChatSurfaceSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((l) => l());
    }
  };
}

describe('ChatSurfaceView 保活冻结与 SessionSlice 广播隔离', () => {
  it('live=false 退订 surface 冻结渲染，切回 live=true 立即追上最新快照', async () => {
    transcriptSpy.renders.mockClear();
    currentApiMock().override('sessions.list', async () => ({
      sessions: [{ id: 's-bg', name: 'bg', runtime: 'pi', type: 'terminal', createdAt: 1 }],
      activeId: 's-bg'
    }));
    const { surface, listeners, push } = makeGuiSurface('s-bg');
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <StoreProvider>
          <ChatSurfaceView surface={surface} findEnabled={false} live={true} />
        </StoreProvider>
      );
    });
    expect(listeners.size).toBe(1);
    const liveRenders = transcriptSpy.renders.mock.calls.length;

    // 切入后台保活：必须退订 surface
    await act(async () => {
      view.rerender(
        <StoreProvider>
          <ChatSurfaceView surface={surface} findEnabled={false} live={false} />
        </StoreProvider>
      );
    });
    expect(listeners.size).toBe(0);
    const rendersAfterHide = transcriptSpy.renders.mock.calls.length;

    // 后台连发 20 次流式快照：零重渲染
    act(() => {
      for (let i = 1; i <= 20; i++) {
        push({
          busy: true,
          messages: [{ id: `m-${i}`, role: 'assistant', ts: i, parts: [{ kind: 'text', text: `chunk-${i}` }] }]
        });
      }
    });
    expect(transcriptSpy.renders).toHaveBeenCalledTimes(rendersAfterHide);

    // 切回前台：重新订阅并立即展示 chunk-20
    await act(async () => {
      view.rerender(
        <StoreProvider>
          <ChatSurfaceView surface={surface} findEnabled={false} live={true} />
        </StoreProvider>
      );
    });
    expect(listeners.size).toBe(1);
    expect(transcriptSpy.renders.mock.calls.length).toBeGreaterThan(liveRenders);
    const lastProps = transcriptSpy.renders.mock.lastCall?.[0] as { messages: Array<{ id: string }> };
    expect(lastProps.messages[0]?.id).toBe('m-20');
  });

  it('sessions:changed 心跳与 activeId 切换不触发保活 GUI 会话重渲染或重建 onFileLink', async () => {
    transcriptSpy.renders.mockClear();
    const mock = currentApiMock();
    mock.override('sessions.list', async () => ({
      sessions: [
        { id: 's-a', name: 'A', runtime: 'pi', type: 'terminal', createdAt: 1, activity: 'idle' },
        { id: 's-b', name: 'B', runtime: 'pi', type: 'terminal', createdAt: 2, activity: 'idle' }
      ],
      activeId: 's-a'
    }));
    const { surface } = makeGuiSurface('s-a');
    await act(async () => {
      render(
        <StoreProvider>
          <ChatSurfaceView surface={surface} findEnabled={false} live={true} cwd="E:/repo" />
        </StoreProvider>
      );
    });
    await waitFor(() => expect(transcriptSpy.renders.mock.calls.length).toBeGreaterThan(0));
    const settledCount = transcriptSpy.renders.mock.calls.length;
    const initialOnFileLink = transcriptSpy.renders.mock.lastCall?.[0]?.onFileLink;
    expect(typeof initialOnFileLink).toBe('function');

    // 连续推送其他会话心跳 + 切换 activeId 到 s-b
    act(() => {
      mock.emit('sessions:changed', {
        sessions: [
          { id: 's-a', name: 'A', runtime: 'pi', type: 'terminal', createdAt: 1, activity: 'working', lastOutputAt: 100 },
          { id: 's-b', name: 'B', runtime: 'pi', type: 'terminal', createdAt: 2, activity: 'working', lastOutputAt: 200 }
        ],
        activeId: 's-b'
      });
      mock.emit('sessions:changed', {
        sessions: [
          { id: 's-a', name: 'A', runtime: 'pi', type: 'terminal', createdAt: 1, activity: 'idle', lastOutputAt: 300 },
          { id: 's-b', name: 'B', runtime: 'pi', type: 'terminal', createdAt: 2, activity: 'working', lastOutputAt: 400 }
        ],
        activeId: 's-b'
      });
    });

    expect(transcriptSpy.renders).toHaveBeenCalledTimes(settledCount);
    expect(transcriptSpy.renders.mock.lastCall?.[0]?.onFileLink).toBe(initialOnFileLink);
  });
});
