import { composerLineFormats } from './composerMarkdown';
import { serializeComposerDom, composerOffsetOfPosition, resolveComposerPosition, composerTokenPositions, measureComposerDom, type ComposerTokenPosition } from './composerDomText';

export type ComposerSelection = { anchor: number; focus: number };

export function readComposerSelection(root: HTMLElement): ComposerSelection {
  const sel = window.getSelection();
  if (!sel?.anchorNode || !sel.focusNode || !root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) {
    const end = serializeComposerDom(root).length;
    return { anchor: end, focus: end };
  }
  const view = measureComposerDom(root);
  const anchor = composerOffsetOfPosition(root, sel.anchorNode, sel.anchorOffset, view);
  const focus = sel.isCollapsed ? anchor : composerOffsetOfPosition(root, sel.focusNode, sel.focusOffset, view);
  return { anchor, focus };
}

export function restoreComposerSelection(root: HTMLElement, selection: ComposerSelection): void {
  if (document.activeElement !== root) return;
  const view = measureComposerDom(root);
  const anchor = resolveComposerPosition(root, selection.anchor, view);
  const focus = selection.focus === selection.anchor ? anchor : resolveComposerPosition(root, selection.focus, view);
  window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
}

/** Replace a source range and return the caret to restore after rendering. */
export function replaceComposerSourceRange(root: HTMLElement, start: number, end: number, replacement: string): ComposerSelection {
  const source = serializeComposerDom(root);
  const text = source.slice(0, start) + replacement + source.slice(end);
  const tokens = composerTokenPositions(root).flatMap(token => {
    if (token.start + token.size <= start) return [token];
    if (token.start >= end) return [{ ...token, start: token.start + replacement.length - (end - start) }];
    return [];
  });
  writeComposerSource(root, text, tokens);
  const caret = start + replacement.length;
  return { anchor: caret, focus: caret };
}

export function writeComposerSource(root: HTMLElement, text: string, tokens: readonly ComposerTokenPosition[]): void {
  const content = document.createDocumentFragment();
  let cursor = 0;
  for (const token of tokens) {
    if (token.start > cursor) content.append(document.createTextNode(text.slice(cursor, token.start)));
    content.append(token.node);
    cursor = token.start + token.size;
  }
  if (cursor < text.length) content.append(document.createTextNode(text.slice(cursor)));
  root.replaceChildren(content);
}

/** Format the editable itself. Hidden source prefixes stay in the text model via the
 *  line's data-prefix attribute (measure() synthesizes their offsets); they are NOT
 *  rendered as real inline content anymore——a font-size:0 span adjacent to the caret
 *  poisons Chromium's caret metrics (0-height caret, invisible on empty list items:
 *  2026-10-07 报单②，Electron 实测元素边界一律不可见、真实文本内/首子为 br 的 (line,0) 可见）。
 *  Atomic reference nodes are moved intact, never expanded into their decorative labels. */
export function formatComposerMarkdown(root: HTMLElement, selection?: ComposerSelection, text = serializeComposerDom(root)): void {
  if (!text) {
    root.replaceChildren();
    return;
  }
  const selectionToRestore = selection ?? readComposerSelection(root);
  const tokens = composerTokenPositions(root);
  const content = document.createDocumentFragment();
  const formats = composerLineFormats(text);
  const lines = text.split('\n');
  // Chromium often leaves all the other line blocks intact after joining two
  // lines or replacing a last character with a caret filler.
  const blocks = root.childNodes.length === lines.length ? Array.from(root.childNodes) : [];
  const inPlace = blocks.length > 0 && blocks.every(node => node instanceof HTMLElement && node.classList.contains('composer-md-line'));
  let start = 0;
  let nextToken = 0;
  lines.forEach((line, index) => {
    const format = formats[index];
    const old = inPlace ? blocks[index] as HTMLElement : undefined;
    const tokenStart = nextToken;
    while (nextToken < tokens.length && tokens[nextToken].start < start + line.length) nextToken++;
    const body = line.slice(format?.prefix.length ?? 0);
    if (old && old.dataset.prefix === format?.prefix && old.dataset.md === format?.kind &&
        tokenStart === nextToken && old.childNodes.length === 1 &&
        (body ? old.firstChild?.nodeType === Node.TEXT_NODE && old.firstChild.nodeValue === body
          : old.firstElementChild?.hasAttribute('data-composer-placeholder'))) {
      start += line.length + 1;
      return;
    }
    const block = document.createElement('div');
    block.className = 'composer-md-line';
    if (format) {
      block.dataset.md = format.kind;
      block.dataset.marker = format.marker;
      if (format.level) block.dataset.level = String(format.level);
      // 源前缀入行属性：序列化/偏移由 measure() 的虚拟 span 承担，不再进内联流
      block.dataset.prefix = format.prefix;
    }
    let cursor = format?.prefix.length ?? 0;
    for (let i = tokenStart; i < nextToken; i++) {
      const token = tokens[i];
      const offset = token.start - start;
      if (offset < cursor || offset + token.size > line.length) continue;
      if (offset > cursor) block.append(document.createTextNode(line.slice(cursor, offset)));
      block.append(token.node);
      cursor = offset + token.size;
    }
    // A text node after a marker/token provides an editable caret location.
    if (cursor < line.length) block.append(document.createTextNode(line.slice(cursor)));
    else {
      const placeholder = document.createElement('br');
      placeholder.setAttribute('data-composer-placeholder', '');
      block.append(placeholder);
    }
    if (old) old.replaceWith(block);
    else content.append(block);
    start += line.length + 1;
  });
  if (!inPlace) root.replaceChildren(content);
  restoreComposerSelection(root, selectionToRestore);
}
