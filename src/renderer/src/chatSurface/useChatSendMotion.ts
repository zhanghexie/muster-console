import { useCallback, useLayoutEffect, useRef } from 'react';
import { MOTION } from '../components/motion';
import { getInteractionPreferences, prefersReducedMotionPreference, subscribeInteractionPreferences } from '../interactionPreferences';
import type { ChatMessage } from '../../../shared/types';
import type { GuiChatMessage } from '../../../shared/guiWorker';

type Outgoing = ChatMessage | GuiChatMessage;
type FlightOrigin = { x: number; y: number };
type SendAttempt = FlightOrigin & { text: string; previousId?: string; expires: number };

function lastOutgoing(messages: readonly unknown[]): Outgoing | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as Outgoing;
    if (message.role === 'user' && !message.host && (!message.source || message.source === 'user') &&
      !('local' in message && message.local) && !('workerTask' in message && message.workerTask)) return message;
  }
  return undefined;
}

function messageText(message: Outgoing): string {
  return ('content' in message ? message.content : message.parts.find(part => part.kind === 'text')?.text ?? '').trim();
}

function layoutBox(root: HTMLElement, target: HTMLElement) {
  const host = root.getBoundingClientRect();
  const bounds = target.getBoundingClientRect();
  const scaleX = host.width > 0 && root.offsetWidth > 0 ? host.width / root.offsetWidth : 1;
  const scaleY = host.height > 0 && root.offsetHeight > 0 ? host.height / root.offsetHeight : 1;
  return { x: (bounds.left - host.left) / scaleX, y: (bounds.top - host.top) / scaleY,
    width: bounds.width / scaleX, height: bounds.height / scaleY };
}

function animateSend(root: HTMLElement, bubble: HTMLElement, origin: FlightOrigin, onFinished: () => void): (() => void) | undefined {
  const list = bubble.closest<HTMLElement>('.chat-list');
  const row = bubble.closest<HTMLElement>('[data-mid]');
  const composer = root.querySelector<HTMLElement>('.agent-chat-composer-wrap');
  if (!list || !row || !composer || prefersReducedMotionPreference()) return;

  // A newly appended row can still be outside the scrollport. Realize its
  // Markdown before reading the intrinsic width, including skipped paragraphs.
  row.dataset.sendFlightTarget = '';
  const target = layoutBox(root, bubble);
  if (target.width <= 0 || target.height <= 0 || target.y + target.height <= 0 || target.y >= root.clientHeight) {
    delete row.dataset.sendFlightTarget;
    return;
  }

  // Keep the measured message in flow. An inert visual copy can cross the
  // composer overlay without lifting or repainting the scrolling transcript.
  const ghost = root.ownerDocument.createElement('div');
  ghost.className = 'chat-send-flight chat-msg user is-right-aligned';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  const copy = bubble.cloneNode(true) as HTMLElement;
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
  ghost.append(copy);
  ghost.style.inlineSize = `${target.width}px`;
  const subtle = getInteractionPreferences().motion === 'subtle';
  if (subtle) ghost.dataset.subtle = '';
  const travel = subtle ? 0.25 : 1;
  const padding = getComputedStyle(bubble);
  copy.style.setProperty('--chat-send-from-x', `${(origin.x - (parseFloat(padding.paddingLeft) || 0) - target.x) * travel}px`);
  copy.style.setProperty('--chat-send-from-y', `${(origin.y - (parseFloat(padding.paddingTop) || 0) - target.y) * travel}px`);
  ghost.style.transform = `translate(${target.x}px, ${target.y}px)`;
  let finished = false;
  const cleanup = (): void => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    observer.disconnect();
    unsubscribe();
    list.removeEventListener('scroll', align);
    list.removeEventListener('wheel', cleanup);
    list.removeEventListener('pointerdown', cleanup);
    ghost.remove();
    delete row.dataset.sendFlightTarget;
    delete bubble.dataset.sendAnimating;
    onFinished();
  };
  const align = (): void => {
    if (!root.contains(bubble)) { cleanup(); return; }
    const box = layoutBox(root, bubble);
    // Keep wrapping fixed in flight. A real resize can hand back to the
    // transcript immediately without squeezing the text during the animation.
    if (box.height <= 0 || Math.abs(box.width - target.width) > 1) { cleanup(); return; }
    const transform = `translate(${box.x}px, ${box.y}px)`;
    if (ghost.style.transform !== transform) ghost.style.transform = transform;
  };
  const observer = new ResizeObserver(align);
  const unsubscribe = subscribeInteractionPreferences(() => { if (prefersReducedMotionPreference()) cleanup(); });
  const timer = window.setTimeout(cleanup, (subtle ? MOTION.menuMs : MOTION.panelMs) + MOTION.staggerMs);
  copy.addEventListener('animationend', (event) => { if (event.target === copy) cleanup(); });
  list.addEventListener('scroll', align, { passive: true });
  list.addEventListener('wheel', cleanup, { passive: true });
  list.addEventListener('pointerdown', cleanup);
  observer.observe(composer);
  observer.observe(bubble);
  bubble.dataset.sendAnimating = '';
  root.append(ghost);
  return cleanup;
}

/** Correlate the first committed outgoing bubble with this view's own draft send. */
export function useChatSendMotion(root: HTMLElement | null, sessionId: string, active: boolean, messages: readonly unknown[]) {
  const pending = useRef<SendAttempt | null>(null);
  const cleanupFlight = useRef<(() => void) | undefined>(undefined);
  const lastMessage = lastOutgoing(messages);
  useLayoutEffect(() => () => {
    pending.current = null;
    cleanupFlight.current?.();
    cleanupFlight.current = undefined;
  }, [active, root, sessionId]);

  useLayoutEffect(() => {
    const request = pending.current;
    if (!request || !active || !root || !lastMessage || lastMessage.id === request.previousId) return;
    if (lastMessage.queued || performance.now() > request.expires || messageText(lastMessage) !== request.text) {
      pending.current = null;
      return;
    }
    const start = (): boolean => {
      if (pending.current !== request) return true;
      const bubble = root.querySelector<HTMLElement>(`[data-mid="${CSS.escape(lastMessage.id)}"] .chat-msg.user .chat-text`);
      if (!bubble) return false;
      pending.current = null;
      cleanupFlight.current = animateSend(root, bubble, request, () => { cleanupFlight.current = undefined; });
      return true;
    };
    if (start()) return;
    // Virtualization can commit its new tail window in a separate pass.
    const frame = requestAnimationFrame(() => { if (!start() && pending.current === request) pending.current = null; });
    return () => cancelAnimationFrame(frame);
  }, [active, root, lastMessage]);

  return useCallback((text: string) => {
    if (!active || !root || !text.trim() || prefersReducedMotionPreference()) return;
    const editor = root.querySelector<HTMLElement>('.composer-editable[data-empty="false"]');
    if (!editor) return;
    cleanupFlight.current?.();
    cleanupFlight.current = undefined;
    const { x, y, width } = layoutBox(root, editor);
    if (width <= 0) return;
    const style = getComputedStyle(editor);
    const request: SendAttempt = { x: x + (parseFloat(style.paddingLeft) || 0),
      y: y + (parseFloat(style.paddingTop) || 0), text: text.trim(), previousId: lastMessage?.id, expires: Infinity };
    pending.current = request;
    return (accepted: boolean): void => {
      if (pending.current !== request) return;
      if (accepted) request.expires = performance.now() + MOTION.moveMs;
      else pending.current = null;
    };
  }, [active, root, lastMessage]);
}
