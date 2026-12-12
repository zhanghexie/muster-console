import * as React from 'react';
import { normalizeConnectionError } from '../../connection-error.js';
import { useAccountSnapshotFence } from '../../account-snapshot-fence.js';
import { ACTIVE_STATES, useQrLifecycle } from './qr-lifecycle.js';

export function useQrConnection(rpcCall, adapter) {
  const { endpoints, api, credentials, missingRpc } = adapter;
  const { normalizeProvisioning, normalizeSnapshot, presentError, unwrapRpcResult } = api;
  const [operationError, setOperationError] = React.useState(null);
  const [model, setModel] = React.useState({
    phase: 'loading', bots: [], totals: { configured: 0, connected: 0 }, error: null,
  });
  const [provision, setProvision] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [busyByBot, setBusyByBot] = React.useState({});
  const [feedbackByBot, setFeedbackByBot] = React.useState({});
  const [removeTarget, setRemoveTarget] = React.useState(null);
  const [credentialOpen, setCredentialOpen] = React.useState(false);
  const [credentialError, setCredentialError] = React.useState(null);
  const [notice, setNotice] = React.useState('');
  const [now, setNow] = React.useState(Date.now());
  const mounted = React.useRef(true);
  const accountFence = useAccountSnapshotFence();
  const noticeFrameRef = React.useRef(null);

  const announce = React.useCallback((message) => {
    if (!mounted.current) return;
    if (noticeFrameRef.current !== null) {
      window.cancelAnimationFrame(noticeFrameRef.current);
      noticeFrameRef.current = null;
    }
    setNotice('');
    if (message) {
      noticeFrameRef.current = window.requestAnimationFrame(() => {
        noticeFrameRef.current = null;
        if (mounted.current) setNotice(message);
      });
    }
  }, []);

  const invoke = React.useCallback(async (endpoint, payload = {}, signal) => {
    if (typeof rpcCall !== 'function') throw new TypeError(missingRpc);
    const operation = !['connection.status', 'provision.poll', 'provision.begin', 'provision.cancel'].includes(endpoint);
    if (operation && mounted.current) setOperationError(null);
    try {
      const value = unwrapRpcResult(await rpcCall(endpoint, payload, signal));
      if (operation && mounted.current) setOperationError(value?.testMessage?.error ?? value?.warnings?.[0] ?? null);
      return value;
    } catch (error) {
      if (operation && mounted.current && !signal?.aborted && error?.name !== 'AbortError') setOperationError(normalizeConnectionError(error));
      throw error;
    }
  }, [rpcCall, adapter]);

  const loadStatus = React.useCallback(async ({ signal, silent = false, restore = false } = {}) => {
    const workspaceVersion = accountFence.beginStatus();
    if (workspaceVersion === null) return undefined;
    if (!silent && mounted.current) setModel((current) => ({ ...current, phase: 'loading', error: null }));
    try {
      const snapshot = normalizeSnapshot(await invoke(endpoints.status, {}, signal));
      if (!mounted.current || signal?.aborted
        || !accountFence.canCommitStatus(workspaceVersion)) return undefined;
      setModel({
        phase: 'ready', bots: snapshot.bots, totals: snapshot.totals, error: null,
      });
      if (restore && snapshot.provisioning) setProvision({
        ...snapshot.provisioning,
        durationMs: Math.max(1, snapshot.provisioning.expiresAt - Date.now()),
      });
      return snapshot;
    } catch (error) {
      if (error?.name !== 'AbortError' && mounted.current && !signal?.aborted
        && accountFence.canCommitStatus(workspaceVersion)) {
        setModel((current) => ({ ...current, phase: silent ? current.phase : 'error', error: presentError(error) }));
      }
      return undefined;
    }
  }, [invoke, accountFence, adapter]);

  useQrLifecycle({ adapter, mounted, noticeFrameRef, invoke, loadStatus, phase: model.phase, provision, setProvision, setNow });

  const startProvisioning = React.useCallback(async (replace = false) => {
    setCredentialOpen(false);
    setCredentialError(null);
    setBusy(true);
    try {
      if (replace && provision?.attemptId) await invoke(endpoints.cancelProvisioning, { attemptId: provision.attemptId });
      if (!mounted.current) return;
      setProvision({ status: 'starting' });
      const started = normalizeProvisioning(await invoke(endpoints.beginProvisioning, { locale: 'zh-CN' }));
      if (!mounted.current) return;
      setNow(Date.now());
      setProvision({ ...started, durationMs: Math.max(1, started.expiresAt - Date.now()) });
    } catch (error) {
      if (mounted.current) setProvision({ status: 'failed', error: presentError(error) });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [invoke, provision?.attemptId, adapter]);

  const bindCredentials = React.useCallback(async ({ identity, secret }) => {
    const snapshotVersion = accountFence.beginMutation();
    setBusy(true);
    setCredentialError(null);
    try {
      const snapshot = normalizeSnapshot(await invoke(
        endpoints.bindCredentials,
        credentials(identity, secret),
      ));
      if (!mounted.current) return;
      if (accountFence.canCommitMutation(snapshotVersion)) {
        setModel({
          phase: 'ready', bots: snapshot.bots, totals: snapshot.totals, error: null,
        });
      }
      setCredentialOpen(false);
    } catch (error) {
      if (mounted.current) setCredentialError(presentError(error));
    } finally {
      const shouldRefresh = accountFence.endMutation();
      if (shouldRefresh && mounted.current) void loadStatus({ silent: true });
      if (mounted.current) setBusy(false);
    }
  }, [invoke, loadStatus, accountFence, adapter]);

  const closeProvision = React.useCallback(async () => {
    setBusy(true);
    try {
      if (provision?.attemptId && ACTIVE_STATES.has(provision.status)) {
        await invoke(endpoints.cancelProvisioning, { attemptId: provision.attemptId });
      }
      if (mounted.current) setProvision(null);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [invoke, provision?.attemptId, provision?.status, adapter]);

  const botAction = React.useCallback(async (account, operation, endpoint, payload) => {
    const snapshotVersion = accountFence.beginMutation();
    setBusyByBot((current) => ({ ...current, [account.botId]: operation }));
    try {
      const snapshot = normalizeSnapshot(await invoke(endpoint, payload));
      if (mounted.current && accountFence.canCommitMutation(snapshotVersion)) {
        setModel({
          phase: 'ready', bots: snapshot.bots, totals: snapshot.totals, error: null,
        });
      }
      return snapshot;
    } finally {
      const shouldRefresh = accountFence.endMutation();
      if (shouldRefresh && mounted.current) void loadStatus({ silent: true });
      if (mounted.current) setBusyByBot((current) => {
        const next = { ...current }; delete next[account.botId]; return next;
      });
    }
  }, [invoke, loadStatus, accountFence, adapter]);

  const reconnect = React.useCallback(async ({ botId }) => {
    setFeedbackByBot((current) => {
      const next = { ...current };
      delete next[botId];
      return next;
    });
    let feedback;
    try {
      const snapshot = await botAction({ botId }, 'reconnect', endpoints.reconnectBot, { botId, sendTest: true });
      feedback = adapter.reconnectFeedback(snapshot, botId);
    } catch {
      feedback = '连接检查失败，请稍后重试。';
    }
    if (!mounted.current) return;
    setFeedbackByBot((current) => ({ ...current, [botId]: feedback }));
    if (adapter.announceReconnect) announce(feedback);
  }, [adapter, announce, botAction]);

  return {
    operationError, model, provision, busy, busyByBot, feedbackByBot, reconnect,
    removeTarget, setRemoveTarget, credentialOpen, setCredentialOpen, credentialError,
    setCredentialError, notice, now, mounted, loadStatus, startProvisioning,
    closeProvision, bindCredentials, botAction,
  };
}
