import { useCallback, useEffect, useRef } from 'react';
import type { ChatSurface } from '../../../shared/chatSurface';
import type { TurnChanges, TurnChangeTarget } from '../../../shared/turnChanges';
import { locateAbortedTurn } from '../../../shared/chatTurnRail';
import { usePendingDecision } from '../hooks/usePendingDecision';

export interface PendingEdit { target: TurnChangeTarget; snapshotId: string }

/** Own the outstanding interrupted-turn decision until it is answered or invalidated. */
export function useInterruptedDecision(surface: ChatSurface, enabled: boolean) {
  const decision = usePendingDecision<PendingEdit, boolean>(surface, false);
  const pending = decision.value;
  const inFlight = useRef<object | null>(null);
  const snap = surface.getSnapshot();
  const messages = snap.messages as readonly { id: string; role: 'user' | 'assistant'; aborted?: boolean; turnChanges?: TurnChanges }[];
  const summary = pending ? messages.find(message => message.id === pending.target.messageId)?.turnChanges : undefined;
  useEffect(() => {
    if (!enabled || snap.busy || (pending && (!summary || summary.id !== pending.snapshotId))) decision.settle(false);
  }, [enabled, snap.busy, pending, summary, decision.settle]);
  const confirm = useCallback((userMessageId?: string): Promise<boolean> => {
    if (!enabled || inFlight.current) return Promise.resolve(false);
    if (surface.caps.surfaceKind !== 'gui-session') return Promise.resolve(true);
    const current = surface.getSnapshot();
    if (current.busy) return Promise.resolve(true);
    const items = current.messages as readonly { id: string; role: 'user' | 'assistant'; aborted?: boolean; turnChanges?: TurnChanges }[];
    const location = locateAbortedTurn(items, userMessageId);
    const change = location ? items[location.assistantIdx]?.turnChanges : undefined;
    if (!location || !change || change.state !== 'ready' || !change.files.some(file => file.revertible && !file.reverted)) return Promise.resolve(true);
    const token = {};
    inFlight.current = token;
    return decision.request({ target: { kind: 'gui', id: surface.sessionId, messageId: location.assistantMessageId }, snapshotId: change.id })
      .finally(() => { if (inFlight.current === token) inFlight.current = null; });
  }, [surface, enabled, decision.request]);
  return { pending, summary, confirm, decide: decision.settle };
}
