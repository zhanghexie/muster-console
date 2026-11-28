import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useDomEvent } from '../hooks/useDomEvent';
import { createContext, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TurnChangeOwner, TurnChanges } from '../../../shared/turnChanges';

type Message = { id: string; role: string; turnChanges?: TurnChanges };
type Selection = { owner: TurnChangeOwner; id: string | null; messageId: string | null; pendingInitial: boolean; refresh: () => void };
export const TurnSnapshotVisibility = createContext<Selection | null>(null);

/** One host check per conversation, shared by all mounted message cards. */
export function TurnSnapshotVisibilityProvider({ owner, messages, active = true, children }: { owner: TurnChangeOwner; messages: readonly Message[]; active?: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const revision = useMemo(() => messages.flatMap(message => message.role === 'assistant' && message.turnChanges?.state === 'ready' && message.turnChanges.files.length
    ? [`${message.id}:${message.turnChanges.id}`] : []).join('|'), [messages]);
  const key = `${owner.kind}:${owner.id}:${revision}`;
  const ownerKey = `${owner.kind}:${owner.id}`;
  const settledOwner = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  const query = useAsyncQuery(active && revision ? [owner.kind, owner.id, revision, attempt, t] : null, async signal => {
    const result = await new Promise<Awaited<ReturnType<typeof window.api.turnChanges.list>>>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error(t('本轮改动快照不可用'))), 5000);
      signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
      void window.api.turnChanges.list(owner).then(value => { window.clearTimeout(timeout); resolve(value); }, error => { window.clearTimeout(timeout); reject(error); });
    });
    if (!result.ok) return { key, id: null, messageId: null, error: result.error === t('本轮改动快照不可用') || result.error === t('会话已关闭') ? '' : result.error ?? t('本轮改动快照不可用') };
    const latest = result.entries.find(entry => entry.summary.state === 'ready' && entry.summary.files.length);
    return { key, id: latest?.summary.id ?? null, messageId: latest?.target.messageId ?? null, error: '' };
  });
  const state = !revision ? { key, id: null, messageId: null, error: '' } : query.data?.key === key ? query.data : { key: query.error ? key : '', id: null, messageId: null, error: query.error ? String(query.error) : '' };
  if ((revision && state.key === key) || (!revision && messages.length > 0) || query.error) settledOwner.current = ownerKey;
  const pendingInitial = Boolean(revision && state.key !== key && settledOwner.current !== ownerKey);

  const onFocus = () => { if (document.visibilityState !== 'hidden') refresh(); };
  useDomEvent(active ? window : null, 'focus', onFocus);
  useDomEvent(active ? document : null, 'visibilitychange', onFocus);

  const value = useMemo<Selection>(() => ({ owner, id: state.key === key ? state.id : null, messageId: state.key === key ? state.messageId : null, pendingInitial, refresh }),
    [owner.kind, owner.id, state.key, state.id, state.messageId, key, pendingInitial, refresh]);
  return <TurnSnapshotVisibility.Provider value={value}>{state.key === key && state.error ? <p className="turn-changes-note" role="alert">{state.error}</p> : null}{children}</TurnSnapshotVisibility.Provider>;
}
