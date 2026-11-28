import { useEffect, useLayoutEffect, useRef } from 'react';
import type { GitRepoStatus } from '../../../shared/types';
import { remoteSnapshot } from '../panels/gitpanel/gitRemoteState';

/** Own automatic remote checks while the repository is visible and its window focused. */
export function useGitRemotePolling({ key, enabled, status, busy, run, interval }: {
  key: string; enabled: boolean; status: GitRepoStatus | null; busy: boolean;
  run: () => Promise<void>; interval: number;
}): void {
  const current = useRef({ status, busy, run });
  useLayoutEffect(() => { current.current = { status, busy, run }; }, [status, busy, run]);
  const tracking = status?.tracking;
  useEffect(() => {
    if (!enabled) return;
    let focused = document.hasFocus();
    const check = () => {
      const context = current.current;
      const state = remoteSnapshot(key);
      const identity = JSON.stringify([context.status?.branch, context.status?.tracking]);
      const checked = (state.checkIdentity === identity ? state.check?.attemptedAt : undefined) ?? context.status?.remoteCheck?.attemptedAt;
      if (!focused || document.visibilityState === 'hidden' || context.busy || state.running) return;
      if (checked && Date.now() - checked < interval) return;
      void context.run();
    };
    const focus = () => { focused = true; check(); };
    const blur = () => { focused = false; };
    const visible = () => { if (document.visibilityState === 'visible') check(); };
    const start = window.setTimeout(check, 1_000);
    const timer = window.setInterval(check, interval);
    window.addEventListener('focus', focus); window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearTimeout(start); window.clearInterval(timer);
      window.removeEventListener('focus', focus); window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [enabled, key, tracking, interval]);
}
