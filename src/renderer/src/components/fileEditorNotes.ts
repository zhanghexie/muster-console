import { useEffect, type RefObject } from 'react';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { isTextPreviewKind, previewKindForPath } from '../../../shared/filePreview';
import type { WorkspaceFileRef } from '../../../shared/types';
import { registerFileNoteSource } from '../agentChat/noteBridge';
import { promoteNoteAnchor, unwrapNoteAnchor, wrapNoteAnchor } from '../agentChat/noteAnchors';
import { openFileNoteEdit } from './fileNoteEntry';
import { placePendingFileNoteMarkCM, placePendingFileNoteMarkPreview, registerFileNoteMarks } from './fileNoteMarks';

// ---- 文件批注标记：文件批注的文件内留痕（与会话批注角标同款观感） ----

interface FileNoteMark {
  /** 待定期为标记 key，确认后为批注 id */
  id: string;
  from: number;
  to: number;
  pending: boolean;
  /** 批注序号（确认后回填；驱动尾部计数角标） */
  seq: number | null;
}

const addNoteMarkEffect = StateEffect.define<FileNoteMark>();
const resolveNoteMarkEffect = StateEffect.define<{ from: string; to: string; seq: number }>();
export const removeNoteMarkEffect = StateEffect.define<string>();

/** 批注计数角标（缀在被批注文字末尾，同会话角标观感）；点击开二次编辑气泡 */
class NoteBadgeWidget extends WidgetType {
  constructor(
    readonly noteId: string,
    readonly seq: number
  ) {
    super();
  }
  override eq(other: NoteBadgeWidget): boolean {
    return other.noteId === this.noteId && other.seq === this.seq;
  }
  override toDOM(): HTMLElement {
    const b = document.createElement('span');
    b.className = 'msg-note-badge is-inline';
    b.textContent = String(this.seq);
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openFileNoteEdit(this.noteId);
    });
    return b;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

export const noteMarksField = StateField.define<FileNoteMark[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(addNoteMarkEffect)) {
        next = next.filter((m) => m.id !== e.value.id);
        next = [...next, e.value];
      } else if (e.is(resolveNoteMarkEffect)) {
        next = next.map((m) =>
          m.id === e.value.from ? { ...m, id: e.value.to, pending: false, seq: e.value.seq } : m
        );
      } else if (e.is(removeNoteMarkEffect)) {
        next = next.filter((m) => m.id !== e.value);
      }
    }
    if (tr.docChanged) {
      next = next.map((m) => ({
        ...m,
        from: tr.changes.mapPos(m.from),
        to: tr.changes.mapPos(m.to)
      }));
    }
    return next === value && !tr.docChanged ? value : next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (marks) => {
      if (!marks.length) return Decoration.none;
      const specs: Array<{ deco: Decoration; from: number; to: number }> = [];
      for (const m of marks) {
        const lo = Math.min(m.from, m.to);
        const hi = Math.max(m.from, m.to);
        specs.push({
          deco: Decoration.mark({
            class: `msg-note-anchor${m.pending ? ' is-pending' : ''}`,
            attributes: { 'data-note-id': m.id }
          }),
          from: lo,
          to: hi
        });
        if (m.seq != null) {
          specs.push({
            deco: Decoration.widget({
              widget: new NoteBadgeWidget(m.id, m.seq),
              side: 1
            }),
            from: hi,
            to: hi
          });
        }
      }
      return Decoration.set(
        specs.map((s) => s.deco.range(s.from, s.to)),
        true
      );
    })
});

