import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const volatilePins = new Map<string, string>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function parseIds(raw: string) {
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids)) return new Set(ids.filter((id): id is string => typeof id === 'string'));
  } catch { /* Ignore damaged local preferences. */ }
  return new Set<string>();
}

export function usePinnedExperts(workspaceId: string | null) {
  const key = workspaceId ? `muster.pinnedExperts.v1:${workspaceId}` : null;
  function read() {
    if (!key) return '[]';
    try { return volatilePins.get(key) ?? localStorage.getItem(key) ?? '[]'; }
    catch { return '[]'; }
  }
  const raw = useSyncExternalStore(subscribe, read);
  function togglePin(id: string, next?: boolean) {
    if (!key) return;
    const ids = parseIds(read());
    if (next ?? !ids.has(id)) ids.add(id);
    else ids.delete(id);
    const value = JSON.stringify([...ids]);
    try {
      if (ids.size) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      volatilePins.delete(key);
    } catch { volatilePins.set(key, value); }
    listeners.forEach(listener => listener());
  }
  return { pinned: parseIds(raw), togglePin };
}
