import { channel } from 'node:diagnostics_channel';
import type { SessionMeta } from '../../shared/types';
import { versionedDelivery } from '../../shared/workerDelivery';
import type { DelegateRecord } from './delegateStore';

type Diagnostic =
  | { kind: 'commit'; remote: boolean; ms: number; pending: boolean; unknown: boolean }
  | { kind: 'blocked'; reason: 'stale_delivery' | 'delivery_ref_required' | 'evidence_missing' | 'outcome_unknown' }
  | { kind: 'evidence'; remote: boolean; handoff: boolean; binding: 'current' | 'unbound' | 'superseded'; folded: boolean }
  | { kind: 'recovery'; stage: 'mail' | 'evidence' | 'all'; ms: number; failures: number; inspected: number }
  | { kind: 'backlog'; remote: boolean; pending: number; deferred: number; unknown: number; oldestMs?: number }
  | { kind: 'queue'; owner: DelegateRecord['owner']; outcome: 'queued' | 'blocked' | 'failed' | 'cancelled' | 'handedOff' | 'error';
      reason?: DelegateRecord['issue'] }
  | { kind: 'alerts'; count: number; oldestMs: number; sealed: boolean }
  | { kind: 'delta'; remote: boolean; shown: number; omitted: number; chars: number; confirmed: number; continuous: boolean };

// Local opt-in measurements only. Never pass a row, identifier, free text, or exception into this channel.
const diagnostics = channel('muster:scheduler-delivery');
export function measuringDelivery(): boolean { return diagnostics.hasSubscribers; }
export function measureDelivery(sample: Diagnostic): void {
  if (diagnostics.hasSubscribers) diagnostics.publish(sample);
}

export function measureBlocked(error: unknown): void {
  if (!diagnostics.hasSubscribers || !(error instanceof Error)) return;
  const reason = error.message.split(':', 1)[0];
  if (reason === 'stale_delivery' || reason === 'delivery_ref_required' || reason === 'evidence_missing' || reason === 'outcome_unknown')
    measureDelivery({ kind: 'blocked', reason });
}

export function measureQueue(row: DelegateRecord, failed = false): void {
  if (!diagnostics.hasSubscribers) return;
  // Treat persisted values as untrusted even though the normal writer uses enums.
  const { owner, state, issue } = row;
  const reason = issue === 'delivery_unknown' || issue === 'resource_unknown' || issue === 'binding_changed' ||
    issue === 'snapshot_unavailable' || issue === 'launch_failed' || issue === 'workspace_removed' ? issue : undefined;
  const outcome = !failed && (state === 'queued' || state === 'blocked' || state === 'failed' || state === 'cancelled' ||
    state === 'handedOff') ? state : 'error';
  measureDelivery({ kind: 'queue', owner: owner === 'scheduler' || owner === 'worker' || owner === 'desktop' ? owner : 'host',
    outcome, reason });
}

export function measureBacklog(rows: readonly SessionMeta[]): void {
  if (!diagnostics.hasSubscribers) return;
  const now = Date.now();
  for (const remote of [false, true]) {
    let pending = 0, deferred = 0, unknown = 0, oldestMs: number | undefined;
    for (const row of rows) {
      const d = versionedDelivery(row);
      if (!d || row.archived || row.hidden || !!d.origin.remote !== remote) continue;
      if (d.operation?.stage === 'unknown') unknown++;
      if (d.review === 'deferred') deferred++;
      if (d.review !== 'pending') continue;
      pending++;
      if (typeof d.pendingSince === 'number' && Number.isFinite(d.pendingSince)) oldestMs = Math.max(oldestMs ?? 0, now - d.pendingSince);
    }
    measureDelivery({ kind: 'backlog', remote, pending, deferred, unknown, oldestMs });
  }
}
