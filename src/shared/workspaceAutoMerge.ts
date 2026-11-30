export const AUTO_MERGE_POLICY_VERSION = 1;

export interface AutoMergePolicyChange {
  enabled: boolean;
  revision: number;
  changedAt: number;
}

export interface IntegrationReviewVerdict {
  requestId: string;
  verdict: 'allow' | 'concern' | 'unavailable';
  reason: string;
}

export interface AutoMergeAttempt {
  id: string;
  sessionId: string;
  sessionName: string;
  startedAt: number;
  policyVersion: number;
  policyRevision: number;
  status: 'reviewing' | 'manual' | 'merged' | 'manual-merged' | 'failed' | 'partial';
  repositories: Array<{ root: string; commit?: string; target?: string; targetCommit?: string }>;
  review?: IntegrationReviewVerdict;
  reason?: string;
}

export interface WorkspaceAutoMergeSnapshot {
  workspaceId: string;
  policy: Readonly<{ enabled: boolean; revision: number; changedAt?: number }>;
  recent: readonly AutoMergeAttempt[];
}
