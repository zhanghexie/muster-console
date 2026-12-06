import type { SubagentCharacterId } from './subagentCharacters';

export const MAX_EXPERT_FRIENDS = 7;

export type ExpertFriendState = 'active' | 'paused' | 'archived';
export type ExpertAssignmentPhase = 'working' | 'waiting' | 'blocked' | 'completed';

export interface ExpertAssignment {
  id: string;
  goal: string;
  acceptance: string;
  instructions: string;
  createdAt: number;
  messageId?: string;
  phase: ExpertAssignmentPhase;
  report?: { text: string; at: number };
}

/** Persistent profile on a host-created GUI session. */
export interface ExpertFriendProfile {
  specialty: string;
  functions: string[];
  references: string[];
  avatarId: SubagentCharacterId;
  state: ExpertFriendState;
  pausedAt?: number;
  assignment?: ExpertAssignment;
}

export interface ExpertFriendSummary extends ExpertFriendProfile {
  id: string;
  workspaceId: string;
  name: string;
  createdAt: number;
  runtimeId?: string;
  cwd?: string;
}

export interface ExpertFriendDetails {
  expert: ExpertFriendSummary;
  workers: { id: string; name: string; status?: string; archived?: boolean }[];
  automations: { id: string; name: string; enabled: boolean; nextRunAt?: number; lastResult?: string;
    runs: { id: string; startedAt: number; status: string; sessionId?: string }[] }[];
}
