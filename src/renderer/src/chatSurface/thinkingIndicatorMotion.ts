import { MOTION } from '../components/motion';
import { registerRevealTask } from './revealTicker';

const RATE_WINDOW_SECONDS = 0.45;
const BAND_ENTER_RATE = 1200;
const BAND_LEAVE_RATE = 800;
const MAX_PENDING = 32;
const MAX_FINISH_PENDING = 8;
const TRACK_CHECKPOINT = 160;
const MAX_TRACK_UNITS = 1024;
const MAX_RENDER_RATE = 96;
const FINISH_RENDER_RATE = 28;
const BASE_SCROLL_SPEED = 72;
const MAX_SCROLL_SPEED = 440;
const MAX_LEAD = 36;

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
    // Limit missed-frame catch-up as well as speed during regular frames.
    dt = Math.min(dt, 1 / 30);
    const inputRate = rateAt(now);
    trimming = false;
    let appended = false;
    if (lead) {
      // A square-root response separates sustained rates while damping chunk bursts.
      const scrollSpeed = Math.min(MAX_SCROLL_SPEED, BASE_SCROLL_SPEED + 18 * Math.sqrt(inputRate));
      lead -= Math.min(lead * -Math.expm1(-14 * dt), scrollSpeed * dt);
      if (lead < 0.2) lead = 0;
      position();
    }
    if (checkpoint && viewportWidth && width - checkpoint.width > viewportWidth + lead + MAX_LEAD) {
      // All of this prefix is past the left mask. The right anchor keeps the
      // remaining glyphs in place when the track gets shorter.
      trimming = true;
      text.deleteData(0, checkpoint.count);
      checkpoint = undefined;
    } else if (text.length > MAX_TRACK_UNITS - 3) {
      // If no prefix is safely offscreen, keep the current line and wait.
      pending = '';
    } else if (pending && (lead < MAX_LEAD || ending)) {
      const renderRate = ending ? FINISH_RENDER_RATE : Math.min(MAX_RENDER_RATE, Math.max(10, inputRate * 0.9));
      credit = Math.min(3, credit + renderRate * dt);
      let count = Math.min(pending.length, Math.floor(credit));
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

  function showBand(now: number): void {
    bandSince ??= now;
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
      const append = deltaLength >= 0 && (bandSince !== null || deltaLength > MAX_PENDING || next.startsWith(source.slice(overlap), overlap));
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
          if (rate > BAND_LEAVE_RATE || now - bandSince < MOTION.loopMs) return;
          bandSince = null;
          resetTrack();
        } else if (!append) {
          pending = '';
          resetTrack();
          viewport.dataset.mode = 'waiting';
        }
      }
      if (bandSince === null && (append || !done)) {
        const recent = recentUnits(next, MAX_PENDING, start);
        const chunk = `${spacePending ? ' ' : ''}${recent.replace(/\s+/g, ' ')}`;
        spacePending = chunk.endsWith(' ');
        const normalized = chunk.trim();
        if (normalized) {
          const needsSpace = (text.length || pending.length) && chunk.startsWith(' ');
          // Drop stale, unpainted preview content without moving visible glyphs.
          pending = recentUnits(`${pending}${needsSpace ? ' ' : ''}${normalized}`, MAX_PENDING);
        }
      }
    }
    if (done && pending.length > MAX_FINISH_PENDING) pending = recentUnits(pending, MAX_FINISH_PENDING);
    if (done && (doc.hidden || bandSince !== null || !pending)) finish();
    else if (bandSince === null && (pending || lead)) schedule();
  }

  return { receive, dispose };
}

function recentUnits(value: string, limit: number, start = 0): string {
  let offset = Math.max(start, value.length - limit);
  if (offset > start && isHighSurrogate(value.charCodeAt(offset - 1))) offset += 1;
  return value.slice(offset);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
