export const AUTO_MERGE_POLICY_VERSION = 1;

export interface AutoMergePolicyChange {
  enabled: boolean;
  revision: number;
  changedAt: number;
}

export interface AutoMergeAttempt {
  id: string;
  sessionId: string;
  sessionName: string;
  startedAt: number;
  policyVersion: number;
  policyRevision: number;
  status: 'pending' | 'manual' | 'merged' | 'manual-merged' | 'failed' | 'partial';
  repositories: Array<{ root: string; commit?: string; target?: string; targetCommit?: string }>;
  reason?: string;
}

export interface WorkspaceAutoMergeSnapshot {
  workspaceId: string;
  policy: Readonly<{ enabled: boolean; revision: number; changedAt?: number }>;
  recent: readonly AutoMergeAttempt[];
}
