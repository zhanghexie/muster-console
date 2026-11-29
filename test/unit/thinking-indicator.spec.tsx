import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revealTickerIdle, resetRevealTickerForTest } from '../../src/renderer/src/chatSurface/revealTicker';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { ThinkingIndicator } from '../../src/renderer/src/components/ThinkingIndicator';
import { MOTION } from '../../src/renderer/src/components/motion';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';
import { setLiveThinkingOnly } from '../../src/renderer/src/thinkingDisplayPreference';
import type { ChatDisplayPart, ChatMessage } from '../../src/shared/types';

const thought = (text: string): ChatDisplayPart => ({ kind: 'thinking', text });
const answer: ChatDisplayPart = { kind: 'text', text: '模型正文' };
const message = (parts: ChatDisplayPart[]): ChatMessage => ({ id: 'thought', role: 'assistant', content: '', createdAt: 1, parts });
const tool = (id: string, status: 'running' | 'ok'): ChatDisplayPart => ({
  kind: 'tool', toolCall: { id, name: 'bash', arguments: JSON.stringify({ command: id }), status }
});

let now: number;
let nextFrame: number;
const frames = new Map<number, FrameRequestCallback>();
const observers = new Map<Element, ResizeObserverCallback>();
const cancel = vi.fn((id: number) => { frames.delete(id); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  now = 0;
  nextFrame = 0;
  frames.clear();
  observers.clear();
  cancel.mockClear();
  resetRevealTickerForTest();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++nextFrame, fn);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { observers.set(target, this.callback); }
    disconnect() {
      for (const [target, callback] of observers) if (callback === this.callback) observers.delete(target);
    }
  });
});

