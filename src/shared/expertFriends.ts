import type { SubagentCharacterId } from './subagentCharacters';

export const MAX_EXPERT_FRIENDS = 7;
export const EXPERT_NAME_LIMIT = 80;

export interface ExpertFriendProfileInput {
  name: string;
  avatarId?: SubagentCharacterId;
  instructions?: string;
}

export type ExpertFriendState = 'active' | 'paused' | 'archived';

/** Persistent profile on a host-created GUI session. */
export interface ExpertFriendProfile {
  avatarId: SubagentCharacterId;
  state: ExpertFriendState;
  instructions?: string;
}

export function expertFriendInstructions(profile: ExpertFriendProfile): string | undefined {
  // Preserve the text from profiles saved before the setting was renamed.
  const stored = profile.instructions ?? ('specialty' in profile ? profile.specialty : undefined);
  return typeof stored === 'string' ? stored.trim() || undefined : undefined;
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
