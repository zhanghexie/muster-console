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
  it('按帧预算向同一个 Text 节点增量追加，不足视口时左锚静止', () => {
    const append = vi.spyOn(Text.prototype, 'appendData');
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    const node = track.firstChild;
    expect(node).toBeInstanceOf(Text);
    expect(screen.getByRole('status', { name: '思考中' })).toBeTruthy();
    measure(track.parentElement!, 350);
    view.rerender(<ThinkingIndicator text={'一 二\n三 四五六七八'} durationMs={null} />);
    expect(track.textContent).toBe('');
    advance(64);
    expect(track.textContent).toMatch(/^一/);
    expect(track.textContent).not.toContain('八');
    measure(track, 40);
    expect(track.style.transform).toBe('');
    advance(16);
    expect(track.style.transform).toBe('');
    advance(1400);
    expect(track.firstChild).toBe(node);
    expect(track.textContent).toBe('一 二 三 四五六七八');
    expect(append.mock.calls.length).toBeGreaterThan(1);
    measure(track, 144);
    advance(1600);
    expect(track.style.transform).toBe('');
    expect(revealTickerIdle()).toBe(true);
  });

  it('突发进入光带并停止文本帧，冷却后只显示新到达的慢速文本', () => {
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const first = '快速积压'.repeat(200);
    const feed = (text: string) => view.rerender(<ThinkingIndicator text={text} durationMs={null} />);
    const viewport = view.container.querySelector('.thinking-live-text')!;
    feed(first);
    advance(160);
    expect(viewport.getAttribute('data-mode')).toBe('band');
    expect(readTrack(view.container).textContent).toBe('');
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

  it.each([30, 100, 400])('%i/s 档稳态追加跟上输入，结束后逐字相等', rate => {
    const append = vi.spyOn(Text.prototype, 'appendData');
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    const viewport = track.parentElement!;
    measure(viewport, 350);
    let input = '';
    let measured = 0;
    let previousLead = 0;
    let travelled = 0;
    const appendedText = () => append.mock.calls.map(([delta]) => delta).join('');
    const readLead = () => Number(track.style.transform.match(/translate3d\((-?[\d.]+)px/)?.[1] ?? 0);
    const measureTrack = () => {
      const width = track.textContent!.length * 10;
      if (width < measured) travelled += measured - width; // 裁剪前跳补偿
      travelled += previousLead - readLead();
      if (width !== measured) {
        measured = width;
        measure(track, width);
      }
      previousLead = readLead();
    };
    let warmupCount = 0;
    let warmupTravel = 0;
    for (let step = 0; step < 40; step += 1) {
      const offset = input.length;
      input += Array.from({ length: rate / 10 }, (_, index) => String.fromCharCode(0x4e00 + offset + index)).join('');
      view.rerender(<ThinkingIndicator text={input} durationMs={null} />);
      advance(100, measureTrack);
      expect(viewport.dataset.mode).toBe('text');
      expect(track.textContent!.length).toBeLessThanOrEqual(1024);
      if (step === 19) {
        warmupCount = appendedText().length;
        warmupTravel = travelled;
      }
    }
    const measuredRate = (appendedText().length - warmupCount) / 2;
    expect(measuredRate).toBeGreaterThanOrEqual(rate * 0.95);
    expect(measuredRate).toBeLessThanOrEqual(rate * 1.05);
    const pixelsPerSecond = (travelled - warmupTravel) / 2;
    expect(pixelsPerSecond).toBeGreaterThan(rate * 9);
    expect(pixelsPerSecond).toBeLessThan(rate * 11);
    expect(input.startsWith(appendedText())).toBe(true);

    input += '最终追加内容完整保留🙂';
    view.rerender(<ThinkingIndicator text={input} durationMs={8200} />);
    advance(1200, measureTrack);
    expect(appendedText()).toBe(input);
    expect(screen.getByRole('status', { name: '已思考 · 8.2s' })).toBeTruthy();
    expect(revealTickerIdle()).toBe(true);
  });

  it('2500/s 档实际切换扫光，切换后停止 appendData', () => {
    const append = vi.spyOn(Text.prototype, 'appendData');
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const viewport = readTrack(view.container).parentElement!;
    let input = '';
    for (let step = 0; step < 4; step += 1) {
      input += '字'.repeat(250);
      view.rerender(<ThinkingIndicator text={input} durationMs={null} />);
      advance(100);
    }
    expect(viewport.dataset.mode).toBe('band');
    const count = append.mock.calls.length;
    view.rerender(<ThinkingIndicator text={input + '字'.repeat(250)} durationMs={null} />);
    advance(400);
    expect(append).toHaveBeenCalledTimes(count);
  });

  it('正常文字结束时排空整批积压再收尾', () => {
    const append = vi.spyOn(Text.prototype, 'appendData');
    const text = '旧'.repeat(358) + '尾声';
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    for (let i = 0; i < 6; i += 1) {
      view.rerender(<ThinkingIndicator text={text.slice(0, (i + 1) * 60)} durationMs={null} />);
      advance(100);
    }
    expect(track.textContent!.length).toBeGreaterThan(0);
    view.rerender(<ThinkingIndicator text={text} durationMs={8200} />);
    advance(1000);
    expect(append.mock.calls.map(([delta]) => delta).join('')).toBe(text);
    expect(screen.getByRole('status', { name: '已思考 · 8.2s' })).toBeTruthy();
    expect(revealTickerIdle()).toBe(true);
  });

  it('帧停顿导致积压超过容量时进入扫光', () => {
    const view = render(<ThinkingIndicator text="" durationMs={null} />);
    const track = readTrack(view.container);
    for (let step = 1; step <= 11; step += 1) {
      now += 300;
      view.rerender(<ThinkingIndicator text={'字'.repeat(step * 100)} durationMs={null} />);
    }
    expect(track.parentElement?.dataset.mode).toBe('band');
    expect(track.textContent).toBe('');
    let input = '字'.repeat(1100);
    for (let step = 0; step < 6; step += 1) {
      advance(250);
      input += '字'.repeat(250);
      view.rerender(<ThinkingIndicator text={input} durationMs={null} />);
    }
    expect(track.parentElement?.dataset.mode).toBe('band');
    advance(4000);
    view.rerender(<ThinkingIndicator text={`${input}恢复`} durationMs={null} />);
    advance(250);
    measure(track, 20);
    expect(track.parentElement?.dataset.mode).toBe('text');
    expect(track.textContent).toBe('恢复');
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

  it('沿用工具组的原生摘要，思考后紧接工具时由工具摘要覆盖徽章', () => {
    const first = tool('git status', 'ok');
    const second = tool('npm test', 'running');
    const view = render(<ChatMessageView message={message([first, thought('思考文本')])} streaming />);
    const summary = view.container.querySelector('.tool-call-group-details > summary')!;
    expect(summary.querySelector('.thinking-indicator')).not.toBeNull();
    fireEvent.click(summary);
    advance(900);
    view.rerender(<ChatMessageView message={message([first, thought('思考文本'), second])} streaming />);
    // 折叠行随最后活动段切换：运行中工具覆盖思考徽章，不再追加在徽章后。
    expect(view.container.querySelector('.tool-call-group-details > summary')).toBe(summary);
    expect(summary.querySelector('.thinking-indicator')).toBeNull();
    expect(summary.querySelector('.thinking-indicator-badge')).toBeNull();
    expect(summary.querySelector('.tool-lite-detail')?.textContent).toBe('npm test');
    expect(summary.textContent).toContain('工具调用');
    expect(summary.parentElement?.hasAttribute('open')).toBe(true);
    // 展开的组里仍保留思考段，可单独查看。
    expect(view.container.querySelector('.tool-call-group-details')?.textContent).toContain('进行了一段思考');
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
