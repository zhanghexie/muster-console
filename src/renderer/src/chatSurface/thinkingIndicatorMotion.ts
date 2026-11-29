import { MOTION } from '../components/motion';
import { registerRevealTask } from './revealTicker';

const RATE_WINDOW_SECONDS = 0.16;
const RATE_BLEND = 0.45;
const RENDER_FOLLOW = 0.92;
const BAND_ENTER_RATE = 1200;
const BAND_LEAVE_RATE = 800;
const MAX_PENDING_UNITS = 1024;
const TRACK_CHECKPOINT = 160;
const MIN_TRACK_KEEP = 48;
const MAX_TRACK_UNITS = 1024;
const TRIM_MARGIN = 36;
const MIN_RENDER_RATE = 30;
const MAX_RENDER_RATE = 460;
const IDLE_RENDER_RATE = 60;
const BACKLOG_SECONDS = 2;
const FINISH_RATE = 2600;
const FINISH_HOLD_MS = 160;
const LEAD_SMOOTHING_SECONDS = 0.4;
const LEAD_GAP_RATE = 0.9;
const LEAD_GAP_BASE = 12;
const MAX_LEAD_GAP = 470;
const EDGE_INSET = 16; // mirrors --thinking-edge: min(16px, 10%)
const MAX_FRAME_SECONDS = 1 / 30;
const MAX_FRAME_UNITS = Math.ceil(FINISH_RATE * MAX_FRAME_SECONDS);

