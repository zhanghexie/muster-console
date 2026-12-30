import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadMailCards, SentMailCard } from '../../src/renderer/src/components/ReadMailCards';
import { MailEnvelopeViewport } from '../../src/renderer/src/components/MailEnvelopeViewport';
import { envelopeDuration, envelopePlaybackRate, envelopeTiming } from '../../src/renderer/src/components/envelope/EnvelopePaper';
import { envelopeTiming as studyTiming } from '../../docs/prototypes/envelope-send/envelope-send';
import { emptyMailEnvelopeState, mailEnvelopeReducer, MAIL_READ_MS, MAIL_STACK_MAX } from '../../src/renderer/src/components/envelope/mailEnvelopeQueue';
import { MOTION } from '../../src/renderer/src/components/motion';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';
import { MAIL_COLLECT_MS, MAIL_SEND_PREVIEW_MS, type MailActivity } from '../../src/shared/mailActivity';
import { currentApiMock } from './helpers/api-mock';

const letter = (id = 'one', extra: Partial<MailActivity> = {}): MailActivity => ({
  id, mailboxWorkspaceId: 'ws', from: 'a', to: 'b', fromName: '设计师', toName: '工程师',
  subject: '按钮布局检查', text: '已完成布局核对，正在继续协作。\n无需用户回复。', totalChars: 30, ts: Date.now(), ...extra
});
const emit = (value = letter()) => act(() => currentApiMock().emit('messages:activity', value));
const offer = (value = letter()) => {
  const registration = currentApiMock().mockOf('mailPresentation.setViewport').mock.calls
    .filter(([, id, active]) => id === value.from && active).at(-1);
  act(() => currentApiMock().emit('messages:departure', {
    requestId: `departure-${value.id}`, viewportId: registration?.[0] ?? 'sender', letter: value
  }));
};
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const scene = () => document.querySelector<HTMLElement>('.mail-envelope-scene');
const animationMs = envelopeDuration / envelopePlaybackRate;
const flightAt = envelopeTiming.flight.delay / envelopePlaybackRate;
type Track = { currentTime: number; playbackRate: number; pause: ReturnType<typeof vi.fn>; play: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
let tracks: Track[];
let previousAnimations: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.useFakeTimers(); setInteractionPreferences({ motion: 'system' });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  currentApiMock().override('mailPresentation.depart', async () => ({ ok: true }));
  tracks = [];
  const byElement = new WeakMap<Element, Track>();
  previousAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: function (this: Element) {
    const existing = byElement.get(this);
    if (existing) return [existing] as unknown as Animation[];
    // Native play() auto-rewinds negative-rate short tracks to their own end.
    const track = { currentTime: 0, playbackRate: 1, pause: vi.fn(), play: vi.fn(() => {
      if (track.playbackRate < 0) track.currentTime = envelopeTiming.top.duration;
    }), cancel: vi.fn() };
    byElement.set(this, track);
    tracks.push(track); return [track] as unknown as Animation[];
  } });
});
afterEach(() => {
  act(() => setInteractionPreferences({ motion: 'system' }));
  vi.restoreAllMocks();
  if (previousAnimations) Object.defineProperty(Element.prototype, 'getAnimations', previousAnimations);
  else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  vi.useRealTimers();
});

