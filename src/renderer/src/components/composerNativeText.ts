import { composerOffsetOfPosition } from './composerDomText';
import { composerLineFormat } from './composerMarkdown';
import type { ComposerSelection } from './composerMarkdownDom';

export type ComposerInlineEdit = { text: string; end: number; delta: number; selection: ComposerSelection };
const fence = /^ {0,3}(?:`{3}|~{3})/;

/** Chromium represents the last character of a line and its following line
 * break as separate deletion targets. Change just that line and its filler. */
export function deleteComposerLineBoundary(root: HTMLElement, event: InputEvent, source: string, caret: number): ComposerInlineEdit | undefined {
  if (!event.cancelable || !window.getSelection()?.isCollapsed) return;
  const ranges = event.getTargetRanges?.();
  if (ranges?.length !== 1) return;
  const { startContainer: first, startOffset, endContainer: last, endOffset } = ranges[0];
  const backward = event.inputType === 'deleteContentBackward';
  let start: number, end: number;
  let focusNode: Node, focusOffset: number;
  if (first === last && first instanceof Text && startOffset === 0 && endOffset === first.length && first.length) {
    const line = first.parentElement;
    if (!line || line.parentNode !== root || !line.classList.contains('composer-md-line') ||
        line.childNodes.length !== 1 || first.data.includes('\n') || fence.test(first.data)) return;
    end = backward ? caret : caret + first.length;
    start = end - first.length;
    if (source.slice(start, end) !== first.data) return;
    const placeholder = document.createElement('br');
    placeholder.setAttribute('data-composer-placeholder', '');
    line.replaceChildren(placeholder);
    focusNode = line;
    focusOffset = 0;
  } else {
    // A bare empty line following a text line. Require both native range
    // endpoints, so word deletion, atomic tokens and hidden prefixes keep
    // their own editing semantics.
    if (!(last instanceof HTMLElement) || last.parentNode !== root || !last.classList.contains('composer-md-line') ||
        last.dataset.prefix || endOffset !== 0 || last.childNodes.length !== 1 ||
        !last.firstElementChild?.hasAttribute('data-composer-placeholder') ||
        !(first instanceof Text) || first.parentElement?.parentNode !== root || first.parentElement !== last.previousSibling ||
        first.nextSibling || startOffset !== first.length) return;
    start = backward ? caret - 1 : caret;
    end = start + 1;
    if (source[start] !== '\n') return;
    last.remove();
    focusNode = first;
    focusOffset = startOffset;
  }
  const text = source.slice(0, start) + source.slice(end);
  if (!text) { root.replaceChildren(); focusNode = root; focusOffset = 0; }
  window.getSelection()!.collapse(focusNode, focusOffset);
  return { text, end, delta: start - end, selection: { anchor: start, focus: start } };
}

/** Track the browser's actual mutations between committed editor states. Input
 * events alone cannot tell whether Chromium also split a line or removed a chip. */
export class ComposerNativeText {
  private readonly observer: MutationObserver;
  private changed?: Text;
  private original = '';
  private structural = false;
  private caretNode?: Node;
  private caretStart = 0;
  private caretOffset = 0;

  constructor(private readonly root: HTMLElement) {
    this.observer = new MutationObserver(records => this.collect(records));
    this.observer.observe(root, { subtree: true, childList: true, characterData: true, characterDataOldValue: true,
      attributes: true, attributeFilter: ['data-token', 'data-prefix'] });
  }

  disconnect(): void { this.observer.disconnect(); }

  private collect(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type !== 'characterData' || (this.changed && this.changed !== record.target)) {
        this.structural = true;
        return;
      }
      if (!this.changed) {
        this.changed = record.target as Text;
        this.original = record.oldValue ?? '';
      }
    }
  }

  get clean(): boolean {
    this.collect(this.observer.takeRecords());
    return !this.structural && !this.changed;
  }

  committed(selection: ComposerSelection): void {
    this.observer.takeRecords();
    this.structural = false;
    this.changed = undefined;
    this.original = '';
    const sel = window.getSelection();
    this.caretNode = sel?.focusNode && this.root.contains(sel.focusNode) &&
      !sel.focusNode.parentElement?.closest('[data-token]') ? sel.focusNode : undefined;
    this.caretOffset = sel?.focusOffset ?? 0;
    this.caretStart = selection.focus - this.caretOffset;
  }

  cachedSelection(): ComposerSelection | undefined {
    const sel = window.getSelection();
    if (!this.caretNode || sel?.anchorNode !== this.caretNode || sel.focusNode !== this.caretNode) return;
    if (this.caretNode.nodeType !== Node.TEXT_NODE && (!sel.isCollapsed || sel.focusOffset !== this.caretOffset)) return;
    return { anchor: this.caretStart + sel.anchorOffset, focus: this.caretStart + sel.focusOffset };
  }

  readEdit(previous: string): ComposerInlineEdit | undefined {
    this.collect(this.observer.takeRecords());
    const node = this.changed, line = node?.parentElement, sel = window.getSelection();
    if (this.structural || !node || !line || line.parentElement !== this.root ||
        !line.classList.contains('composer-md-line') || !sel?.isCollapsed || sel.focusNode !== node ||
        !node.length || node.data.includes('\n') || this.original.includes('\n')) return;
    const start = this.caretNode === node ? this.caretStart : composerOffsetOfPosition(this.root, node, 0);
    const end = start + this.original.length;
    const lineStart = start > 0 ? previous.lastIndexOf('\n', start - 1) + 1 : 0;
    const newline = previous.indexOf('\n', end);
    const lineEnd = newline < 0 ? previous.length : newline;
    const beforeLine = previous.slice(lineStart, lineEnd);
    const afterLine = previous.slice(lineStart, start) + node.data + previous.slice(end, lineEnd);
    // Fence edits can change the presentation of every subsequent line.
    if (fence.test(beforeLine) || fence.test(afterLine) ||
        composerLineFormat(beforeLine)?.prefix !== composerLineFormat(afterLine)?.prefix) return;
    const text = previous.slice(0, start) + node.data + previous.slice(end);
    const focus = start + sel.focusOffset;
    return { text, end, delta: node.length - this.original.length, selection: { anchor: focus, focus } };
  }
}
