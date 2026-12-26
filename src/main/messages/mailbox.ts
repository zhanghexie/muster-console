import type { AppContext } from '../context';
import type { AgentMessageLedgerEntry } from '../../shared/agentMessage';
import { coerceSourceAgentIdentity } from '../../shared/subagentCharacters';
import { versionedDelivery } from '../../shared/workerDelivery';
import { ownsDelivery } from '../tasks/deliveryPolicy';
import { isBoundDeliveryReader } from '../tasks/deliveryRequirements';

export function mailboxSender(ctx: AppContext, from: string, name?: string) {
  const sender = ctx.sessions.get(from) ?? ctx.sessions.peekEnded?.(from);
  return coerceSourceAgentIdentity({ sessionId: from, name: name || sender?.name || from,
    characterId: sender && 'subagentCharacterId' in sender ? sender.subagentCharacterId : undefined });
}

/** Read-time projection only. An immutable letter cannot keep a permanent "current" flag. */
export function mailDeliveryBinding(ctx: AppContext, workspaceId: string, letter: AgentMessageLedgerEntry) {
  const meta = letter.meta;
  const report = letter.to === `orchestrator:${workspaceId}` &&
    (letter.kind === 'handoff' || letter.kind === 'ask' && meta?.intent === 'integrate');
  if (!report && !meta?.deliveryRound) return {};
  const worker = ctx.sessions.peek?.(report ? letter.from : letter.to);
  const d = versionedDelivery(worker);
  if (!worker || worker.workspaceId !== workspaceId || !d || meta?.deliveryScope !== (d.origin.remoteScope ?? 'local') ||
      !isBoundDeliveryReader(ctx, worker) && !ownsDelivery(worker, ctx)) return {};
  const active = report ? d.mail?.messageId === letter.id || d.request?.messageId === letter.id : d.origin.inputId === letter.id;
  const status = worker.archived || d.review === 'stopped' || d.review === 'passed' ? 'closed'
    : active ? 'current' : meta.deliveryRound ? 'superseded' : 'unbound';
  return { deliveryBinding: { status, round: meta.deliveryRound ?? (active ? d.round : undefined),
    requirementsRef: meta.deliveryRequirementsRef ?? (active ? d.requirementsRef : undefined) } };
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
