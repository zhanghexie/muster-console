import type { MailBodyRef } from '../../../../shared/mailActivity';
import type { MailDirection } from './mailEnvelopeQueue';

// The transcript and its envelope are mounted in separate trees, sometimes side by side.
type Expansion = { direction: MailDirection; source: MailBodyRef };
type Listener = (event: Expansion) => void;
const listeners = new Set<Listener>();

export function subscribeMailExpansion(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyMailExpansion(event: Expansion) {
  for (const listener of listeners) listener(event);
}
