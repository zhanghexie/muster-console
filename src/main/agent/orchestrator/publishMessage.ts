import { SCHEDULER_PUBLIC_MESSAGE_PREFIX } from '../../../shared/schedulerForeground';
import type { ChatMessage } from '../../../shared/types';
import type { OrchestratorHost } from './internal';
import type { WsAgentBucket } from './types';

/** Publish only an explicit tool call, with the same durable event path as a user-facing reply. */
export function publishSchedulerMessage(o: OrchestratorHost, bucket: WsAgentBucket, workspaceId: string,
  ownerId: string, callId: string, text: string): string {
  const owner = bucket.streamingAssistant;
  if (!bucket.busy || owner?.id !== ownerId || !owner.schedulerBackground || owner.aborted) {
    throw new Error('This background turn is no longer active.');
  }
  const id = `${SCHEDULER_PUBLIC_MESSAGE_PREFIX}${ownerId}-${callId}`;
  if (bucket.display.some(message => message.id === id)) return id;
  const now = Date.now();
  const message: ChatMessage = { id, role: 'assistant', content: text, createdAt: now, finishedAt: now };
  bucket.display.push(message);
  try {
    o.emit('agent:message', { ...message, workspaceId });
  } catch (error) {
    bucket.display.splice(bucket.display.indexOf(message), 1);
    throw error;
  }
  return id;
}