describe('前台会话的信封收发展示', () => {
  it('调度视口只展示前台寄信；Worker 来信先于后台活动也不会盖住聊天', () => {
    const mailbox = 'orchestrator:alpha';
    render(<MailEnvelopeViewport mailboxId={mailbox} showIncoming={false} />);
    emit(letter('incoming', { to: mailbox }));
    expect(scene()).toBeNull();
    offer(letter('outgoing', { from: mailbox }));
    expect(scene()?.dataset.phase).toBe('preview');
  });

  it('starts sending after one second and requests the durable send at the flight boundary', async () => {
    expect(envelopeTiming).toBe(studyTiming);
    let stored!: (result: { ok: true }) => void;
    currentApiMock().override('mailPresentation.depart', () => new Promise<{ ok: true }>(resolve => { stored = resolve; }));
    render(<MailEnvelopeViewport mailboxId="a" />);
    offer();
    expect(screen.getByRole('status', { name: '设计师 寄给 工程师' }).textContent).toBe('设计师→工程师');
    expect(scene()?.textContent).toBe('设计师→工程师');
    expect(scene()?.querySelector('.es-sheet-depth, .md-body, .mail-letter-subject')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull(); expect(screen.queryByRole('button')).toBeNull();
    tick(MAIL_SEND_PREVIEW_MS - 1); expect(scene()?.dataset.phase).toBe('preview');
    tick(2); expect(scene()?.dataset.phase).toBe('motion');
    expect(tracks).toHaveLength(1); expect(tracks[0]!.playbackRate).toBe(envelopePlaybackRate);
    const departure = currentApiMock().mockOf('mailPresentation.depart');
    tick(flightAt - 100); expect(departure).not.toHaveBeenCalled();
    tick(150); expect(departure).toHaveBeenCalledWith(expect.any(String), ['departure-one']);
    tick(animationMs);
    expect(tracks[0]!.currentTime).toBe(envelopeTiming.flight.delay);
    expect(tracks[0]!.play).not.toHaveBeenCalled();
    expect(scene()?.dataset.phase).toBe('motion');
    await act(async () => { stored({ ok: true }); });
    expect(tracks[0]!.play).toHaveBeenCalledOnce();
    tick(animationMs + 40); expect(scene()?.dataset.phase).toBe('exit');
    tick(MOTION.exitMs + 100); expect(scene()).toBeNull();
    expect(currentApiMock().mockOf('sessions.sendMessage')).not.toHaveBeenCalled();
    expect(currentApiMock().mockOf('agentTasks.outbox')).not.toHaveBeenCalled();
  });

  it('adds at most half a second for a burst and commits every staged letter at one cue', async () => {
    render(<MailEnvelopeViewport mailboxId="a" />);
    offer(letter('1')); tick(800); offer(letter('2')); offer(letter('3'));
    tick(300); offer(letter('4')); offer(letter('5'));
    expect(scene()?.dataset.count).toBe('5'); expect(document.querySelectorAll('.es-flight')).toHaveLength(MAIL_STACK_MAX);
    tick(399); expect(scene()?.dataset.phase).toBe('preview');
    tick(2); expect(scene()?.dataset.phase).toBe('motion');
    expect(tracks).toHaveLength(MAIL_STACK_MAX);
    offer(letter('later')); expect(scene()?.dataset.count).toBe('5');
    const departure = currentApiMock().mockOf('mailPresentation.depart');
    expect(departure).toHaveBeenNthCalledWith(1, expect.any(String), ['departure-later']);
    await act(async () => { vi.advanceTimersByTime(flightAt + 50); });
    expect(departure).toHaveBeenNthCalledWith(2, expect.any(String), ['departure-1', 'departure-2', 'departure-3', 'departure-4', 'departure-5']);
    tick(animationMs); tick(MOTION.exitMs + 100); expect(scene()).toBeNull();
  });

  it('only schedules the other pane from committed activity, including its full half-second collection window', async () => {
    const incoming = () => document.querySelector<HTMLElement>('[data-mailbox-id="b"] .mail-envelope-scene');
    let committedAt = 0;
    currentApiMock().override('mailPresentation.depart', async () => {
      committedAt = Date.now();
      currentApiMock().emit('messages:activity', letter());
      return { ok: true };
    });
    render(<><MailEnvelopeViewport mailboxId="a" /><MailEnvelopeViewport mailboxId="b" /></>);
    offer();
    tick(MAIL_SEND_PREVIEW_MS + 1); tick(flightAt - 50);
    expect(incoming()).toBeNull();
    await act(async () => { vi.advanceTimersByTime(80); });
    expect(incoming()?.dataset.phase).toBe('collect');
    tick(committedAt + MAIL_COLLECT_MS - Date.now() - 1); expect(incoming()?.dataset.phase).toBe('collect');
    tick(2); expect(incoming()?.dataset.phase).toBe('motion');
  });

  it('dismisses the outgoing envelope if the durable commit fails', async () => {
    currentApiMock().override('mailPresentation.depart', async () => ({ ok: false, error: 'write failed' }));
    render(<MailEnvelopeViewport mailboxId="a" />); offer(); tick(MAIL_SEND_PREVIEW_MS + 1);
    await act(async () => { vi.advanceTimersByTime(flightAt + 50); });
    expect(tracks[0]!.play).not.toHaveBeenCalled();
    expect(scene()?.dataset.phase).toBe('exit');
  });

  it('incoming mail reverses the native transition clock and shows only the route until exit', () => {
    render(<MailEnvelopeViewport mailboxId="b" />); emit();
    expect(scene()?.dataset.phase).toBe('collect'); tick(MAIL_COLLECT_MS + 1);
    expect(scene()?.dataset.phase).toBe('motion');
    expect(tracks[0]!.currentTime).toBe(envelopeDuration); expect(tracks[0]!.playbackRate).toBe(-envelopePlaybackRate);
    expect(scene()?.textContent).toBe('设计师→工程师');
    tick(animationMs / 2); expect(Number(scene()?.dataset.progress)).toBeLessThan(1);
    tick(animationMs / 2 + 40); expect(scene()?.dataset.phase).toBe('preview');
    expect(scene()?.dataset.playing).toBe('false'); expect(screen.getByRole('status').textContent).toBe('设计师→工程师');
    tick(MAIL_READ_MS - 100); expect(scene()?.dataset.phase).toBe('preview');
    tick(150); tick(MOTION.exitMs + 100); expect(scene()).toBeNull();
  });

  it('uses one address for a burst, lists distinct peers and keeps names in sender → recipient order', () => {
    render(<MailEnvelopeViewport mailboxId="b" />);
    emit(); emit(letter('two')); emit(letter('three', { from: 'c', fromName: '产品经理' }));
    expect(scene()?.querySelectorAll('.es-flight')).toHaveLength(3);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(scene()?.textContent).toBe('设计师、产品经理→工程师');
    expect(currentApiMock().mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
  });

  it('opening the stored letter dismisses only its own static envelope in a split view', () => {
    act(() => setInteractionPreferences({ motion: 'reduced' }));
    const saved = letter('m-51', { text: '正文', totalChars: 2 });
    const { container } = render(<>
      <MailEnvelopeViewport mailboxId="a" /><MailEnvelopeViewport mailboxId="b" />
      <SentMailCard letter={{ ...saved, mailboxWorkspaceId: 'other' }} />
      <SentMailCard letter={saved} />
      <ReadMailCards pages={[{ key: 'ws:m-51:0', sender: { sessionId: 'a', name: '设计师' }, text: '正文', offset: 0 }]} />
    </>);
    emit(saved);
    tick(MAIL_COLLECT_MS + 1);
    const [unrelated, sent, received] = container.querySelectorAll('summary');
    fireEvent.click(unrelated!);
    expect(screen.getAllByRole('status')).toHaveLength(2);
    fireEvent.click(sent!);
    expect(container.querySelector('[data-mailbox-id="a"]')).toBeNull();
    expect(container.querySelector('[data-mailbox-id="b"]')).toBeTruthy();
    fireEvent.click(received!);
    expect(scene()).toBeNull();
    expect(screen.getAllByText('正文')).toHaveLength(3);
    expect(currentApiMock().mockOf('sessions.readMailBody')).not.toHaveBeenCalled();
  });

  it('reading during collection skips the matching arrival without releasing a pending send', () => {
    const saved = letter('m-52', { text: '正文', totalChars: 2 });
    const { container } = render(<>
      <MailEnvelopeViewport mailboxId="a" /><MailEnvelopeViewport mailboxId="b" />
      <SentMailCard letter={saved} />
      <ReadMailCards pages={[{ key: 'ws:m-52:0', sender: { sessionId: 'a', name: '设计师' }, text: '正文', offset: 0 }]} />
    </>);
    offer(saved);
    fireEvent.click(container.querySelector('[data-mail-sent] summary')!);
    expect(scene()?.dataset.phase).toBe('preview');
    expect(currentApiMock().mockOf('mailPresentation.depart')).not.toHaveBeenCalled();
    emit(saved);
    expect(container.querySelector('[data-mailbox-id="b"]')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-mail-read] summary')!);
    tick(MAIL_COLLECT_MS + 1);
    expect(container.querySelector('[data-mailbox-id="b"]')).toBeNull();
    expect(container.querySelector('[data-mailbox-id="a"]')).toBeTruthy();
    tick(MAIL_SEND_PREVIEW_MS - MAIL_COLLECT_MS);
    expect(scene()?.dataset.phase).toBe('motion');
    tick(flightAt + 30);
    expect(currentApiMock().mockOf('mailPresentation.depart')).toHaveBeenCalledExactlyOnceWith(expect.any(String), ['departure-m-52']);
  });

  it('does not replay receipt/index changes, irrelevant mail, self mail or duplicate committed events', () => {
    render(<MailEnvelopeViewport mailboxId="b" />);
    act(() => currentApiMock().emit('messages:changed', { at: Date.now() }));
    emit(letter('other', { from: 'c', to: 'd' })); emit(letter('self', { from: 'b' })); expect(scene()).toBeNull();
    emit(); emit(); expect(scene()?.dataset.count).toBe('1');
  });

  it('ignores background events and discards a visible batch on blur without replay on focus', () => {
    const focus = vi.mocked(document.hasFocus); focus.mockReturnValue(false);
    render(<MailEnvelopeViewport mailboxId="a" />); emit(); expect(scene()).toBeNull();
    focus.mockReturnValue(true); act(() => window.dispatchEvent(new Event('focus'))); expect(scene()).toBeNull();
    offer(letter('new')); expect(scene()).not.toBeNull();
    focus.mockReturnValue(false); act(() => window.dispatchEvent(new Event('blur'))); expect(scene()).toBeNull();
    expect(currentApiMock().mockOf('mailPresentation.setViewport')).toHaveBeenLastCalledWith(expect.any(String), 'a', false);
    focus.mockReturnValue(true); act(() => window.dispatchEvent(new Event('focus'))); tick(8000); expect(scene()).toBeNull();
  });

  it('disabled and switched mailboxes discard their pending batch and snapshots', () => {
    const view = render(<MailEnvelopeViewport mailboxId="a" />); offer();
    view.rerender(<MailEnvelopeViewport mailboxId="a" enabled={false} />); expect(scene()).toBeNull();
    emit(letter('hidden')); view.rerender(<MailEnvelopeViewport mailboxId="c" enabled />); expect(scene()).toBeNull();
    emit(letter('for-c', { to: 'c' })); expect(scene()?.dataset.direction).toBe('receive');
  });

  it('leaves final document teardown to the host, while cached views still unregister and resume', () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    const view = render(<MailEnvelopeViewport mailboxId="a" />);
    const registration = currentApiMock().mockOf('mailPresentation.setViewport');
    const pageHide = (persisted: boolean) => act(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }));
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    pageHide(true);
    expect(registration).toHaveBeenLastCalledWith(expect.any(String), 'a', false);
    visibility.mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(registration).toHaveBeenLastCalledWith(expect.any(String), 'a', true);
    registration.mockClear();
    pageHide(false);
    view.unmount();
    expect(registration).not.toHaveBeenCalled();
  });

  it('a hidden document clears queued motion and does not return it on visibility restore', () => {
    render(<MailEnvelopeViewport mailboxId="a" />); offer();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange'))); expect(scene()).toBeNull();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange'))); tick(8000); expect(scene()).toBeNull();
  });

  it('reduced motion keeps a static reading interval; changing the preference mid-flight cancels tracks', () => {
    act(() => setInteractionPreferences({ motion: 'reduced' }));
    const view = render(<MailEnvelopeViewport mailboxId="a" />); emit();
    expect(currentApiMock().mockOf('mailPresentation.setViewport')).not.toHaveBeenCalled();
    expect(scene()?.textContent).toBe('设计师→工程师');
    tick(MAIL_SEND_PREVIEW_MS - 1); expect(scene()?.dataset.phase).toBe('preview'); expect(tracks).toHaveLength(0);
    tick(3); tick(MOTION.exitMs + 50); expect(scene()).toBeNull();
    act(() => setInteractionPreferences({ motion: 'system' })); offer(letter('motion')); tick(MAIL_SEND_PREVIEW_MS + 1);
    expect(scene()?.dataset.phase).toBe('motion');
    act(() => setInteractionPreferences({ motion: 'reduced' })); tick(MOTION.exitMs + 50); expect(scene()).toBeNull();
    expect(tracks.every(track => track.cancel.mock.calls.length > 0)).toBe(true); view.unmount();
  });

  it('unmount cancels animation objects, timers, RAF and the mail subscription', () => {
    const view = render(<MailEnvelopeViewport mailboxId="a" />); offer(); tick(MAIL_SEND_PREVIEW_MS + 1);
    view.unmount(); expect(tracks[0]!.cancel).toHaveBeenCalled();
    emit(letter('after')); tick(10000); expect(scene()).toBeNull(); expect(vi.getTimerCount()).toBe(0);
  });

  it('a long burst bounds visible pages and pending receipts while retaining the total count', () => {
    let state = emptyMailEnvelopeState();
    for (let i = 0; i < 100; i++) state = mailEnvelopeReducer(state, { type: 'arrive', direction: 'send', letter: letter(String(i)), now: i });
    expect(state.active?.count).toBe(100); expect(state.active?.letters).toHaveLength(MAIL_STACK_MAX);
    state = mailEnvelopeReducer(state, { type: 'begin' });
    for (let i = 0; i < 100; i++) state = mailEnvelopeReducer(state, { type: 'arrive', direction: i % 2 ? 'send' : 'receive', letter: letter(String(i)), now: i });
    expect(state.pendingReceive?.count).toBe(50);
    expect(state.pendingReceive?.letters).toHaveLength(MAIL_STACK_MAX);
  });
});
