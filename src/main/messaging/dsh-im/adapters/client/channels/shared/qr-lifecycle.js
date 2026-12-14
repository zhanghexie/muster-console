import * as React from 'react';
import { installDingtalkStyles } from '../dingtalk/styles.js';

export const ACTIVE_STATES = new Set(['pending', 'refreshing', 'connecting']);

/** Bind the styles, status requests and polling timers to the lifetime of one settings tab. */
export function useQrLifecycle({ adapter, mounted, noticeFrameRef, invoke, loadStatus, phase, provision, setProvision, setNow }) {
  const { install, endpoints, api: { normalizeProvisioning, presentError } } = adapter;
  const { attemptId, status, pollIntervalMs } = provision ?? {};

  React.useEffect(() => {
    const disposeDingtalk = installDingtalkStyles();
    const disposeChannel = install();
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (noticeFrameRef.current !== null) {
        window.cancelAnimationFrame(noticeFrameRef.current);
        noticeFrameRef.current = null;
      }
      disposeChannel();
      disposeDingtalk();
    };
  }, [install, mounted, noticeFrameRef]);

  React.useEffect(() => {
    const controller = new AbortController();
    void loadStatus({ signal: controller.signal, restore: true });
    return () => controller.abort();
  }, [loadStatus]);

  React.useEffect(() => {
    if (phase !== 'ready') return undefined;
    const controller = new AbortController();
    const timer = window.setInterval(() => void loadStatus({ signal: controller.signal, silent: true }), 15_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [loadStatus, phase]);

  React.useEffect(() => {
    if (!ACTIVE_STATES.has(status)) return undefined;
    const timer = window.setInterval(() => mounted.current && setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [attemptId, status, mounted, setNow]);

  React.useEffect(() => {
    if (!attemptId || !ACTIVE_STATES.has(status)) return undefined;
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      try {
        const current = normalizeProvisioning(await invoke(endpoints.pollProvisioning, { attemptId }, controller.signal));
        if (controller.signal.aborted || !mounted.current) return;
        if (current.status === 'connected') {
          setProvision(null);
          await loadStatus({ signal: controller.signal, silent: true });
          return;
        }
        setProvision((previous) => previous?.attemptId === attemptId
          ? { ...previous, ...current, durationMs: current.qrRevision !== previous.qrRevision
              ? Math.max(1, current.expiresAt - Date.now()) : previous.durationMs }
          : previous);
        if (ACTIVE_STATES.has(current.status)) timer = window.setTimeout(poll, current.pollIntervalMs);
      } catch (error) {
        if (!controller.signal.aborted && mounted.current) {
          setProvision((current) => ({ ...current, status: 'failed', error: presentError(error) }));
        }
      }
    };
    timer = window.setTimeout(poll, pollIntervalMs ?? 1_000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [invoke, loadStatus, attemptId, pollIntervalMs, status, endpoints, normalizeProvisioning, presentError, mounted, setProvision]);
}
