import { useEffect } from 'react';
import type { RefObject } from 'react';
import type { FreePoint, FreePort } from '../panels/freeViewGeom';
import type { FreeCanvasHandle } from '../panels/freeCanvas/types';

const KEY = 'muster:canvas-queued-handovers-v1';
export type QueuedCanvasHandover = { id: string; from: string; port: FreePort; world: FreePoint; at: number };

/** Own persisted pending handovers and remove only entries successfully handed to the canvas. */
class QueuedCanvasHandovers {
  private read(): QueuedCanvasHandover[] {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter((item): item is QueuedCanvasHandover => !!item && typeof item.id === 'string' && typeof item.from === 'string' &&
        ['n', 'e', 's', 'w'].includes(item.port) && Number.isFinite(item.world?.x) && Number.isFinite(item.world?.y) &&
        Number.isFinite(item.at) && Date.now() - item.at < 30 * 24 * 60 * 60 * 1000).slice(-100);
    } catch { return []; }
  }
  remember(placement: Omit<QueuedCanvasHandover, 'at'>): boolean {
    try {
      localStorage.setItem(KEY, JSON.stringify([...this.read().filter(item => item.id !== placement.id), { ...placement, at: Date.now() }]));
      return true;
    } catch { return false; }
  }
  restore(sessions: readonly { id: string }[], canvas: FreeCanvasHandle | null): void {
    if (!canvas) return;
    const pending = this.read();
    const ids = new Set(sessions.map(session => session.id));
    const ready = pending.filter(item => ids.has(item.id));
    if (!ready.length) return;
    for (const item of ready) canvas.placeSession(item.id, item.world, { id: item.from, port: item.port, kind: 'handover' });
    try { localStorage.setItem(KEY, JSON.stringify(pending.filter(item => !ids.has(item.id)))); }
    catch (error) { console.error('[handover] 无法清理已落位的排队记录', error); }
  }
}
const queuedCanvasHandovers = new QueuedCanvasHandovers();
export function rememberQueuedHandover(placement: Omit<QueuedCanvasHandover, 'at'>): boolean {
  return queuedCanvasHandovers.remember(placement);
}
export function useQueuedHandoverPlacement(sessions: readonly { id: string }[], canvas: RefObject<FreeCanvasHandle>, active = true): void {
  useEffect(() => { queuedCanvasHandovers.restore(sessions, canvas.current); }, [sessions, canvas, active]);
}
