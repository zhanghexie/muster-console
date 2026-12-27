/** Public queue receipts never include task text, attachment references, source folders or authorization data. */
export type DelegateState = 'queued' | 'launching' | 'blocked' | 'handedOff' | 'cancelled' | 'failed';
export type DelegateStep = 'waiting' | 'claimed' | 'creating' | 'registered' | 'gui' | 'pty';
export type DelegateIssue = 'binding_changed' | 'resource_unknown' | 'delivery_unknown' |
  'snapshot_unavailable' | 'launch_failed' | 'workspace_removed';

export interface DelegationReceipt {
  queueId: string;
  queueRevision: number;
  requestId: string;
  previousQueueId?: string;
  replacementRequestId?: string;
  workspaceId: string;
  status: DelegateState;
  step: DelegateStep;
  sessionId?: string;
  queuePosition?: number;
  attempts: number;
  acceptedAt: number;
  updatedAt: number;
  issue?: DelegateIssue;
  allowedQueueAction?: 'cancel' | 'dismiss';
  next?: string;
}

export interface DelegationCancellation extends DelegationReceipt {
  cancelled: boolean;
  dismissed: boolean;
  conflict: boolean;
}
