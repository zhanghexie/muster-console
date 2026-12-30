/**
 * 工具参数与输出的安全有界截断：
 * 1. 明文超限时保留约 25% 头部 + 75% 尾部，截断标记计入总预算（结果长度严格 <= maxChars），
 *    且不在 UTF-16 代理对中间切断；
 * 2. 合法 JSON 超限时优先在 JSON 结构内部收缩超大字符串字段与超大数组，尽量保留顶层/关键
 *    元数据键（ok/status/error/link/path/file_path/command/messages/items 等）并确保结果
 *    依然可被 JSON.parse 正常解析且总长度 <= maxChars，避免破坏 mailReadPresentation /
 *    uiArtifactLink / ChatMessageView 等结构化消费者。
 */

const ESSENTIAL_KEYS = new Set([
  'ok',
  'status',
  'error',
  'message',
  'code',
  'id',
  'kind',
  'type',
  'name',
  'title',
  'mode',
  'link',
  'url',
  'path',
  'file',
  'file_path',
  'filePath',
  'cwd',
  'command',
  'cmd',
  'box',
  'mailbox',
  'unread',
  'hasMore',
  'nextCursor',
  'cursor',
  'total',
  'count',
  'artifact',
  'ui',
  'widget',
  'rendered',
  'markdown',
  'summary',
  'result',
  'messages',
  'items',
  'edits',
  'patch'
]);

export function adjustHeadEndForSurrogate(text: string, end: number): number {
  if (end <= 0 || end >= text.length) return end;
  const code = text.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}

export function adjustTailStartForSurrogate(text: string, start: number): number {
  if (start <= 0 || start >= text.length) return start;
  const code = text.charCodeAt(start);
  return code >= 0xdc00 && code <= 0xdfff ? start + 1 : start;
}

export function formatToolTruncationMarker(totalChars: number, omittedChars: number): string {
  return `\n\n... [输出过长已截断：原总计 ${totalChars} 字符，已省略中间 ${omittedChars} 字符] ...\n\n`;
}

/**
 * 纯文本首尾截断（头 25% + 截断标记 + 尾 75%），严格满足结果长度 <= maxChars。
 */
export function composeCappedPlainText(
  headSource: string,
  tailSource: string,
  totalChars: number,
  maxChars: number,
  headRatio = 0.25
): string {
  if (maxChars <= 0) return '';
  const worstMarker = formatToolTruncationMarker(totalChars, totalChars);
  const budget = maxChars - worstMarker.length;
  if (budget < 2) {
    const end = adjustHeadEndForSurrogate(headSource, Math.min(maxChars, headSource.length));
    return headSource.slice(0, end);
  }
  const headBudget = Math.floor(budget * headRatio);
  const tailBudget = budget - headBudget;
  const headEnd = adjustHeadEndForSurrogate(headSource, Math.min(headBudget, headSource.length));
  const head = headSource.slice(0, headEnd);
  const rawTailStart = Math.max(0, tailSource.length - tailBudget);
  const tailStart = adjustTailStartForSurrogate(tailSource, rawTailStart);
  const tail = tailSource.slice(tailStart);
  const omitted = Math.max(0, totalChars - head.length - tail.length);
  const marker = formatToolTruncationMarker(totalChars, omitted);
  const combined = `${head}${marker}${tail}`;
  return combined.length <= maxChars ? combined : combined.slice(0, adjustHeadEndForSurrogate(combined, maxChars));
}

function capStringLeaf(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  const marker = ` …[已省略 ${str.length - maxLen} 字]… `;
  if (maxLen <= marker.length + 4) {
    return str.slice(0, adjustHeadEndForSurrogate(str, Math.max(0, maxLen)));
  }
  const budget = maxLen - marker.length;
  const headLen = Math.floor(budget * 0.35);
  const tailLen = budget - headLen;
  const head = str.slice(0, adjustHeadEndForSurrogate(str, headLen));
  const tailStart = adjustTailStartForSurrogate(str, Math.max(head.length, str.length - tailLen));
  const tail = str.slice(tailStart);
  const omitted = Math.max(0, str.length - head.length - tail.length);
  const actualMarker = ` …[已省略 ${omitted} 字]… `;
  const out = `${head}${actualMarker}${tail}`;
  return out.length <= maxLen ? out : out.slice(0, adjustHeadEndForSurrogate(out, maxLen));
}

