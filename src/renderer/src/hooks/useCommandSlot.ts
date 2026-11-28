import { useCallback, useState } from 'react';

/** Keep one pending UI command until the owning consumer acknowledges it. */
export function useCommandSlot<Command>() {
  const [value, setValue] = useState<Command | null>(null);
  type Pending = { value: Command };
  type Listener = (value: Command) => void;
  const [slot] = useState(() => ({
    pending: null as Pending | null,
    listeners: new Map<Listener, Pending | null>()
  }));
  const deliver = useCallback((listener: Listener, pending: Pending) => {
    if (slot.pending !== pending || !slot.listeners.has(listener) || slot.listeners.get(listener) === pending) return;
    slot.listeners.set(listener, pending);
    listener(pending.value);
  }, [slot]);

  const clear = useCallback(() => {
    slot.pending = null;
    setValue(null);
  }, [slot]);
  const post = useCallback((command: Command) => {
    const pending = { value: command };
    slot.pending = pending;
    setValue(() => command);
    queueMicrotask(() => {
      for (const listener of slot.listeners.keys()) deliver(listener, pending);
    });
  }, [slot, deliver]);
  const subscribe = useCallback((listener: Listener) => {
    slot.listeners.set(listener, null);
    const pending = slot.pending;
    if (pending) queueMicrotask(() => deliver(listener, pending));
    return () => { slot.listeners.delete(listener); };
  }, [slot, deliver]);

  return { value, post, clear, subscribe };
}
