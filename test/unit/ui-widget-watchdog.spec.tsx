/**
 * ma-ui 部件运行期心跳看门狗与单卡熔断回归：
 * 1. 真实生成的 `UI_SHARED_JS`（含 `bridge.js`）在 framed 环境下发出 `ready { heartbeat: true }`，
 *    收到父窗口 `ping` 后正常回传 `pong` 且不抛出 `emit is not defined` 等错误；
 * 2. 历史已落盘 v2 卡片（`ready` 不带 `heartbeat: true`）绝不被误杀、不发无效 `ping`；
 * 3. 声明 `heartbeat: true` 的活跃卡周期性 `ping -> pong` 存活；冻结失联后熔断卸载 `<iframe>` 并支持重试；
 * 4. `visibilitychange` 切后台 / `IntersectionObserver` 滚出视口时暂停心跳并清空待超时态，恢复后重新计时。
 */
import React from 'react';
import vm from 'node:vm';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownBody } from '../../src/renderer/src/components/MarkdownBody';
import {
  WIDGET_HEARTBEAT_INTERVAL_MS,
  WIDGET_HEARTBEAT_TIMEOUT_MS
} from '../../src/renderer/src/chatSurface/UiWidgetCard';
import { UI_SHARED_RUNTIME_JS } from '../../src/main/uiAssets';
import { currentApiMock } from './helpers/api-mock';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
);

const INLINE_PATH = 'E:/data/agent-sessions/sg-hb/ui/1-loop.inline.html';
const INLINE_MD = `[心跳测试卡](${INLINE_PATH})`;

function stubContentWindow(iframe: Element, win: unknown): void {
  Object.defineProperty(iframe, 'contentWindow', { value: win, configurable: true });
}

function postFromWidget(win: unknown, data: unknown): void {
  window.dispatchEvent(
    new MessageEvent('message', { data: { v: 2, ...(data as object) }, source: win as unknown as Window })
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});

