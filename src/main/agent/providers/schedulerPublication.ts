import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const SCHEDULER_PUBLISH_TOOL = 'scheduler_publish';
export const SCHEDULER_TURN_SOURCE = 'muster.scheduler.turn-source.v1';
export type PublishSchedulerText = (callId: string, text: string) => string;
const publication = new AsyncLocalStorage<PublishSchedulerText | undefined>();

export function isSchedulerBackgroundTurn(): boolean {
  return !!publication.getStore();
}

export function withSchedulerPublication<T>(publish: PublishSchedulerText | undefined, run: () => T): T {
  return publication.run(publish, run);
}

export function schedulerPublicationExtension(api: ExtensionAPI): void {
  api.on('before_agent_start', event => {
    const background = isSchedulerBackgroundTurn();
    if (event.messageType === 'user' || background) {
      api.appendEntry(SCHEDULER_TURN_SOURCE, { background });
    }
    // 后台可见性说明**不在这里**改 system prompt：每回合改 system 字节会作废
    // provider 前缀缓存。说明由宿主在 turn-prefix 组装时拼进本回合引擎文本
    // （shared/schedulerBackgroundTurn.ts + orchestrator/memoryInjection.ts）。
  });
  api.registerTool({
    name: SCHEDULER_PUBLISH_TOOL, label: 'Publish to scheduler chat',
    description: 'On a host-initiated turn, show this text as a standalone message in the current user chat. For an ordinary user turn, reply directly.',
    parameters: { type: 'object', additionalProperties: false, required: ['text'],
      properties: { text: { type: 'string', minLength: 1 } } } as const,
    executionMode: 'sequential',
    async execute(callId, args, signal) {
      signal?.throwIfAborted();
      const publish = publication.getStore();
      if (!publish) throw new Error('Publication requires an active host-initiated scheduler turn.');
      const text = args.text.trim();
      if (!text) throw new Error('Supply the text the user should see.');
      const messageId = publish(callId, text);
      return { content: [{ type: 'text', text: JSON.stringify({ messageId }) }], details: {} };
    }
  });
}
