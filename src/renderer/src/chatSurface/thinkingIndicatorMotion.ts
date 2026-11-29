import { MOTION } from '../components/motion';
import { registerRevealTask } from './revealTicker';

const RATE_WINDOW_SECONDS = 0.45;
const BAND_ENTER_RATE = 1200;
const BAND_LEAVE_RATE = 800;
const MAX_PENDING_UNITS = 1024;
const TRACK_CHECKPOINT = 160;
const MAX_TRACK_UNITS = 1024;
const TRIM_MARGIN = 36;
const MIN_RENDER_RATE = 30;
const MAX_RENDER_RATE = 460;
const BACKLOG_SECONDS = 0.12;
const SCROLL_RESPONSE = 8;
const MAX_FRAME_SECONDS = 1 / 30;
const MAX_FRAME_UNITS = Math.ceil(MAX_RENDER_RATE * MAX_FRAME_SECONDS);

/** Owns one Text node and its observers for the useful lifetime of the live layer. */
export function bindThinkingIndicator(viewport: HTMLElement, track: HTMLElement, onDrained: () => void) {
  const text = track.ownerDocument.createTextNode('');
  track.replaceChildren(text);
  const doc = track.ownerDocument;
  let source = '';
  let pending = '';
  let spacePending = false;
  let credit = 0;
  let rate = 0;
  let sampledAt = 0;
  let bandSince: number | null = null;
  let bandLeaveRate = BAND_LEAVE_RATE;
  let ending = false;
  let stopped = false;
  let detachFrame: (() => void) | undefined;
  let width = 0;
  let viewportWidth = 0;
  let lead = 0;
  let checkpoint: { count: number; width: number } | undefined;
  let trimming = false;

  const rateAt = (now: number): number => rate * Math.exp((sampledAt - now) / (1000 * RATE_WINDOW_SECONDS));
  const position = (): void => { track.style.transform = lead ? `translate3d(${lead}px, 0, 0)` : ''; };

  const observer = new ResizeObserver(entries => {
    if (stopped) return;
    for (const { target, contentRect } of entries) {
      if (target === viewport) {
        viewportWidth = contentRect.width;
        continue;
      }
      const previousWidth = width;
      width = contentRect.width;
      if (bandSince !== null || !width) continue;
      if (!trimming && width > previousWidth) {
        // The track is anchored on the right. Cancel the intrinsic-size change
        // before paint, then move the previously visible glyphs on the ticker.
        lead += width - previousWidth;
        position();
        schedule();
      }
      if (!checkpoint && text.length >= TRACK_CHECKPOINT) checkpoint = { count: text.length, width };
      if (viewport.dataset.mode !== 'text') viewport.dataset.mode = 'text';
    }
  });
  observer.observe(viewport);
  observer.observe(track);
  viewport.dataset.mode = 'waiting';
  position();

  function stopFrame(): void {
    detachFrame?.();
    detachFrame = undefined;
  }

  function dispose(): void {
    if (stopped) return;
    stopped = true;
    stopFrame();
    observer.disconnect();
    doc.removeEventListener('visibilitychange', onVisibilityChange);
  }

  function finish(): void {
    dispose();
    onDrained();
  }

  function schedule(): void {
    if (!detachFrame && !doc.hidden && !stopped) detachFrame = registerRevealTask({ update: tick });
  }

  function onVisibilityChange(): void {
    if (doc.hidden) {
      if (ending) finish();
      else stopFrame();
    } else if (bandSince === null && (pending || lead)) schedule();
  }
  doc.addEventListener('visibilitychange', onVisibilityChange);

  function tick(dt: number, now: number): void {
    dt = Math.min(dt, MAX_FRAME_SECONDS);
    trimming = false;
    if (lead) {
      lead *= Math.exp(-SCROLL_RESPONSE * dt);
      if (lead < 0.2) lead = 0;
      position();
    }
    if (pending) {
      // Spend the character budget independently of the transform. A backlog
      // raises the reveal rate so the smoothed estimate doesn't leave text behind.
      const pace = Math.max(MIN_RENDER_RATE, rateAt(now), pending.length / BACKLOG_SECONDS);
      const renderRate = ending ? MAX_RENDER_RATE : Math.min(MAX_RENDER_RATE, pace);
      credit = Math.min(MAX_FRAME_UNITS, credit + renderRate * dt);
    }
    let appended = false;
    if (checkpoint && viewportWidth && width - checkpoint.width > viewportWidth + lead + TRIM_MARGIN) {
      // All of this prefix is past the left mask. The right anchor keeps the
      // remaining glyphs in place when the track gets shorter.
      trimming = true;
      text.deleteData(0, checkpoint.count);
      checkpoint = undefined;
    } else if (pending) {
      const room = MAX_TRACK_UNITS - text.length;
      if (room < (isHighSurrogate(pending.charCodeAt(0)) ? 2 : 1)) {
        if (ending) finish();
        else showBand(now, MAX_RENDER_RATE);
        return;
      }
      let count = Math.min(pending.length, Math.floor(credit), room);
      if (isHighSurrogate(pending.charCodeAt(count - 1))) count -= 1;
      if (count > 0) {
        text.appendData(pending.slice(0, count));
        pending = pending.slice(count);
        credit -= count;
        appended = true;
      }
    }
    const hasText = pending.length > 1 || (pending.length === 1 && !isHighSurrogate(pending.charCodeAt(0)));
    // Give the observer one paint to compensate the final append's width.
    if (!hasText && ending && !appended && !trimming) finish();
    else if (!ending && !hasText && !lead) { credit = 0; stopFrame(); }
  }

  function showBand(now: number, leaveRate = BAND_LEAVE_RATE): void {
    if (bandSince === null) {
      bandSince = now;
      bandLeaveRate = leaveRate;
    }
    if (viewport.dataset.mode !== 'band') viewport.dataset.mode = 'band';
    pending = '';
    stopFrame();
  }

  function resetTrack(): void {
    text.data = '';
    width = lead = credit = 0;
    checkpoint = undefined;
    spacePending = false;
    position();
  }

  function receive(next: string, done: boolean): void {
    if (stopped) return;
    ending = done;
    const now = performance.now();
    if (next !== source) {
      // Snapshots normally append. Only compare a bounded suffix so the work
      // per chunk does not scale with the length of a long thought.
      const deltaLength = next.length - source.length;
      const overlap = Math.max(0, source.length - 64);
      const append = deltaLength >= 0 && (bandSince !== null || next.startsWith(source.slice(overlap), overlap));
      const start = append ? source.length : 0;
      source = next;
      const size = next.length - start;
      if (!done && (size > 0 || !append)) {
        rate = rateAt(now) + size / RATE_WINDOW_SECONDS;
        sampledAt = now;
        if (rate >= BAND_ENTER_RATE) {
          showBand(now);
          return;
        }
        if (bandSince !== null) {
          if (rate > bandLeaveRate || now - bandSince < MOTION.loopMs) return;
          bandSince = null;
          resetTrack();
        } else if (!append) {
          pending = '';
          resetTrack();
          viewport.dataset.mode = 'waiting';
        }
      }
      if (bandSince === null && (append || !done)) {
        if (pending.length + size + Number(spacePending) > MAX_PENDING_UNITS) {
          if (done) finish();
          else showBand(now, MAX_RENDER_RATE);
          return;
        }
        const chunk = `${spacePending ? ' ' : ''}${next.slice(start).replace(/\s+/g, ' ')}`;
        spacePending = chunk.endsWith(' ');
        const normalized = chunk.trim();
        if (normalized) {
          const needsSpace = (text.length || pending.length) && chunk.startsWith(' ');
          pending += `${needsSpace ? ' ' : ''}${normalized}`;
        }
      }
    }
    if (done && (doc.hidden || bandSince !== null || !pending)) finish();
    else if (bandSince === null && (pending || lead)) schedule();
  }

  return { receive, dispose };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
