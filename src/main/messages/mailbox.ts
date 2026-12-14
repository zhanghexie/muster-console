import type { AppContext } from '../context';
import { coerceSourceAgentIdentity } from '../../shared/subagentCharacters';

export function mailboxSender(ctx: AppContext, from: string, name?: string) {
  const sender = ctx.sessions.get(from) ?? ctx.sessions.peekEnded?.(from);
  return coerceSourceAgentIdentity({ sessionId: from, name: name || sender?.name || from,
    characterId: sender && 'subagentCharacterId' in sender ? sender.subagentCharacterId : undefined });
}

export interface ReadMailboxArgs {
  box?: 'inbox' | 'sent';
  messageId?: string;
  mailboxWorkspaceId?: string;
  unreadOnly?: boolean;
  since?: number;
  limit?: number;
  offset?: number;
  listOffset?: number;
  bodyOffset?: number;
  length?: number;
  includeBody?: boolean;
  maxChars?: number;
  cursor?: string;
}
