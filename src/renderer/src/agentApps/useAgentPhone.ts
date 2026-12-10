import { useTimeoutAfter } from '../hooks/useTimeoutAfter';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { MOTION } from '../components/motion';
import { AppPresentationController } from './presentation';

export const PHONE_AUTO_KEY = 'muster.agentPhone.auto';
const autoListeners = new Set<() => void>();
const getAuto = () => localStorage.getItem(PHONE_AUTO_KEY) !== 'false';
const subscribeAuto = (listener: () => void) => {
  autoListeners.add(listener);
  return () => { autoListeners.delete(listener); };
};
const setAuto = (auto: boolean) => {
  localStorage.setItem(PHONE_AUTO_KEY, String(auto));
  autoListeners.forEach(listener => listener());
};

export function useAgentPhone(workspaceId: string, { automaticOpen = true, listenWhileClosed = true } = {}) {
  const controllers = useRef(new Map<string, AppPresentationController>());
  const auto = useSyncExternalStore(subscribeAuto, getAuto);
  const controller = useMemo(() => {
    let value = controllers.current.get(workspaceId);
    if (!value) { value = new AppPresentationController(workspaceId, getAuto()); controllers.current.set(workspaceId, value); }
    if (controllers.current.size > 30) controllers.current.delete(controllers.current.keys().next().value!);
    return value;
  }, [workspaceId]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useLayoutEffect(() => {
    controllers.current.forEach(instance => {
      if (instance.getSnapshot().auto !== auto) instance.setAuto(auto);
    });
  }, [auto]);
  useIpcEvent(listenWhileClosed || state.open ? 'agentApps:operation' : null, event => {
    // Keep completion bookkeeping for visited workspaces without opening them off-screen.
    controllers.current.forEach(instance => instance.accept(event,
      (automaticOpen || state.open) && instance === controller && document.visibilityState !== 'hidden'));
  });
  const hasPending = state.pending > 0;
  const pumpKey = useMemo(() => ({}), [controller, hasPending, state.following, state.auto, state.open, state.operation]);
  useTimeoutAfter(hasPending && state.following && state.auto ? (state.open ? MOTION.moveMs + MOTION.menuMs : MOTION.microMs) : null, () => controller.advance(), pumpKey);
  const closeKey = useMemo(() => ({}), [controller, state.open, state.openedBy, state.following, hasPending, state.active, state.operation]);
  useTimeoutAfter(state.open && state.openedBy === 'agent' && state.following && !hasPending && !state.active ? 1500 : null, () => controller.closeIfIdle(), closeKey);
  return { controller, state, setAuto };
}
