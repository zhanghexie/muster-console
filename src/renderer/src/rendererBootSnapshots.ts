import { BOOT_REHYDRATE_EVENT } from './bootStatus';

type Api = typeof window.api;
type BootSnapshot =
  | { kind: 'sessions'; value: Awaited<ReturnType<Api['sessions']['list']>> }
  | { kind: 'workspaces'; value: Awaited<ReturnType<Api['workspaces']['list']>> }
  | { kind: 'config'; value: Awaited<ReturnType<Api['config']['get']>> }
  | { kind: 'runtimes'; value: Awaited<ReturnType<Api['runtimes']['list']>> };

/** Pull independent initial snapshots and retry once the IPC boot handshake recovers. */
export function subscribeRendererBootSnapshots(accept: (snapshot: BootSnapshot) => void): () => void {
  let generation = 0;
  const load = (): void => {
    const request = ++generation;
    const publish = (snapshot: BootSnapshot): void => { if (generation === request) accept(snapshot); };
    const report = (error: unknown): void => {
      if (generation === request) console.error('[store] initial data pull failed (will retry once boot ready):', error);
    };
    const api = window.api;
    void api.sessions.list().then(value => publish({ kind: 'sessions', value }), report);
    void api.workspaces.list().then(value => publish({ kind: 'workspaces', value }), report);
    void api.config.get().then(value => publish({ kind: 'config', value }), report);
    void api.runtimes.list().then(value => publish({ kind: 'runtimes', value }), report);
  };
  window.addEventListener(BOOT_REHYDRATE_EVENT, load);
  load();
  return () => {
    ++generation;
    window.removeEventListener(BOOT_REHYDRATE_EVENT, load);
  };
}
