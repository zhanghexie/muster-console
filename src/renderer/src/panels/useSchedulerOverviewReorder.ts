import { useCallback, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { prefersReducedMotion } from '../components/motion';
import { useDomEvent } from '../hooks/useDomEvent';
import { useScheduledTimeout } from '../hooks/useScheduledTimeout';
import { WORKSPACE_SORT_HOLD_MS } from '../hooks/useWorkspaceReorder';

const axes = {
  inline: { start: 'left', end: 'right', size: 'width', scroll: 'scrollLeft', coordinate: 'clientX' },
  block: { start: 'top', end: 'bottom', size: 'height', scroll: 'scrollTop', coordinate: 'clientY' }
} as const;

export type SchedulerSlotBounds = { slot: HTMLElement; bounds: DOMRect };
export type SchedulerReorderRelease = {
  workspaceId: string;
  index: number;
  before: SchedulerSlotBounds[];
  handle: HTMLElement;
  cancelled?: boolean;
};

function reorderableSlots(track: HTMLElement): HTMLElement[] {
  return Array.from(track.querySelectorAll<HTMLElement>(':scope > [data-scheduler-workspace]:not([hidden])'))
    .filter(slot => slot.querySelector('[data-scheduler-reorder]'));
}

export function captureSchedulerSlotBounds(slots: HTMLElement[]): SchedulerSlotBounds[] {
  return prefersReducedMotion() ? [] : slots.map(slot => ({ slot, bounds: slot.getBoundingClientRect() }));
}

type Drag = {
  track: HTMLElement;
  scroller: HTMLElement;
  slot: HTMLElement;
  handle: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  pointerX: number;
  pointer: number;
  grid: boolean;
  axis: keyof typeof axes;
  geometry?: {
    items: SchedulerSlotBounds[];
    originalIndex: number;
    index: number;
    direction: number;
    origin: number;
    scrollStart: number;
    trackBounds: DOMRect;
    viewport: DOMRect;
    frame: number;
    frameTime?: number;
  };
};

/** Keep layout slots fixed while the live panel follows one captured pointer. */
export function useSchedulerOverviewReorder({ active, vertical, columns, scope, onRelease }: {
  active: boolean;
  vertical: boolean;
  columns: number;
  scope: string;
  onRelease: (release: SchedulerReorderRelease) => void;
}) {
  const hold = useScheduledTimeout();
  const current = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const clear = useCallback(() => {
    hold.cancel();
    const drag = current.current;
    current.current = null;
    if (!drag) return;
    if (drag.geometry) {
      cancelAnimationFrame(drag.geometry.frame);
      suppressClick.current = true;
    }
    delete drag.handle.dataset.schedulerPressing;
    delete drag.slot.dataset.schedulerDragging;
    delete drag.track.dataset.schedulerReordering;
    delete drag.track.dataset.schedulerReorderTarget;
    drag.slot.style.removeProperty('--scheduler-reorder-offset');
    drag.slot.style.removeProperty('--scheduler-reorder-offset-x');
    drag.track.style.removeProperty('--scheduler-reorder-marker');
    drag.track.style.removeProperty('--scheduler-reorder-marker-x');
    if (drag.track.hasPointerCapture?.(drag.pointerId)) drag.track.releasePointerCapture(drag.pointerId);
  }, [hold]);
  useLayoutEffect(() => clear, [active, clear, columns, scope, vertical]);

  const paint = (drag: Drag, time?: number) => {
    const geometry = drag.geometry!;
    const axis = axes[drag.axis];
    const { viewport, direction, items, originalIndex } = geometry;
    const visiblePointer = Math.max(viewport[axis.start], Math.min(drag.pointer, viewport[axis.end]));
    let scrolling = false;
    if (time !== undefined && viewport[axis.size] > 0) {
      const edge = Math.min(64, viewport[axis.size] / 3);
      const penetration = Math.max(0, viewport[axis.start] + edge - visiblePointer)
        - Math.max(0, visiblePointer - viewport[axis.end] + edge);
      const elapsed = Math.min(32, time - (geometry.frameTime ?? time - 16));
      geometry.frameTime = time;
      const scroll = drag.scroller[axis.scroll];
      if (penetration) drag.scroller[axis.scroll] = scroll - Math.sign(penetration) * Math.max(1, elapsed * Math.abs(penetration) / edge);
      scrolling = scroll !== drag.scroller[axis.scroll];
    }
    const offset = visiblePointer - geometry.origin + drag.scroller[axis.scroll] - geometry.scrollStart;
    const origin = items[originalIndex].bounds;
    const center = origin[axis.start] + origin[axis.size] / 2 + offset;
    drag.slot.style.setProperty('--scheduler-reorder-offset', `${offset}px`);
    if (drag.grid) {
      const offsetX = Math.max(viewport.left, Math.min(drag.pointerX, viewport.right)) - drag.startX;
      const centerX = origin.left + origin.width / 2 + offsetX;
      let distance = Infinity;
      let index = originalIndex;
      items.forEach(({ bounds }, candidate) => {
        const squaredDistance = (bounds.left + bounds.width / 2 - centerX) ** 2 + (bounds.top + bounds.height / 2 - center) ** 2;
        if (squaredDistance >= distance) return;
        distance = squaredDistance;
        index = candidate;
      });
      geometry.index = index;
      drag.slot.style.setProperty('--scheduler-reorder-offset-x', `${offsetX}px`);
      if (index === originalIndex) delete drag.track.dataset.schedulerReorderTarget;
      else {
        const bounds = items[index].bounds;
        const after = (index > originalIndex) === (direction === 1);
        const x = (after ? bounds.right + 4 : bounds.left - 4) - geometry.trackBounds.left;
        drag.track.dataset.schedulerReorderTarget = 'grid';
        drag.track.style.setProperty('--scheduler-reorder-marker-x', `${x}px`);
        drag.track.style.setProperty('--scheduler-reorder-marker', `${bounds.top - geometry.trackBounds.top}px`);
      }
      return scrolling;
    }
    const index = items.reduce((count, { bounds }, i) => count + Number(i !== originalIndex
      && center * direction >= (bounds[axis.start] + bounds[axis.size] / 2) * direction), 0);
    geometry.index = index;
    if (index === originalIndex) {
      delete drag.track.dataset.schedulerReorderTarget;
    } else {
      const towardEnd = (index > originalIndex) === (direction === 1);
      const edge = items[index].bounds[towardEnd ? axis.end : axis.start];
      const marker = `${edge - geometry.trackBounds[axis.start] + (towardEnd ? 3 : -3)}px`;
      drag.track.dataset.schedulerReorderTarget = drag.axis;
      drag.track.style.setProperty('--scheduler-reorder-marker', drag.axis === 'block' && towardEnd
        ? `calc(${marker} + var(--scheduler-stage-label-h))` : marker);
    }
    return scrolling;
  };

  const queuePaint = (drag: Drag) => {
    const geometry = drag.geometry!;
    if (geometry.frame) return;
    geometry.frame = requestAnimationFrame(time => {
      geometry.frame = 0;
      if (current.current === drag && paint(drag, time)) queuePaint(drag);
    });
  };

  const finish = (cancelled: boolean, event?: PointerEvent) => {
    const drag = current.current;
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const geometry = drag.geometry;
    if (geometry && !cancelled && event) {
      drag.pointer = event[axes[drag.axis].coordinate];
      drag.pointerX = event.clientX;
      paint(drag);
    }
    const before = geometry ? captureSchedulerSlotBounds(geometry.items.map(item => item.slot)) : [];
    clear();
    if (cancelled) suppressClick.current = true;
    if (geometry) onRelease({ workspaceId: drag.slot.dataset.schedulerWorkspace!, handle: drag.handle, before,
      index: cancelled ? geometry.originalIndex : geometry.index, cancelled });
  };

  const target = active ? window : null;
  useDomEvent(target, 'pointermove', event => {
    const drag = current.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.geometry) {
      event.preventDefault();
      drag.pointer = event[axes[drag.axis].coordinate];
      drag.pointerX = event.clientX;
      queuePaint(drag);
    } else if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6) {
      clear();
      suppressClick.current = true;
    }
  }, { capture: true, passive: false });
  useDomEvent(target, 'pointerup', event => finish(false, event), true);
  useDomEvent(target, 'pointercancel', event => finish(true, event), true);
  useDomEvent(target, 'blur', () => finish(true));
  useDomEvent(target, 'resize', clear);
  useDomEvent(target, 'keydown', event => {
    if (event.key !== 'Escape' || !current.current) return;
    event.preventDefault();
    event.stopPropagation();
    finish(true);
  }, true);

  const onPointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!active || event.button !== 0 || event.isPrimary === false || current.current) return;
    suppressClick.current = false;
    if (!(event.target instanceof Element)) return;
    const handle = event.target.closest<HTMLElement>('[data-scheduler-reorder]');
    const slot = handle?.closest<HTMLElement>('[data-scheduler-workspace]');
    const track = event.currentTarget;
    const scroller = track.parentElement;
    if (!handle || !slot || !scroller || slot.parentElement !== track) return;
    if (vertical && event.pointerType === 'touch' && !event.target.closest('.scheduler-stage-thumbnail-label')) return;
    const axis = vertical ? 'block' : 'inline';
    const grid = vertical && columns > 1;
    const { clientX, clientY, pointerId } = event;
    const drag: Drag = { track, scroller, slot, handle, pointerId, startX: clientX, startY: clientY,
      pointerX: clientX, pointer: event[axes[axis].coordinate], grid, axis };
    current.current = drag;
    handle.dataset.schedulerPressing = '';
    hold.schedule(() => {
      const items = reorderableSlots(track).map(item => ({ slot: item, bounds: item.getBoundingClientRect() }));
      const originalIndex = items.findIndex(item => item.slot === slot);
      if (items.length < 2 || originalIndex < 0) { clear(); return; }
      const { scroll } = axes[axis];
      const direction = (!vertical || grid) && getComputedStyle(track).direction === 'rtl' ? -1 : 1;
      drag.geometry = { items, originalIndex, index: originalIndex, direction, origin: drag.pointer,
        viewport: scroller.getBoundingClientRect(), scrollStart: scroller[scroll], trackBounds: track.getBoundingClientRect(), frame: 0 };
      delete handle.dataset.schedulerPressing;
      track.dataset.schedulerReordering = '';
      slot.dataset.schedulerDragging = grid ? 'grid' : axis;
      try { track.setPointerCapture?.(pointerId); }
      catch { clear(); }
    }, WORKSPACE_SORT_HOLD_MS);
  };

  return {
    onPointerDownCapture,
    onLostPointerCapture: (event: ReactPointerEvent) => {
      if (event.target === event.currentTarget) finish(true, event.nativeEvent);
    },
    onClickCapture: (event: ReactMouseEvent) => {
      if (event.detail && (suppressClick.current || current.current?.geometry)) { event.preventDefault(); event.stopPropagation(); }
    },
    onContextMenuCapture: (event: ReactMouseEvent) => {
      if (current.current?.geometry) { event.preventDefault(); event.stopPropagation(); }
      else clear();
    },
    onKeyDownCapture: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!active || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return;
      const handle = event.target;
      if (!handle.hasAttribute('data-scheduler-reorder')) return;
      const direction = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
      let step = 0;
      if (vertical && event.key === 'ArrowUp') step = -columns;
      if (vertical && event.key === 'ArrowDown') step = columns;
      if ((!vertical || columns > 1) && event.key === 'ArrowLeft') step = -direction;
      if ((!vertical || columns > 1) && event.key === 'ArrowRight') step = direction;
      if (!step || current.current) return;
      const slots = reorderableSlots(event.currentTarget);
      const from = slots.findIndex(slot => slot.contains(handle));
      const to = from + step;
      if (from < 0 || to < 0 || to >= slots.length) return;
      event.preventDefault();
      event.stopPropagation();
      onRelease({ workspaceId: slots[from].dataset.schedulerWorkspace!, index: to,
        before: captureSchedulerSlotBounds(slots), handle });
    }
  };
}
