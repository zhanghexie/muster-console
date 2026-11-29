const HOST_CONTEXT_TAG = 'muster_host_context';
const HOST_CONTEXT_OPEN = `<${HOST_CONTEXT_TAG} source="automatic">`;
const HOST_CONTEXT_CLOSE = `</${HOST_CONTEXT_TAG}>`;
const CONTEXT_SEPARATOR = '\n\n';
const HOST_CONTEXT_TOKENS = new RegExp(`<${HOST_CONTEXT_TAG}(?:[ \t][^<>\r\n]*)?>|${HOST_CONTEXT_CLOSE}`, 'g');

function escapeTag(tag: string): string {
  return `&lt;${tag.slice(1, -1)}&gt;`;
}

/** Delimit host-supplied text before joining it with the user's input. */
export function formatGuiHostContext(...sections: Array<string | null | undefined>): string {
  const body = sections.filter(section => section?.trim()).join(CONTEXT_SEPARATOR);
  if (!body) return '';
  const escaped = body.replaceAll(HOST_CONTEXT_OPEN, escapeTag(HOST_CONTEXT_OPEN))
    .replaceAll(HOST_CONTEXT_CLOSE, escapeTag(HOST_CONTEXT_CLOSE));
  return `${HOST_CONTEXT_OPEN}\n${escaped}\n${HOST_CONTEXT_CLOSE}`;
}

function* automaticBlocks(text: string): Generator<{ start: number; end: number }> {
  let start = -1;
  for (const match of text.matchAll(HOST_CONTEXT_TOKENS)) {
    const tag = match[0];
    if (tag === HOST_CONTEXT_CLOSE && start >= 0) {
      yield { start, end: match.index + tag.length };
    }
    // A new opening tag ends any incomplete block before it.
    start = tag === HOST_CONTEXT_OPEN ? match.index : -1;
  }
}

export function leadingGuiHostContext(text: string): string {
  if (!text.startsWith(HOST_CONTEXT_OPEN)) return '';
  const block = automaticBlocks(text).next().value;
  if (!block || block.start !== 0) return '';
  if (block.end !== text.length && !text.startsWith(CONTEXT_SEPARATOR, block.end)) return '';
  return text.slice(0, block.end);
}

/** The host marks task messages that contain an automatic prefix. */
export function omitGuiHostContextPrefix(text: string): string {
  const prefix = leadingGuiHostContext(text);
  return prefix ? text.slice(prefix.length + CONTEXT_SEPARATOR.length) : text;
}

function omitAutomaticBlocks(text: string): string {
  let visible = '';
  let offset = 0;
  for (const { start, end } of automaticBlocks(text)) {
    const before = text.slice(offset, start);
    offset = end;
    // Remove the separator used to join a standalone host block to the input.
    if (before.endsWith(CONTEXT_SEPARATOR)) {
      visible += before.slice(0, -CONTEXT_SEPARATOR.length);
    } else {
      visible += before;
      if (!before && text.startsWith(CONTEXT_SEPARATOR, offset)) offset += CONTEXT_SEPARATOR.length;
    }
  }
  return visible + text.slice(offset);
}

/** Protect verbatim user text when it contains delimiter lookalikes. */
export function displayGuiEngineInput(text: string, userText: string): string {
  if (!text.includes(HOST_CONTEXT_OPEN)) return text;
  const start = userText ? text.indexOf(userText) : -1;
  if (start >= 0 && text.indexOf(userText, start + 1) === -1) {
    return omitAutomaticBlocks(text.slice(0, start)) + userText
      + omitAutomaticBlocks(text.slice(start + userText.length));
  }
  // If transformed text or duplicate matches obscure the source boundary, keep the user's tags.
  if (userText.includes(HOST_CONTEXT_OPEN) || userText.includes(HOST_CONTEXT_CLOSE)) return text;
  return omitAutomaticBlocks(text);
}
