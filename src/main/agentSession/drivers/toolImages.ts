/** Detect actual image blocks before converting tool output to display text.
 * Keep bytes out of the event. ACP wraps blocks in { type: 'content', content }. */
export function hasToolImage(content: unknown): boolean {
  return Array.isArray(content) && content.some(part => {
    const block = part?.type === 'content' ? part.content : part;
    if (block?.type !== 'image') return false;
    const data = block.data ?? block.source?.data;
    return typeof data === 'string' && data.length > 0;
  });
}

const normalized = (name: string) => name.toLowerCase().replace(/[\s_.-]/g, '');

/** A dedicated native image viewer may report completion without echoing pixels. */
export function isImageViewer(name: string): boolean {
  return /^(readimage|viewimage|imageview)$/.test(normalized(name));
}

/** Prefer the protocol's read classification. Only use namespaced tools when
 * their result actually contains an image, never infer one from output text. */
export function imageReadResult(name: string, content: unknown, kind?: string): { readImage?: true } {
  if (!hasToolImage(content)) return {};
  const tool = name.split('__').at(-1) ?? '';
  const read = kind ? kind === 'read' : isImageViewer(tool) || /^(read|readfile|view|viewfile|getfilecontents)$/.test(normalized(tool));
  return read ? { readImage: true } : {};
}
