import type { ChatMessage } from './types';
import type { GuiChatMessage } from './guiWorker';
import { collectMarkdownCodeSpans } from './cjkMarkdownEmphasis';

const MAX_REPLY = 240;
const TAIL_LIMIT = 2048;
const MARKDOWN_LINK = /!?\[([^\]\r\n]*)\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g;

// Small look-behind for delimiters that straddle text parts. A live scheduler
// may ask for the preview on every update, so never join a whole transcript.
function replyTail(parts: readonly string[]): string {
  let tail = '';
  for (let i = parts.length - 1; i >= 0 && tail.length < TAIL_LIMIT; i--) {
    const part = tail ? parts[i]! : parts[i]!.trimEnd();
    tail = part.slice(tail.length - TAIL_LIMIT) + tail;
  }
  // A closing fence alone isn't useful. Keep the last code line, including
  // punctuation, as code in the single-line projection.
  const fence = /\r?\n {0,3}(?:`{3,}|~{3,})$/.exec(tail);
  if (fence) {
    const body = tail.slice(0, fence.index).trimEnd();
    const line = body.slice(body.lastIndexOf('\n') + 1).trim();
    if (line && !line.includes('`') && line.length <= MAX_REPLY - 2) return '`' + line + '`';
    return body;
  }
  // Keep a readable label when the size limit would land inside a URL.
  const cut = tail.length - MAX_REPLY;
  if (cut > 0 && tail.includes('](')) {
    return tail.replace(MARKDOWN_LINK, (match, label: string, start: number) =>
      start < cut && start + match.length > cut ? label : match);
  }
  return tail;
}

// Protect sentence punctuation inside inline code, link destinations and
// emphasis. This only decides where to cut, the renderer owns Markdown syntax.
function inlineRanges(text: string): Uint8Array | undefined {
  if (!/[`*_~\[]|https?:\/\/|^ {0,3}\d+\./im.test(text)) return;
  const mask = new Uint8Array(text.length);
  for (const { start, end } of collectMarkdownCodeSpans(text)) mask.fill(1, start, end);
  for (const pattern of [MARKDOWN_LINK, /https?:\/\/[^\s<>()，。！？；]+/gi,
    /(\*\*|__|~~|\*|_)(?=\S)[^\r\n]+?\1/g, /^ {0,3}\d{1,9}\.(?=\s)/gm]) {
    for (const match of text.matchAll(pattern)) mask.fill(1, match.index, match.index + match[0].length);
  }
  return mask;
}

/** Last sentence of a reply, bounded from the end without copying a long transcript. */
export function boardReplyPartsLine(parts: readonly string[]): string {
  const text = replyTail(parts);
  const protectedAt = inlineRanges(text);
  const chars: string[] = [];
  let hasWords = false;
  let pendingSpace = false;
  for (let i = text.length; i > 0 && chars.length < MAX_REPLY;) {
    const end = i;
    const low = text.charCodeAt(--i);
    if (low >= 0xdc00 && low <= 0xdfff && i > 0) {
      const high = text.charCodeAt(i - 1);
      if (high >= 0xd800 && high <= 0xdbff) i--;
    }
    const char = text.slice(i, end);
    if (/\s/u.test(char)) {
      if (hasWords && /[\r\n]/u.test(char)) break;
      if (chars.length) pendingSpace = true;
      continue;
    }
    if (hasWords && !protectedAt?.[i]) {
      if (/[。！？!?；;]/u.test(char)) break;
      if (char === '.' && (i === 0 || /\s/u.test(text[i - 1] ?? '') || /\s/u.test(text[end] ?? ''))) break;
    }
    if (pendingSpace) chars.push(' ');
    pendingSpace = false;
    if (chars.length >= MAX_REPLY) break;
    chars.push(char);
    // Keep trailing emoji with the preceding sentence when it contains words.
    hasWords ||= /[\p{L}\p{N}]/u.test(char);
  }
  return chars.reverse().join('').trim();
}
export function boardReplyLine(text: string): string { return boardReplyPartsLine([text]); }

/** Only a settled, visible reply to the latest input can produce a result.
 * Never walk backwards past a new user turn to an older success. */
export function settledBoardReply(messages: readonly GuiChatMessage[]): { id: string; finishedAt: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.host) continue;
    if (message.role !== 'assistant' || !message.finishedAt || message.error || message.aborted) return null;
    if (!message.parts.some(p => p.kind === 'text' && p.text.trim()) && !message.images?.length) return null;
    return { id: message.id, finishedAt: message.finishedAt };
  }
  return null;
}

/** A partial tail may borrow earlier prose only until a new input or image supersedes it. */
export function guiReplyLine(messages: readonly GuiChatMessage[], earlier = ''): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.host) continue;
    if (message.role === 'user') return '';
    const line = boardReplyPartsLine(message.parts.filter(part => part.kind === 'text').map(part => part.text));
    if (line || message.images?.length) return line;
  }
  return earlier;
}

export interface SchedulerReplyPreview {
  messageId: string;
  text: string;
}

export function schedulerReplyPreview(messages: readonly ChatMessage[], formatText?: (text: string) => string): SchedulerReplyPreview | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'assistant' || message.local || message.host) continue;
    const parts = message.parts?.length ? message.parts.filter(part => part.kind === 'text').map(part => part.text) : [message.content ?? ''];
    const line = boardReplyPartsLine(formatText ? parts.map(formatText) : parts);
    if (line) return { messageId: message.id, text: line };
  }
  return null;
}

export function schedulerReplyLine(messages: readonly ChatMessage[], formatText?: (text: string) => string): string {
  return schedulerReplyPreview(messages, formatText)?.text ?? '';
}
