import { useLayoutEffect, useRef, useState } from 'react';
import { usePresence } from '../components/motion';

/** Keep the workbench blurred until the last foreground element has faded out. */
export function useSchedulerOverviewPresence<T>(value: T | null) {
  const open = value !== null;
  const backdropRef = useRef<HTMLDivElement>(null);
  const lastValue = useRef(value);
  const [backdropReady, setBackdropReady] = useState(false);
  const panels = usePresence(open && backdropReady);
  const backdrop = usePresence(open || panels.mounted);
  if (value !== null || !backdrop.mounted) lastValue.current = value;

  useLayoutEffect(() => {
    if (backdrop.stage !== 'in') {
      setBackdropReady(false);
      return;
    }
    if (!open || backdropReady) return;
    const transitions = backdropRef.current?.getAnimations?.() ?? [];
    if (!transitions.length) {
      setBackdropReady(true);
      return;
    }
    // The browser reports the actual transition, including shortened reversals.
    let current = true;
    void Promise.allSettled(transitions.map(transition => transition.finished)).then(() => {
      if (current) setBackdropReady(true);
    });
    return () => { current = false; };
  }, [open, backdrop.stage, backdropReady]);

  return { backdrop, panels, backdropRef, value: value ?? lastValue.current };
}