/** Owns one Text node and its observers for the useful lifetime of the live layer. */
export function bindThinkingIndicator(viewport: HTMLElement, track: HTMLElement, onDrained: () => void) {
  const text = track.ownerDocument.createTextNode('');
  track.replaceChildren(text);
  const doc = track.ownerDocument;
  let source = '';
  let pending = '';
  let spacePending = false;
  let credit = 0;
  let rateEst = 0;
  let winAcc = 0;
  let winT = 0;
  let leadRate = 0;
  let bandSince: number | null = null;
  let bandLeaveRate = BAND_LEAVE_RATE;
  let ending = false;
  let stopped = false;
  let detachFrame: (() => void) | undefined;
  let width = 0;
  let viewportWidth = 0;
  let usable = 0;
  let x = 0;
  let wroteX = NaN;
  let checkpoint: { count: number; width: number } | undefined;
  let finishedAt: number | null = null;

  const position = (): void => {
    if (x === wroteX) return;
    wroteX = x;
    track.style.transform = x ? `translate3d(${x.toFixed(2)}px, 0, 0)` : '';
  };

  const observer = new ResizeObserver(entries => {
    if (stopped) return;
    for (const { target, contentRect } of entries) {
      if (target === viewport) {
        viewportWidth = contentRect.width;
        const inset = Math.min(EDGE_INSET, viewportWidth * 0.1);
        usable = Math.max(0, viewportWidth - inset * 2);
      } else {
        width = contentRect.width;
        if (bandSince === null && !checkpoint && text.length >= TRACK_CHECKPOINT) {
          checkpoint = { count: text.length, width };
        }
      }
    }
    // A width change moves the left-anchored target; let the ticker settle it.
    schedule();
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
    } else schedule();
  }
  doc.addEventListener('visibilitychange', onVisibilityChange);

  function enterBand(now: number, leaveRate = BAND_LEAVE_RATE): void {
    bandSince = now;
    bandLeaveRate = leaveRate;
    viewport.dataset.mode = 'band';
    pending = '';
    credit = 0;
    spacePending = false;
    text.data = '';
    width = 0;
    x = 0;
    wroteX = NaN;
    checkpoint = undefined;
    track.style.transform = '';
  }

  function resetTrack(): void {
    text.data = '';
    width = 0;
    credit = 0;
    x = 0;
    wroteX = NaN;
    checkpoint = undefined;
    spacePending = false;
    track.style.transform = '';
  }

  function tick(dt: number, now: number): void {
    dt = Math.min(dt, MAX_FRAME_SECONDS);
    // 1. Throughput window: receive accumulates, the frame evaluates. The band
    // keeps ticking so the estimate can decay and the hysteresis can exit.
    winT += dt;
    if (winT >= RATE_WINDOW_SECONDS) {
      const inst = winAcc / winT;
      rateEst = rateEst ? rateEst * (1 - RATE_BLEND) + inst * RATE_BLEND : inst;
      winAcc = 0;
      winT = 0;
    }
    // 2. Band hysteresis.
    if (!ending) {
      if (bandSince === null) {
        if (rateEst > BAND_ENTER_RATE) {
          enterBand(now);
          return;
        }
      } else if (rateEst <= bandLeaveRate && now - bandSince >= MOTION.loopMs) {
        bandSince = null;
        resetTrack();
        viewport.dataset.mode = 'waiting';
      }
    }
    if (bandSince !== null) return;
    // 3. Append within the frame budget: constant flow plus gentle backlog catch-up.
    let appended = false;
    if (pending) {
      const base = rateEst ? Math.min(MAX_RENDER_RATE, Math.max(MIN_RENDER_RATE, rateEst * RENDER_FOLLOW)) : IDLE_RENDER_RATE;
      const renderRate = ending ? FINISH_RATE : Math.min(MAX_RENDER_RATE, base + pending.length / BACKLOG_SECONDS);
      credit = Math.min(MAX_FRAME_UNITS, credit + renderRate * dt);
      const room = MAX_TRACK_UNITS - text.length;
      if (room < (isHighSurrogate(pending.charCodeAt(0)) ? 2 : 1)) {
        if (ending) finish();
        else enterBand(now, MAX_RENDER_RATE);
        return;
      }
      let count = Math.min(pending.length, Math.floor(credit), room);
      if (count > 0 && isHighSurrogate(pending.charCodeAt(count - 1))) count -= 1;
      if (count > 0) {
        text.appendData(pending.slice(0, count));
        pending = pending.slice(count);
        credit -= count;
        appended = true;
        if (viewport.dataset.mode !== 'text') viewport.dataset.mode = 'text';
      }
    }
    // 4. Left-anchored trim: reclaim the prefix once it is fully past the left
    // mask, compensating x in the same frame so glyphs never jump. Zero DOM reads.
    if (checkpoint && text.length - checkpoint.count >= MIN_TRACK_KEEP && -x - checkpoint.width > TRIM_MARGIN) {
      text.deleteData(0, checkpoint.count);
      x += checkpoint.width;
      width -= checkpoint.width;
      checkpoint = undefined;
    }
    // 5. Position: exponential approach to the left-anchored target, one write.
    leadRate += (rateEst - leadRate) * (1 - Math.exp(-dt / LEAD_SMOOTHING_SECONDS));
    const leadGap = Math.min(leadRate * LEAD_GAP_RATE + LEAD_GAP_BASE, MAX_LEAD_GAP);
    const target = viewportWidth ? Math.min(0, usable - width - leadGap) : 0;
    x += (target - x) * (1 - Math.pow(1e-6, dt));
    if (Math.abs(target - x) < 0.25) x = target;
    position();
    // 6. Finish: drain, hold briefly, then hand over to the badge.
    const hasText = pending.length > 1 || (pending.length === 1 && !isHighSurrogate(pending.charCodeAt(0)));
    if (ending && !hasText && !appended) {
      finishedAt ??= now;
      if (now - finishedAt >= FINISH_HOLD_MS) finish();
    } else if (!ending && !pending && bandSince === null && x === target) {
      credit = 0;
      stopFrame();
    }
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
      if (!done && size > 0) winAcc += size;
      if (!append) {
        rateEst = 0;
        winAcc = 0;
        winT = 0;
        leadRate = 0;
        finishedAt = null;
        pending = '';
        resetTrack();
        viewport.dataset.mode = 'waiting';
      }
      if (bandSince === null && (append || !done)) {
        if (pending.length + size + Number(spacePending) > MAX_PENDING_UNITS) {
          if (done) {
            finish();
            return;
          }
          enterBand(now, MAX_RENDER_RATE);
        } else {
          const chunk = `${spacePending ? ' ' : ''}${next.slice(start).replace(/\s+/g, ' ')}`;
          spacePending = chunk.endsWith(' ');
          const normalized = chunk.trim();
          if (normalized) {
            const needsSpace = (text.length || pending.length) && chunk.startsWith(' ');
            pending += `${needsSpace ? ' ' : ''}${normalized}`;
          }
        }
      }
    }
    if (done && (doc.hidden || bandSince !== null || !pending)) finish();
    else if (pending || bandSince !== null || ending) schedule();
  }

  return { receive, dispose };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}