function shrinkJsonValue(
  value: unknown,
  stringLimit: number,
  arrayLimit: number,
  keyLimit: number,
  depth = 0
): unknown {
  if (typeof value === 'string') {
    return value.length > stringLimit ? capStringLeaf(value, stringLimit) : value;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 12) return '[截断：嵌套过深]';

  if (Array.isArray(value)) {
    if (value.length <= arrayLimit) {
      return value.map((item) => shrinkJsonValue(item, stringLimit, arrayLimit, keyLimit, depth + 1));
    }
    const keepHead = Math.max(1, Math.floor(arrayLimit * 0.6));
    const keepTail = Math.max(1, arrayLimit - keepHead - 1);
    const head = value
      .slice(0, keepHead)
      .map((item) => shrinkJsonValue(item, stringLimit, arrayLimit, keyLimit, depth + 1));
    const tail = value
      .slice(value.length - keepTail)
      .map((item) => shrinkJsonValue(item, stringLimit, arrayLimit, keyLimit, depth + 1));
    const omitted = value.length - keepHead - keepTail;
    return [...head, { _truncatedItems: omitted, _originalLength: value.length }, ...tail];
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const essential: string[] = [];
  const other: string[] = [];
  for (const k of keys) {
    if (ESSENTIAL_KEYS.has(k)) essential.push(k);
    else other.push(k);
  }
  const orderedKeys = [...essential, ...other];
  const keepCount = Math.min(orderedKeys.length, keyLimit);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keepCount; i++) {
    const k = orderedKeys[i]!;
    out[k] = shrinkJsonValue(obj[k], stringLimit, arrayLimit, keyLimit, depth + 1);
  }
  if (orderedKeys.length > keepCount) {
    out._truncatedKeys = orderedKeys.length - keepCount;
  }
  return out;
}

function buildCompactJsonFallback(parsed: unknown, originalChars: number, maxChars: number): string | null {
  const envelope: Record<string, unknown> = {
    _truncated: true,
    _originalChars: originalChars
  };
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    for (const k of Object.keys(rec)) {
      if (!ESSENTIAL_KEYS.has(k)) continue;
      const v = rec[k];
      if (v === null || typeof v === 'boolean' || typeof v === 'number') {
        envelope[k] = v;
      } else if (typeof v === 'string') {
        envelope[k] = v.length > 512 ? capStringLeaf(v, 512) : v;
      }
      if (JSON.stringify(envelope).length > maxChars) {
        delete envelope[k];
      }
    }
  }
  const serialized = JSON.stringify(envelope);
  if (serialized.length <= maxChars) return serialized;
  const minimal = JSON.stringify({ _truncated: true, _originalChars: originalChars });
  return minimal.length <= maxChars ? minimal : null;
}

function tryCapJsonText(text: string, maxChars: number): string | null {
  const trimmed = text.trim();
  if (trimmed.length < 2) return null;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  // 从宽到严多档迭代收缩：优先保完整结构，仅把超大字符串/长数组压到预算内
  const passes: Array<[number, number, number]> = [
    [Math.max(512, Math.floor(maxChars * 0.4)), 200, 200],
    [Math.max(256, Math.floor(maxChars * 0.15)), 80, 100],
    [Math.max(128, Math.floor(maxChars * 0.05)), 32, 50],
    [128, 12, 30],
    [64, 6, 16]
  ];
  for (const [strLimit, arrLimit, keyLimit] of passes) {
    const shrunk = shrinkJsonValue(parsed, strLimit, arrLimit, keyLimit);
    const serialized = JSON.stringify(shrunk);
    if (serialized.length <= maxChars) return serialized;
  }

  return buildCompactJsonFallback(parsed, text.length, maxChars);
}

/**
 * 统一工具载荷截断入口：JSON 保持合法且尽量保留关键字段，非 JSON 保留首尾与清晰截断提示；
 * 返回值长度严格 <= maxChars。
 */
export function capToolPayloadText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  const jsonCapped = tryCapJsonText(text, maxChars);
  if (jsonCapped !== null) return jsonCapped;
  return composeCappedPlainText(text, text, text.length, maxChars);
}
