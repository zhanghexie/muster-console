import { useSyncExternalStore } from 'react';
import { useNextAnimationFrame } from '../hooks/useNextAnimationFrame';

type Jump = { sessionId: string; messageId: string };
let pending: Jump | null = null;
const listeners = new Set<() => void>();

export function setSessionMessageJump(jump: Jump | null): void {
  if (pending === jump) return;
  pending = jump;
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

/** select 的回执和聊天区挂载没有固定先后。只有可见的原会话能接走这一次定位。 */
export function useSessionMessageJump(sessionId: string | null, root: HTMLElement | null): void {
  const jump = useSyncExternalStore(subscribe, () => pending?.sessionId === sessionId ? pending : null);
  useNextAnimationFrame(jump && root ? [jump, root] : null, () => {
    const list = root?.querySelector<HTMLElement>('.chat-list');
    if (!list || !jump || pending !== jump) return;
    setSessionMessageJump(null);
    list.dispatchEvent(new CustomEvent('chat-clip:reveal', {
      detail: { historyMessageId: jump.messageId, focus: true }
    }));
  });
}
