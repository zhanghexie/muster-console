import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { parseTosendList, serializeTosendList, type TosendItem } from '../../../shared/composerTools';
import { notifyComposerError } from '../components/agentComposer/composerNotice';
import { useScopedState } from './useScopedState';

/** Keep the manual-send queue scoped to its local-storage key. */
export function useStoredTosend(key: string, enabled: boolean): [TosendItem[], Dispatch<SetStateAction<TosendItem[]>>] {
  const { t } = useTranslation();
  const [items, setItems] = useScopedState<TosendItem[]>([key, enabled], () => {
    if (!enabled) return [];
    try { return parseTosendList(localStorage.getItem(key)); } catch { return []; }
  });
  const current = useRef({ key, enabled, items, t }); current.current = { key, enabled, items, t };
  const warned = useRef(false);
  const set = useCallback<Dispatch<SetStateAction<TosendItem[]>>>(update => {
    const state = current.current;
    if (state.key !== key || state.enabled !== enabled) return;
    const next = typeof update === 'function' ? update(state.items) : update;
    if (Object.is(next, state.items)) return;
    current.current = { ...state, items: next };
    setItems(next);
    if (!state.enabled) return;
    try { localStorage.setItem(state.key, serializeTosendList(next)); warned.current = false; }
    catch {
      if (!warned.current) { warned.current = true; notifyComposerError(state.t('清单未能保存，重启后将丢失（本地存储已满或不可用）')); }
    }
  }, [setItems, key, enabled]);
  return [items, set];
}
