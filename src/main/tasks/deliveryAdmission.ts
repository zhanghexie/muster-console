// Operational controls are process-local and only narrow admission. Readers,
// recovery, amendments, cancellation and checks on admitted versions stay live.
export function drainingDelegations(): boolean { return process.env.MUSTER_DELIVERY_DRAIN === '1'; }

export function assertNewDelegation(): void {
  if (drainingDelegations()) throw new Error('delivery_paused: new Worker deliveries and queue entries are paused. Inspect existing requests before retrying.');
}

export function requirementsPaused(): boolean {
  return drainingDelegations() || process.env.MUSTER_DELIVERY_PAUSE_REQUIREMENTS === '1';
}

export function deltaPaused(): boolean {
  return drainingDelegations() || process.env.MUSTER_DELIVERY_PAUSE_DELTA === '1';
}
