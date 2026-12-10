import type { MobileMessage } from '@muster/mobile-protocol';

export function conversationTranscript(raw: readonly MobileMessage[]): MobileMessage[] {
  return raw.flatMap(message => {
    let parts = message.parts;
    if (!parts?.length) {
      parts = [];
      if (message.text) parts.push({ kind: 'text', text: message.text });
      if (message.approval) parts.push({ kind: 'approval', approval: message.approval });
      if (message.question) parts.push({ kind: 'question', question: message.question });
    }
    const visible = parts.filter(part => {
      if (part.kind === 'text') return message.role !== 'system' && !!part.text.trim();
      return part.kind === 'approval' || part.kind === 'question' || part.kind === 'notice';
    });
    // A thinking-only turn can carry a host-generated informational notice.
    // Keep failure details and prompts that need action on the phone.
    if (parts.some(part => part.kind === 'thinking') &&
        visible.every(part => part.kind === 'notice' && part.tone === 'info' && !part.outcome)) {
      visible.length = 0;
    }
    const standaloneMedia = message.attachments?.length || message.images?.some(image => !image.source);
    return visible.length || standaloneMedia ? [{ ...message, parts: visible }] : [];
  });
}
