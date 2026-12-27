import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { DeliveryDeltaTurn } from '../orchestrator/deliveryDelta';
import { withoutDesktopDelta } from '../orchestrator/deliveryDigest';

const active = new AsyncLocalStorage<DeliveryDeltaTurn>();

export function withRemoteDeliveryDelta<T>(turn: DeliveryDeltaTurn | undefined, run: () => T): T {
  return turn?.remoteTurn ? active.run(turn, run) : active.exit(run);
}

/** Only the model's transient user-message projection changes. SessionManager
 * keeps the original IM text and a later pairing cannot replay the prefix. */
export function remoteDeliveryDeltaExtension(api: ExtensionAPI): void {
  api.on('context', event => {
    const turn = active.getStore();
    if (!turn) return;
    const messages = [...event.messages];
    let latest = true;
    for (let index = messages.length - 1; index >= 0; --index) {
      const message = messages[index]!;
      if (message.role !== 'user') continue;
      const render = latest ? (text: string) => turn.remotePiText(text) : withoutDesktopDelta;
      latest = false;
      if (typeof message.content === 'string') {
        const text = render(message.content);
        if (text !== message.content) messages[index] = { ...message, content: text };
      } else {
        const part = message.content.findIndex(item => item.type === 'text');
        const original = message.content[part];
        if (original?.type !== 'text') continue;
        const text = render(original.text);
        if (text !== original.text) {
          const content = [...message.content];
          content[part] = { ...original, text };
          messages[index] = { ...message, content };
        }
      }
    }
    return { messages };
  });
}
