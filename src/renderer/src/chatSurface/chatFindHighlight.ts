/**
 * 会话内查找高亮：
 * - 支持 CSS Custom Highlight API（Electron / 现代 Chromium）时，非活动命中全部注册到
 *   `CSS.highlights` 的 `chat-find` 高亮集（零 DOM 改写、零 surroundContents/normalize 抖动），
 *   仅活动命中包裹单个 `<mark class="chat-find-hit is-active">` 以供量位滚动与无障碍定位。
 * - 不支持 CSS Custom Highlight API 的环境（如 jsdom）回退为逐片包裹 `<mark>`。
 * 只扫 `.chat-text` / `.md-body` 正文文本节点，子树级跳过思考卡/工具栈/审批卡。
 */

export const CHAT_FIND_MARK = 'chat-find-hit';
export const CHAT_FIND_HIGHLIGHT = 'chat-find';

const SKIP_CLOSEST =
  'mark.chat-find-hit, script, style, .thinking-card, .tool-stack, .ac-approval, .user-question-card, .chat-hoverbar, .turn-fold, .msg-note-badge, .msg-note-bubble';

const rootHighlightRanges = new Map<HTMLElement, Range[]>();

function supportsCustomHighlights(): boolean {
  return typeof CSS !== 'undefined'
    && 'highlights' in CSS
    && typeof Highlight === 'function';
}

function syncCustomHighlights(): void {
  if (!supportsCustomHighlights()) return;
  const all: Range[] = [];
  for (const [root, ranges] of rootHighlightRanges) {
    if (!root.isConnected) {
      rootHighlightRanges.delete(root);
      continue;
    }
    for (const r of ranges) all.push(r);
  }
  if (all.length === 0) {
    CSS.highlights.delete(CHAT_FIND_HIGHLIGHT);
  } else {
    CSS.highlights.set(CHAT_FIND_HIGHLIGHT, new Highlight(...all));
  }
}

export function clearChatFindMarks(root: HTMLElement): void {
  if (rootHighlightRanges.delete(root)) syncCustomHighlights();
  const marks = root.querySelectorAll(`mark.${CHAT_FIND_MARK}`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

function collectTextNodes(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const containers: HTMLElement[] = [];
  if (root.matches('.chat-text, .md-body') && !root.closest(SKIP_CLOSEST)) {
    containers.push(root);
  } else {
    const candidates = root.querySelectorAll<HTMLElement>('.chat-text, .md-body');
    for (const el of candidates) {
      if (el.closest(SKIP_CLOSEST)) continue;
      // 跳过嵌套在另一正文容器内的子节点，避免重复扫描同一文本节点
      const parentProse = el.parentElement?.closest<HTMLElement>('.chat-text, .md-body');
      if (parentProse && root.contains(parentProse)) continue;
      containers.push(el);
    }
  }
  for (const container of containers) {
    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            return (node as Element).matches(SKIP_CLOSEST)
              ? NodeFilter.FILTER_REJECT
              : NodeFilter.FILTER_SKIP;
          }
          return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      }
    );
    let n: Node | null;
    while ((n = walker.nextNode())) out.push(n as Text);
  }
  return out;
}

export function applyChatFindMarks(
  root: HTMLElement,
  query: string,
  active?: { messageId: string; indexInMessage: number } | null
): HTMLElement | null {
  clearChatFindMarks(root);
  const q = query.trim();
  if (!q) return null;
  const needle = q.toLowerCase();
  const nodes = collectTextNodes(root);
  type Piece = { node: Text; start: number; end: number; messageId: string };
  const pieces: Piece[] = [];
  for (const node of nodes) {
    const wrap = node.parentElement?.closest<HTMLElement>('[data-mid]');
    const messageId = wrap?.dataset.mid ?? '';
    const raw = node.data;
    const lower = raw.toLowerCase();
    let from = 0;
    while (from < raw.length) {
      const hit = lower.indexOf(needle, from);
      if (hit < 0) break;
      pieces.push({ node, start: hit, end: hit + needle.length, messageId });
      from = hit + needle.length;
    }
  }
  if (pieces.length === 0) return null;

  let activeIndex = -1;
  if (active) {
    let seenInMessage = 0;
    let firstInMessage = -1;
    for (let i = 0; i < pieces.length; i++) {
      if (pieces[i]!.messageId !== active.messageId) continue;
      if (firstInMessage < 0) firstInMessage = i;
      if (seenInMessage === active.indexInMessage) {
        activeIndex = i;
        break;
      }
      seenInMessage += 1;
    }
    if (activeIndex < 0) activeIndex = firstInMessage;
  }

  if (supportsCustomHighlights()) {
    let activeEl: HTMLElement | null = null;
    const activePiece = activeIndex >= 0 ? pieces[activeIndex]! : null;
    let splitSuffix: Text | null = null;
    if (activePiece) {
      const range = document.createRange();
      try {
        range.setStart(activePiece.node, activePiece.start);
        range.setEnd(activePiece.node, activePiece.end);
        const mark = document.createElement('mark');
        mark.className = `${CHAT_FIND_MARK} is-active`;
        range.surroundContents(mark);
        activeEl = mark;
        if (mark.nextSibling && mark.nextSibling.nodeType === Node.TEXT_NODE) {
          splitSuffix = mark.nextSibling as Text;
        }
      } catch {
        activeEl = null;
      }
    }

    const passiveRanges: Range[] = [];
    for (let i = 0; i < pieces.length; i++) {
      if (i === activeIndex && activeEl) continue;
      const p = pieces[i]!;
      let targetNode: Text | null = p.node;
      let start = p.start;
      let end = p.end;
      if (activePiece && activeEl && p.node === activePiece.node) {
        if (p.start >= activePiece.end) {
          targetNode = splitSuffix;
          start = p.start - activePiece.end;
          end = p.end - activePiece.end;
        } else if (p.end > activePiece.start) {
          continue;
        }
      }
      if (!targetNode || start < 0 || end > targetNode.length) continue;
      try {
        const range = document.createRange();
        range.setStart(targetNode, start);
        range.setEnd(targetNode, end);
        passiveRanges.push(range);
      } catch {
        /* 跳过异常选区 */
      }
    }
    if (passiveRanges.length > 0) {
      rootHighlightRanges.set(root, passiveRanges);
      syncCustomHighlights();
    }
    return activeEl;
  }

  // Fallback（不支持 CSS Custom Highlight API 时，如 jsdom）：逐片包裹 <mark>
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i]!;
    const range = document.createRange();
    try {
      range.setStart(p.node, p.start);
      range.setEnd(p.node, p.end);
      const mark = document.createElement('mark');
      mark.className = i === activeIndex ? `${CHAT_FIND_MARK} is-active` : CHAT_FIND_MARK;
      range.surroundContents(mark);
    } catch {
      /* surroundContents 遇跨节点选区会抛，跳过该片 */
    }
  }

  if (!active) return null;
  const marks = root.querySelectorAll<HTMLElement>(
    `[data-mid="${cssEscape(active.messageId)}"] mark.${CHAT_FIND_MARK}`
  );
  const el = marks[active.indexInMessage] ?? marks[0] ?? null;
  if (el) el.classList.add('is-active');
  return el;
}

function cssEscape(id: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(id);
  return id.replace(/"/g, '\\"');
}
