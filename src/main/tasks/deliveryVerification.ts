import type { WorkerDeliveryState } from '../../shared/workerDelivery';

type Verification = NonNullable<WorkerDeliveryState['verification']>;
const active = new WeakSet<Verification>();

/** Retain the start as evidence, but show it as live only for the originating turn.
 * An old serialized record, replaced evidence or a revoked grant cannot stay active. */
export function trackVerification(record: Verification,
  turn: { lifetime: AbortController; remoteSignal?: AbortSignal }, changed: () => void): () => void {
  const lifetime = turn.lifetime.signal;
  const release = () => {
    lifetime.removeEventListener('abort', release);
    turn.remoteSignal?.removeEventListener('abort', release);
    if (active.delete(record)) changed();
  };
  active.add(record);
  lifetime.addEventListener('abort', release, { once: true });
  turn.remoteSignal?.addEventListener('abort', release, { once: true });
  return release;
}

export function liveVerificationSince(d?: WorkerDeliveryState): number | undefined {
  const record = d?.verification;
  if (d?.review === 'pending' && !d.operation && record && record.deliveryRef === d.deliveryRef && active.has(record))
    return record.startedAt;
}
