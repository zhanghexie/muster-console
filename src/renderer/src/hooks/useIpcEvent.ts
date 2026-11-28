import { useEffect, useLayoutEffect, useRef } from 'react';
import type { IpcEventChannel, IpcEventMap } from '../../../shared/ipcEvents';

/** Keep the subscription for a channel stable while handling events with committed props. */
export function useIpcEvent<K extends IpcEventChannel>(
  channel: K | null,
  listener: ((payload: IpcEventMap[K]) => void) | null
): void {
  const current = useRef({ channel, listener });
  const enabled = listener !== null;
  useLayoutEffect(() => {
    current.current = { channel, listener };
  }, [channel, listener]);

  useEffect(() => {
    if (channel === null || !enabled) return;
    return window.api.on(channel, payload => {
      if (current.current.channel === channel) current.current.listener?.(payload);
    });
  }, [channel, enabled]);
}