afterEach(() => {
  cleanup();
  resetRevealTickerForTest();
  setInteractionPreferences({ motion: 'system' });
  setLiveThinkingOnly(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function measure(target: Element, width: number): void {
  act(() => observers.get(target)?.([{ target, contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
}

function advance(ms: number, afterFrame?: () => void): void {
  const end = now + ms;
  while (now < end) {
    const step = Math.min(16, end - now);
    now += step;
    const pending = [...frames.values()];
    frames.clear();
    act(() => { pending.forEach(fn => fn(now)); vi.advanceTimersByTime(step); });
    afterFrame?.();
  }
}

function readTrack(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>('.thinking-live-content')!;
}

describe('实时单行思考', () => {
  it('按帧预算向同一个 Text 节点增量追加，位移由观测到的宽度平滑推进', () => {
    const append = vi.spyOn(Text.prototype, 'appendData');
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    const node = track.firstChild;
    expect(node).toBeInstanceOf(Text);
    expect(screen.getByRole('status', { name: '思考中' })).toBeTruthy();
    measure(track.parentElement!, 350);
    view.rerender(<ThinkingIndicator text={'一 二\n三 四五六七八'} durationMs={null} />);
    expect(track.textContent).toBe('');
    advance(230);
    expect(track.textContent).toMatch(/^一 二?/);
    expect(track.textContent).not.toContain('八');
    measure(track, 40);
    const x = () => Number(track.style.transform.match(/translate3d\(([\d.]+)px/)?.[1]);
    const startX = x();
    advance(16);
    const moved = startX - x();
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(4);
    advance(1400);
    expect(track.firstChild).toBe(node);
    expect(track.textContent).toBe('一 二 三 四五六七八');
    expect(append.mock.calls.length).toBeGreaterThan(1);
    measure(track, 144);
    advance(1600);
    expect(revealTickerIdle()).toBe(true);
  });

  it('突发进入光带并停止文本帧，冷却后只显示新到达的慢速文本', () => {
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const first = '快速积压'.repeat(200);
    const feed = (text: string) => view.rerender(<ThinkingIndicator text={text} durationMs={null} />);
    const viewport = view.container.querySelector('.thinking-live-text')!;
    feed(first);
    expect(viewport.getAttribute('data-mode')).toBe('band');
    expect(readTrack(view.container).textContent).toBe('');
    expect(revealTickerIdle()).toBe(true);
    advance(160);
    feed(`${first}内容`);
    expect(viewport.getAttribute('data-mode')).toBe('band');
    advance(4000);
    feed(`${first}内容慢速`);
    advance(300);
    const track = readTrack(view.container);
    expect(track.textContent).toBe('慢速');
    measure(track, 22);
    expect(viewport.getAttribute('data-mode')).toBe('text');
  });

  it.each([
    { rate: 30, expected: 'text', pixelsPerSecond: [145, 190] },
    { rate: 100, expected: 'text', pixelsPerSecond: [225, 280] },
    { rate: 400, expected: 'text', pixelsPerSecond: [380, 445] },
    { rate: 2500, expected: 'band' }
  ])('$rate/s 档显示 $expected，三档文字实际横移速度可区分', ({ rate, expected, pixelsPerSecond }) => {
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    const viewport = track.parentElement!;
    measure(viewport, 350);
    const batch = '字'.repeat(rate / 10);
    let input = '';
    let measured = 0;
    const glyphX = () => Number(track.style.transform.match(/translate3d\(([\d.]+)px/)?.[1] ?? 0) - measured;
    let settledX = 0;
    for (let step = 0; step < 18; step += 1) {
      input += batch;
      view.rerender(<ThinkingIndicator text={input} durationMs={null} />);
      advance(100, () => {
        const width = track.textContent!.length * 10;
        if (width === measured) return;
        measured = width;
        measure(track, width);
      });
      if (expected === 'text') expect(viewport.dataset.mode).not.toBe('band');
      if (step === 9) settledX = glyphX();
    }
    expect(viewport.dataset.mode).toBe(expected);
    if (expected === 'band') expect(revealTickerIdle()).toBe(true);
    else expect(track.textContent!.length).toBeGreaterThan(0);
    if (pixelsPerSecond) {
      const observed = (settledX - glyphX()) / 0.8;
      expect(observed).toBeGreaterThan(pixelsPerSecond[0]);
      expect(observed).toBeLessThan(pixelsPerSecond[1]);
    }
  });

  it('保留待显示文本的最近部分，大批文字结束后有界收尾', () => {
    const text = '旧'.repeat(358) + '尾声';
    const view = render(<ThinkingIndicator text={text} durationMs={null} />);
    const track = readTrack(view.container);
    advance(160);
    expect(track.textContent!.length).toBeGreaterThan(0);
    view.rerender(<ThinkingIndicator text={text} durationMs={8200} />);
    advance(360);
    expect(track.textContent).toMatch(/尾声$/);
    expect(screen.getByRole('status', { name: '已思考 · 8.2s' })).toBeTruthy();
    expect(revealTickerIdle()).toBe(true);
  });

  it('长时间慢速输出只回收左侧已离开遮罩的前缀，并复用原节点', () => {
    const remove = vi.spyOn(Text.prototype, 'deleteData');
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    const node = track.firstChild as Text;
    measure(track.parentElement!, 200);
    let text = '';
    let lastWidth = 0;
    for (let index = 0; index < 56; index += 1) {
      text += '慢速输入';
      view.rerender(<ThinkingIndicator text={text} durationMs={null} />);
      advance(400, () => {
        const width = node.length * 10;
        if (width === lastWidth) return;
        lastWidth = width;
        measure(track, width);
      });
    }
    expect(remove).toHaveBeenCalledWith(0, expect.any(Number));
    expect(track.firstChild).toBe(node);
    expect(node.length).toBeLessThan(text.length / 2);
    expect(text.endsWith(node.data)).toBe(true);
    expect(track.parentElement?.getAttribute('data-mode')).toBe('text');
  });

  it('最终快照省略思考时在原来的槽位淡出，显示一位小数徽章并停止观测', () => {
    const view = render(<ChatMessageView message={message([thought('短思考')])} streaming />);
    const row = view.container.querySelector('.thinking-indicator')!;
    const track = readTrack(view.container);
    advance(8200);
    measure(track, 36);
    act(() => { now += 100; });
    view.rerender(<ChatMessageView message={message([answer])} activityOnly />);
    expect(view.container.querySelector('.thinking-indicator')).toBe(row);
    expect(row.querySelector('.thinking-indicator-live')?.getAttribute('data-mp-stage')).toBe('out');
    expect(row.querySelector('.thinking-indicator-badge')?.textContent).toBe('已思考 · 8.3s');
    expect(row.compareDocumentPosition(screen.getByText('模型正文')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(revealTickerIdle()).toBe(true);
    expect(observers.has(track)).toBe(false);
    advance(MOTION.exitMs + MOTION.microMs);
    expect(row.querySelector('.thinking-indicator-live')).toBeNull();
    expect(view.container.querySelector('.thinking-indicator')).toBe(row);
    expect(screen.queryByText('短思考')).toBeNull();
  });

  it('正常结束前追加最后一小段，直到增量排空才触发淡出', () => {
    const view = render(<ThinkingIndicator text="思" durationMs={null} />);
    const track = readTrack(view.container);
    advance(144);
    expect(track.textContent).toBe('思');
    view.rerender(<ThinkingIndicator text="思考完成" durationMs={8200} />);
    expect(screen.queryByRole('status', { name: '已思考 · 8.2s' })).toBeNull();
    advance(200);
    expect(track.textContent).toBe('思考完成');
    expect(screen.getByRole('status', { name: '已思考 · 8.2s' })).toBeTruthy();
    expect(revealTickerIdle()).toBe(true);
    expect(observers.has(track)).toBe(false);
  });

  it('允许保留思考时，完成徽章在原摘要中启用原生展开', () => {
    setLiveThinkingOnly(false);
    const data = message([thought('原始\n思考')]);
    const view = render(<ChatMessageView message={data} streaming />);
    const summary = view.container.querySelector('.thinking-card > summary')!;
    expect(summary.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(summary);
    expect(summary.parentElement?.hasAttribute('open')).toBe(false);
    advance(1500);
    view.rerender(<ChatMessageView message={{ ...data, parts: [...data.parts!, answer] }} activityOnly />);
    expect(view.container.querySelector('.thinking-card > summary')).toBe(summary);
    expect(summary.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(summary);
    expect(summary.parentElement?.hasAttribute('open')).toBe(true);
    expect(view.container.querySelector('.thinking-body')?.textContent).toBe('原始\n思考');
  });

  it('沿用工具组的原生摘要，完成后保留徽章和下一项工具进度', () => {
    const first = tool('git status', 'ok');
    const second = tool('npm test', 'running');
    const view = render(<ChatMessageView message={message([first, thought('思考文本')])} streaming />);
    const summary = view.container.querySelector('.tool-call-group-details > summary')!;
    const row = summary.querySelector('.thinking-indicator');
    fireEvent.click(summary);
    advance(900);
    view.rerender(<ChatMessageView message={message([first, thought('思考文本'), second])} streaming />);
    expect(view.container.querySelector('.tool-call-group-details > summary')).toBe(summary);
    expect(summary.querySelector('.thinking-indicator')).toBe(row);
    expect(summary.parentElement?.hasAttribute('open')).toBe(true);
    expect(summary.querySelector('.thinking-indicator-badge')?.textContent).toBe('已思考 · 0.9s');
    expect(summary.querySelector('.tool-lite-detail')?.textContent).toBe('npm test');
    advance(MOTION.exitMs + MOTION.microMs);
    expect(screen.queryByText('思考文本')).toBeNull();
  });

  it('应用减少动态设置时立即静止，结束时直接显示徽章', () => {
    const view = render(<ChatMessageView message={message([thought('正在处理')])} streaming />);
    const track = readTrack(view.container);
    advance(160);
    act(() => setInteractionPreferences({ motion: 'reduced' }));
    expect(track.parentElement?.getAttribute('data-mode')).toBe('waiting');
    expect(revealTickerIdle()).toBe(true);
    expect(observers.has(track)).toBe(false);
    view.rerender(<ChatMessageView message={message([thought('正在处理完毕')])} />);
    expect(view.container.querySelector('.thinking-indicator-live')).toBeNull();
    expect(view.container.querySelector('.thinking-indicator-badge')?.textContent).toBe('已思考 · 0.2s');
    expect(revealTickerIdle()).toBe(true);
  });

  it('切走时取消待执行的帧并释放视口与文本观测器', () => {
    const view = render(<ChatMessageView message={message([thought('待渲染')])} streaming />);
    const track = readTrack(view.container);
    const viewport = track.parentElement!;
    expect(observers.has(track) && observers.has(viewport)).toBe(true);
    expect(frames.size).toBe(1);
    view.unmount();
    expect(observers.has(track) || observers.has(viewport)).toBe(false);
    expect(cancel).toHaveBeenCalled();
    expect(revealTickerIdle()).toBe(true);
  });
});
