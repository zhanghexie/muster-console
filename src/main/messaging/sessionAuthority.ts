import { createHash } from 'node:crypto';
import type { SessionMeta } from '../../shared/types';
import { conversationKey, type ConversationAddress, type MessagingAccountRef } from './contracts';

export const MESSAGING_SESSION_OWNER = 'musterMessagingOwner';

/** Stable only during a single verified pairing. Never pass account or sender IDs to a tool. */
export function messagingDeliveryScope(source: ConversationAddress & {
  senderId: string; conversationType: 'group' | 'direct';
}, authorizationId: string): string {
  return createHash('sha256').update(JSON.stringify([
    'workbench-delivery-v1', conversationKey(source), source.conversationType, source.senderId, authorizationId
  ])).digest('hex');
}

export function messagingSessionOwner(account: MessagingAccountRef): string {
  return createHash('sha256').update(JSON.stringify([account.channelKey, account.botId])).digest('hex');
}

export function ownsMessagingSession(session: SessionMeta | undefined, owner: string): session is SessionMeta {
  return !!session && session.runtime === 'pi' && session.configurePermissions === true &&
    session.meta?.[MESSAGING_SESSION_OWNER] === owner;
}

export function messagingTurnIdentity(requestId: string, origin: 'channel' | 'desktop' = 'channel'): { userMessageId: string; assistantMessageId: string } {
  const digest = createHash('sha256').update(requestId).digest('hex');
  const prefix = origin === 'desktop' ? 'im-local' : 'im';
  return { userMessageId: `${prefix}-user-${digest}`, assistantMessageId: `${prefix}-assistant-${digest}` };
}

export function isMessagingUserMessageId(id: string | undefined): boolean {
  return !!id && /^im(?:-local)?-user-[a-f0-9]{64}$/.test(id);
}

export function messagingAssistantIdForUserMessage(id: string): string | undefined {
  return isMessagingUserMessageId(id) ? id.replace('-user-', '-assistant-') : undefined;
}

export function isMessagingAssistantMessageId(id: string | undefined): boolean {
  return !!id && /^im(?:-local)?-assistant-[a-f0-9]{64}$/.test(id);
}
