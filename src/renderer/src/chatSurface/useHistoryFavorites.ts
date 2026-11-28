import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { showTip } from '../tips';
import { readFavorites, subscribeFavorites, writeFavorites, type HistoryFavorite } from './historyFavoritesStore';
const EMPTY: HistoryFavorite[] = [];

/** Shares the saved favorites for one transcript between its message and history controls. */
export function useHistoryFavorites(historyId: string) {
  const { t } = useTranslation();
  const key = `muster.chat-history-favorites.v1:${historyId}`;
  const subscribe = useCallback((listener: () => void) => {
    const check = () => { try { readFavorites(key); } catch { showTip(t('无法读取会话历史收藏'), { tone: 'error' }); } listener(); };
    const off = subscribeFavorites(key, check);
    try { readFavorites(key); } catch { showTip(t('无法读取会话历史收藏'), { tone: 'error' }); }
    return off;
  }, [key, t]);
  const snapshot = useCallback(() => {
    try { return readFavorites(key); }
    catch { return EMPTY; }
  }, [key, t]);
  const favorites = useSyncExternalStore(subscribe, snapshot);
  const setFavorite = useCallback((entry: HistoryFavorite, favorite: boolean): boolean => {
    try {
      const next = readFavorites(key).filter(item => item.id !== entry.id);
      if (favorite) { const { id, ts, prompt } = entry; next.push({ id, ts, prompt: prompt.length > 160 ? `${prompt.slice(0, 160)}…` : prompt }); }
      writeFavorites(key, next);
      return true;
    } catch { showTip(t('无法保存会话历史收藏'), { tone: 'error' }); return false; }
  }, [key, t]);
  const favoriteIds = useMemo(() => new Set(favorites.map(entry => entry.id)), [favorites]);
  return { favorites, favoriteIds, setFavorite };
}