describe('UiWidgetCard 运行期心跳看门狗与单卡熔断', () => {
  it('真实生成的 UI_SHARED_JS (bridge.js) 声明 heartbeat 能力并真实响应 ping -> pong（零 error）', () => {
    const sentToParent: Array<Record<string, unknown>> = [];
    const parentWin = {
      postMessage: (msg: Record<string, unknown>) => { sentToParent.push(msg); }
    };
    const msgListeners: Array<(e: { source: unknown; data: unknown }) => void> = [];
    const docEl = {
      classList: { add: () => {} },
      dataset: {} as Record<string, string>,
      style: { setProperty: () => {} },
      scrollHeight: 120
    };
    const fakeDoc = {
      readyState: 'complete',
      documentElement: docEl,
      body: { scrollHeight: 120, offsetHeight: 120, childElementCount: 1, textContent: 'ok', querySelectorAll: () => [] },
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: () => ({ rel: '', href: '', dataset: {} }),
      head: { append: () => {} }
    };
    const sandbox: Record<string, unknown> = {
      document: fakeDoc,
      parent: parentWin,
      location: { pathname: '/1-loop.inline.html', href: 'muster-ext://local/1-loop.inline.html' },
      CustomEvent: class { constructor(public type: string, public init?: unknown) {} },
      Event: class { constructor(public type: string) {} },
      Element: class {},
      HTMLElement: class {},
      customElements: { get: () => undefined, define: () => {} },
      addEventListener: (type: string, fn: (e: { source: unknown; data: unknown }) => void) => {
        if (type === 'message') msgListeners.push(fn);
      },
      removeEventListener: () => {},
      dispatchEvent: () => true,
      requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
      setTimeout,
      clearTimeout,
      console,
      Object, Array, Map, Set, Promise, JSON, Math, RegExp, Date, Error, Number, String, Boolean, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;

    // 直接从真实生成的 UI_SHARED_RUNTIME_JS 定位 bridge.js IIFE 并在 VM 沙箱执行
    const marker = UI_SHARED_RUNTIME_JS.indexOf('window.maUi&&window.maUi.version===2');
    expect(marker).toBeGreaterThan(-1);
    const bridgeStart = UI_SHARED_RUNTIME_JS.lastIndexOf('(function()', marker);
    expect(bridgeStart).toBeGreaterThan(-1);
    const bridgeEnd = UI_SHARED_RUNTIME_JS.indexOf('(),function(){"use strict";', marker);
    const bridgeBundle = bridgeEnd > bridgeStart
      ? `${UI_SHARED_RUNTIME_JS.slice(bridgeStart, bridgeEnd)}();`
      : UI_SHARED_RUNTIME_JS.slice(bridgeStart);
    expect(bridgeBundle).toMatch(/["']ping["']/);
    expect(bridgeBundle).toMatch(/["']pong["']/);
    vm.runInNewContext(bridgeBundle, sandbox);

    const readyMsg = sentToParent.find(m => m.type === 'ready');
    expect(readyMsg).toMatchObject({ __ma: true, v: 2, type: 'ready', heartbeat: true });

    // 派发父窗口 ping：必须回传 pong 且不得触发 error
    for (const fn of msgListeners) {
      fn({ source: parentWin, data: { __ma: true, type: 'ping', seq: 7 } });
    }
    const pongMsg = sentToParent.find(m => m.type === 'pong');
    expect(pongMsg).toMatchObject({ __ma: true, v: 2, type: 'pong', seq: 7 });
    expect(sentToParent.some(m => m.type === 'error')).toBe(false);
  });

  it('历史已落盘 v2 卡片（ready 无 heartbeat 能力）不被误熔断且不发 ping', async () => {
    vi.useFakeTimers();
    await act(async () => { render(<MarkdownBody text={INLINE_MD} />); });
    const iframe = screen.getByTitle('1-loop.inline.html') as HTMLIFrameElement;
    const source = { postMessage: vi.fn() };
    stubContentWindow(iframe, source);

    act(() => {
      postFromWidget(source, { __ma: true, type: 'ready' });
      postFromWidget(source, { __ma: true, type: 'render', status: 'rendered' });
    });

    // 经过多个心跳周期后，旧卡仍存活且未收到任何 ping
    act(() => { vi.advanceTimersByTime((WIDGET_HEARTBEAT_INTERVAL_MS + WIDGET_HEARTBEAT_TIMEOUT_MS) * 3); });
    const pings = source.postMessage.mock.calls.filter(([msg]) => msg?.type === 'ping');
    expect(pings).toHaveLength(0);
    expect(document.querySelector('iframe')).toBe(iframe);
    expect(document.querySelector('.ma-ui-card.is-missing')).toBeNull();
  });

  it('声明 heartbeat 能力后收到 pong 维持存活，持续无响应时卸载 iframe 并支持点击重试恢复', async () => {
    vi.useFakeTimers();
    await act(async () => { render(<MarkdownBody text={INLINE_MD} />); });
    const iframe = screen.getByTitle('1-loop.inline.html') as HTMLIFrameElement;
    const source = { postMessage: vi.fn() };
    stubContentWindow(iframe, source);

    // 新版 bridge 声明 heartbeat: true 并渲染完成进入 alive 态
    act(() => {
      postFromWidget(source, { __ma: true, type: 'ready', heartbeat: true });
      postFromWidget(source, { __ma: true, type: 'render', status: 'rendered' });
    });
    expect(document.querySelector('.ma-ui-card.is-missing')).toBeNull();

    // 第 1 次心跳 ping -> 及时回复 pong -> 保持存活
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_INTERVAL_MS); });
    expect(source.postMessage).toHaveBeenCalledWith({ __ma: true, type: 'ping', seq: 1 }, '*');
    act(() => postFromWidget(source, { __ma: true, type: 'pong', seq: 1 }));
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_TIMEOUT_MS); });
    expect(document.querySelector('iframe')).toBe(iframe);
    expect(document.querySelector('.ma-ui-card.is-missing')).toBeNull();

    // 第 2 次心跳 ping -> 模拟脚本死循环不再回复 pong -> 超时熔断并卸载 iframe
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_INTERVAL_MS); });
    expect(source.postMessage).toHaveBeenCalledWith({ __ma: true, type: 'ping', seq: 2 }, '*');
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_TIMEOUT_MS); });

    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('交互内容无响应（已自动熔断）');
    expect(currentApiMock().mockOf('uiWidgets.receipt')).toHaveBeenCalledWith(
      INLINE_PATH,
      expect.objectContaining({ status: 'failed', error: '交互内容无响应（已自动熔断）' }),
      expect.any(String)
    );

    // 点击「重试」重新挂出新 iframe
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
    });
    expect(screen.getByTitle('1-loop.inline.html')).toBeTruthy();
  });

  it('visibilitychange 隐藏与滚出视口会暂停心跳并清空待超时态，恢复后重新计时', async () => {
    vi.useFakeTimers();
    const ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { ioCallbacks.push(cb); }
        observe(): void {}
        disconnect(): void {}
      }
    );

    await act(async () => { render(<MarkdownBody text={INLINE_MD} />); });
    // 触发首次滚入视口（懒挂载 + 视口可见）
    act(() => { for (const cb of ioCallbacks) cb([{ isIntersecting: true }]); });
    const iframe = screen.getByTitle('1-loop.inline.html') as HTMLIFrameElement;
    const source = { postMessage: vi.fn() };
    stubContentWindow(iframe, source);

    act(() => {
      postFromWidget(source, { __ma: true, type: 'ready', heartbeat: true });
      postFromWidget(source, { __ma: true, type: 'render', status: 'rendered' });
    });

    // 发出 ping 后立即切后台（不回 pong）：必须清空 awaiting 状态，切回前台不应立刻沿用旧超时误杀
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_INTERVAL_MS); });
    expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ping' }), '*');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { vi.advanceTimersByTime(WIDGET_HEARTBEAT_TIMEOUT_MS + 5000); });
    expect(document.querySelector('iframe')).toBe(iframe);

    // 切回前台仅过去 1s（远小于新周期 6s），不得立刻熔断
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(document.querySelector('iframe')).toBe(iframe);

    // 滚出视口后暂停心跳，不再发 ping
    const pingCountBeforeScrollOut = source.postMessage.mock.calls.filter(([m]) => m?.type === 'ping').length;
    act(() => { for (const cb of ioCallbacks) cb([{ isIntersecting: false }]); });
    act(() => { vi.advanceTimersByTime((WIDGET_HEARTBEAT_INTERVAL_MS + WIDGET_HEARTBEAT_TIMEOUT_MS) * 2); });
    const pingCountAfterScrollOut = source.postMessage.mock.calls.filter(([m]) => m?.type === 'ping').length;
    expect(pingCountAfterScrollOut).toBe(pingCountBeforeScrollOut);
    expect(document.querySelector('iframe')).toBe(iframe);
  });
});
