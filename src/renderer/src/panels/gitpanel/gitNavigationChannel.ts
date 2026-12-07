/** Rendezvous between a committed Git directory snapshot and its navigation consumer. */
export function createGitNavigationChannel() {
  const listeners = new Set<() => void>();
  let pending = false;
  return {
    publish(): void {
      if (!listeners.size) { pending = true; return; }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (pending) { pending = false; listener(); }
      return () => { listeners.delete(listener); };
    }
  };
}
export type GitNavigationChannel = ReturnType<typeof createGitNavigationChannel>;

export const GIT_WORKTREE_VIEW_EVENT = 'muster:git-worktree-view';
