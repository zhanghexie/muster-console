import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionReminderSnapshot, SessionReminderTarget } from '../../../shared/sessionReminders';
import { useIpcEvent } from './useIpcEvent';
import { useScopedState } from './useScopedState';

/** Own reminder snapshots and change subscriptions for the visible session target. */
export function useSessionReminderList(target: SessionReminderTarget, targetKey: string, id: string,
  kind: SessionReminderTarget['kind'], visible: boolean) {
  const { t } = useTranslation();
  const [state, setState] = useState<{ key: string; snapshot: SessionReminderSnapshot } | null>(null);
  const [error, setError] = useScopedState([targetKey, visible], '');
  const sequence = useRef(0);
  const current = useRef({ key: targetKey, visible });
  current.current = { key: targetKey, visible };

  const refresh = useCallback(async (): Promise<void> => {
    if (current.current.key !== targetKey || !current.current.visible) return;
    const request = ++sequence.current;
    try {
      const snapshot = await window.api.sessionReminders.list(target);
      if (request !== sequence.current || current.current.key !== targetKey || !current.current.visible) return;
      if (!snapshot || !Array.isArray(snapshot.items)) throw new Error('Invalid reminder response.');
      setState({ key: targetKey, snapshot });
      setError('');
    } catch (reason) {
      if (request === sequence.current && current.current.key === targetKey && current.current.visible) setError(t('待办提醒读取失败：{{error}}', { error: String(reason) }));
    }
  }, [target, targetKey, t]);


  useEffect(() => {
    if (!visible || !id) return;
    void refresh();
    return () => { sequence.current++; };
  }, [id, kind, refresh, target, visible]);
  useIpcEvent(visible ? 'sessionReminders:changed' : null, changed => {
    const matches = changed.kind === target.kind && (changed.kind === 'session'
      ? target.kind === 'session' && changed.sessionId === target.sessionId
      : target.kind === 'scheduler' && changed.workspaceId === target.workspaceId);
    if (matches) void refresh();
  });
  useIpcEvent(visible && kind === 'scheduler' ? 'agent:history' : null, event => {
    if (Array.isArray(event) || !event.workspaceId || event.workspaceId === id) void refresh();
  });


  return { snapshot: state?.key === targetKey ? state.snapshot : null, error, setError, refresh };
}