/** Publish CodeMirror and rendered-file note targets while this editor owns the active file surface. */
export function useFileEditorNotes(
  active: boolean,
  pathRef: RefObject<string | null>,
  isDirectoryRef: RefObject<boolean | undefined>,
  noteLocationRef: RefObject<{ path: string | null; fileRef?: WorkspaceFileRef | null }>,
  rootRef: RefObject<HTMLElement>,
  viewRef: RefObject<EditorView>
): void {
  // ---- 文件批注：向 noteBridge 注册「当前选区 → 路径+行号」解析器 ----
  // 编辑态选区在 CodeMirror 内容里，posAtDOM 映射出行号并落待定标记（装饰）；
  // md/html 预览是渲染后的 DOM，无行号映射，用包裹 span 落待定标记。
  // 媒体/文件夹概览无可批注文本，直接拒绝。
  useEffect(() => {
    if (!active) return;
    registerFileNoteSource(() => {
      const p = pathRef.current;
      if (!p || isDirectoryRef.current || !isTextPreviewKind(previewKindForPath(p))) return null;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      if (!rootRef.current?.contains(node) || !rootRef.current.contains(range.endContainer)) return null;
      const el = node instanceof Element ? node : node.parentElement;
      const view = viewRef.current;
      if (el?.closest('.cm-content') && view) {
        try {
          const from = view.posAtDOM(node, range.startOffset);
          const to = view.posAtDOM(range.endContainer, range.endOffset);
          const lo = Math.min(from, to);
          const hi = Math.max(from, to);
          const line = view.state.doc.lineAt(lo).number;
          // 选区止于某行行首时按互斥端点归到上一行（整行选区不虚报一行）
          let endLine: number | null = null;
          if (hi > lo) {
            const endPos = view.state.doc.lineAt(hi).from === hi ? hi - 1 : hi;
            const n = view.state.doc.lineAt(endPos).number;
            endLine = n > line ? n : null;
          }
          const markKey = placePendingFileNoteMarkCM({ from: lo, to: hi });
          return { path: noteLocationRef.current?.path ?? p, ...(noteLocationRef.current?.fileRef ? { fileRef: noteLocationRef.current?.fileRef } : {}), line, endLine, markKey };
        } catch {
          return { path: noteLocationRef.current?.path ?? p, ...(noteLocationRef.current?.fileRef ? { fileRef: noteLocationRef.current?.fileRef } : {}), line: null, endLine: null, markKey: null };
        }
      }
      // 预览态：包裹 span 留痕（跨块选区包不上则无标记，批注仍可用）
      const markKey = placePendingFileNoteMarkPreview(range);
      return { path: noteLocationRef.current?.path ?? p, ...(noteLocationRef.current?.fileRef ? { fileRef: noteLocationRef.current?.fileRef } : {}), line: null, endLine: null, markKey };
    });
    return () => registerFileNoteSource(null);
  }, [active, pathRef, isDirectoryRef, noteLocationRef, rootRef, viewRef]);

  // 文件内标记 API：待定（装饰/包裹）→ 确认回填批注 id 与序号 / 取消摘除；按 id 删除
  useEffect(() => {
    if (!active) return;
    const badgeSeqRef = { n: 0 };
    registerFileNoteMarks({
      placePendingCM: (r) => {
        const view = viewRef.current;
        if (!view || r.to <= r.from) return null;
        const key = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        view.dispatch({
          effects: addNoteMarkEffect.of({
            id: key,
            from: r.from,
            to: r.to,
            pending: true,
            seq: null
          })
        });
        return key;
      },
      placePendingPreview: (range) => {
        const key = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const span = wrapNoteAnchor(range, key);
        if (!span) return null;
        return key;
      },
      confirmMark: (key, noteId, seq) => {
        const n = seq ?? ++badgeSeqRef.n;
        const view = viewRef.current;
        if (view?.state.field(noteMarksField, false)?.some((m) => m.id === key)) {
          view.dispatch({ effects: resolveNoteMarkEffect.of({ from: key, to: noteId, seq: n }) });
        }
        // 预览态包裹片段：按待定 key 全量转正，并在末片段缀计数角标（点击开二次编辑）
        promoteNoteAnchor(key, noteId);
        const nodes = document.querySelectorAll<HTMLElement>(
          `.msg-note-anchor[data-note-id="${noteId}"]`
        );
        const last = nodes.length ? nodes[nodes.length - 1] : null;
        if (last) {
          const b = document.createElement('span');
          b.className = 'msg-note-badge is-inline';
          b.textContent = String(n);
          b.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openFileNoteEdit(noteId);
          });
          last.appendChild(b);
        }
      },
      cancelMark: (key) => {
        viewRef.current?.dispatch({ effects: removeNoteMarkEffect.of(key) });
        unwrapNoteAnchor(key);
      },
      removeMark: (noteId) => {
        viewRef.current?.dispatch({ effects: removeNoteMarkEffect.of(noteId) });
        unwrapNoteAnchor(noteId);
      }
    });
    return () => registerFileNoteMarks(null);
  }, [active, pathRef, isDirectoryRef, noteLocationRef, rootRef, viewRef]);

}
