import type { TurnRailStop } from '../../../shared/chatTurnRail';
export type HistoryFavorite = Pick<TurnRailStop, 'id' | 'ts' | 'prompt'>;
const entries = new Map<string, { raw: string | null; value: HistoryFavorite[]; listeners: Set<() => void> }>();
function entry(key: string) {
  let value = entries.get(key);
  if (!value) { value = { raw: null, value: [], listeners: new Set() }; entries.set(key, value); }
  return value;
}
export function readFavorites(key: string): HistoryFavorite[] {
  const store = entry(key), raw = localStorage.getItem(key);
  if (raw === store.raw) return store.value;
  const parsed: unknown = JSON.parse(raw ?? '[]');
  store.raw = raw;
  store.value = Array.isArray(parsed) ? parsed.filter((item): item is HistoryFavorite => typeof item?.id === 'string' && Number.isFinite(item.ts) && typeof item.prompt === 'string') : [];
  return store.value;
}
export function subscribeFavorites(key: string, listener: () => void): () => void {
  const store = entry(key);
  store.listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) listener(); };
  window.addEventListener('storage', onStorage);
  return () => { store.listeners.delete(listener); window.removeEventListener('storage', onStorage); };
}
export function writeFavorites(key: string, next: HistoryFavorite[]): void {
  if (next.length) localStorage.setItem(key, JSON.stringify(next)); else localStorage.removeItem(key);
  readFavorites(key);
  entry(key).listeners.forEach(listener => listener());
}
