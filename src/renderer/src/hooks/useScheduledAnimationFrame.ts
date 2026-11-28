import { useEffect, useRef, useState } from 'react';

type ScheduledFrame = ((callback: FrameRequestCallback) => void) & {
  cancel(): void;
  isScheduled(): boolean;
};

/** Own one replaceable animation frame requested by an event. */
export function useScheduledAnimationFrame(): ScheduledFrame {
  const frame = useRef<number | null>(null);
  const [schedule] = useState<ScheduledFrame>(() => {
    const cancel = (): void => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
    return Object.assign((callback: FrameRequestCallback) => {
      cancel();
      frame.current = requestAnimationFrame(time => { frame.current = null; callback(time); });
    }, { cancel, isScheduled: () => frame.current !== null });
  });
  useEffect(() => schedule.cancel, [schedule]);
  return schedule;
}
