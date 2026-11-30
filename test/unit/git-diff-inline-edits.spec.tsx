/**
 * Diff 行内修改高亮（git 两套 diff 视图共用）：
 * 改动覆盖整行（纯新增/纯删除、整行重写、混块里整段落进改动区间的新行）只保留
 * 行级底色；真正的行内微调仍保留子串级 .diff-code-edit 高亮。
 *
 * 回归守卫：用户看到「整行绿底上又有一层绿」，即同一行同时吃到
 * --diff-code-insert-background-color(12%) 与 --diff-code-*-edit-background-color(18%)。
 * 用旧实现（直接 markEdits）时「改一行顺手新增一行」的新行会整行被
 * .diff-code-edit 包裹，本文件的 wholeLineEdits 用例会转红。
 */
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TokenNode, TokenPath } from 'react-diff-view';
import { FileDiffView } from '../../src/renderer/src/panels/FileDiffView';
import { AdoptDiffView } from '../../src/renderer/src/panels/AdoptDiffView';
import { pruneWholeLineEdits } from '../../src/renderer/src/panels/gitDiffInlineEdits';

function diffOf(lines: string[]): string {
  return [
    'diff --git a/sample.ts b/sample.ts',
    'index 111..222 100644',
    '--- a/sample.ts',
    '+++ b/sample.ts',
    ...lines
  ].join('\n');
}

/** 纯新增块：hunk 里没有对应删除（markEdits 不产生标记） */
const PURE_ADD = diffOf([
  '@@ -1,2 +1,4 @@',
  ' const keep = 1;',
  '+const added = 2;',
  '+const addedToo = 3;',
  ' const tail = 4;'
]);

/** 纯删除块 */
const PURE_DELETE = diffOf([
  '@@ -1,4 +1,2 @@',
  ' const keep = 1;',
  '-const gone = 2;',
  '-const goneToo = 3;',
  ' const tail = 4;'
]);

/** 混块：一条删除 + 两条插入，第二条插入整段落在插入区间（新的整行） */
const MIXED_BLOCK = diffOf([
  '@@ -1,3 +1,4 @@',
  ' const keep = 1;',
  '-const old = 2;',
  '+const new = 2;',
  '+const extra = 3;',
  ' const tail = 4;'
]);

/** 「改一行 + 顺手新增一行」：新增行只有结尾 `;` 落在未改动区间，几乎整行被标记 */
const EDIT_PLUS_NEW_LINE = diffOf([
  '@@ -1,2 +1,3 @@',
  '-const a = 1;',
  '+const a = 2;',
  '+syntaxErrorLine();',
  ' const b = 2;'
]);

/** 整行重写：新旧行没有任何公共字符，两侧都被整行标记 */
const REWRITE = diffOf(['@@ -1,1 +1,1 @@', '-aaaaaaaaaaaa', '+bbbbbbbbbbbb']);

/** 真正的行内微调：只有数字变了 */
const INLINE_EDIT = diffOf(['@@ -1,1 +1,1 @@', '-const value = 1;', '+const value = 2;']);

function cells(root: HTMLElement, side: 'insert' | 'delete'): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`td.diff-code-${side}`)];
}

function editTexts(cell: HTMLElement): string[] {
  return [...cell.querySelectorAll('.diff-code-edit')].map((n) => (n.textContent ?? '').trim());
}

/**
 * 改动覆盖整行的行（去掉所有编辑层后不剩实义字符）—— 这些行会与行底色叠成双层，
 * 必须由 prune 降级成纯行级底色。
 */
function wholeLineEdits(root: HTMLElement): string[] {
  const out: string[] = [];
  for (const side of ['insert', 'delete'] as const) {
    for (const cell of cells(root, side)) {
      const spans = [...cell.querySelectorAll('.diff-code-edit')];
      if (spans.length === 0) continue;
      const covered = cell.textContent ?? '';
      const rest = spans.reduce((text, span) => text.replace(span.textContent ?? '', ''), covered);
      if (!/[\p{L}\p{N}]/u.test(rest)) out.push(covered.trim());
    }
  }
  return out;
}

describe('diff 行内修改高亮', () => {
  it('纯新增行只有行级底色，不产生整行 edit 层', () => {
    const { container } = render(<FileDiffView diffText={PURE_ADD} />);
    expect(cells(container, 'insert')).toHaveLength(2);
    expect(wholeLineEdits(container)).toEqual([]);
    expect(cells(container, 'insert').flatMap(editTexts)).toEqual([]);
  });

  it('纯删除行只有行级底色，不产生整行 edit 层', () => {
    const { container } = render(<FileDiffView diffText={PURE_DELETE} />);
    expect(cells(container, 'delete')).toHaveLength(2);
    expect(wholeLineEdits(container)).toEqual([]);
    expect(cells(container, 'delete').flatMap(editTexts)).toEqual([]);
  });

  it('混块里整段落进插入区间的新行不再整行高亮，行内改动仍保留', () => {
    const { container } = render(<FileDiffView diffText={MIXED_BLOCK} />);
    const inserts = cells(container, 'insert');
    expect(inserts).toHaveLength(2);
    // 回归点：+const extra = 3; 曾被整行 .diff-code-edit 包裹（行底 + 整行 = 双层）
    expect(wholeLineEdits(container)).toEqual([]);
    // 真正的行内改动（old → new）仍要标记，否则等于删掉了 markEdits
    const marked = inserts.flatMap(editTexts);
    expect(marked.length).toBeGreaterThan(0);
    expect(marked).toEqual(expect.arrayContaining(['new']));
    expect(cells(container, 'delete').flatMap(editTexts)).toEqual(expect.arrayContaining(['old']));
  });

  it('改一行 + 新增一行时，新增行只留行级底色', () => {
    const { container } = render(<FileDiffView diffText={EDIT_PLUS_NEW_LINE} />);
    // 回归点：+syntaxErrorLine(); 曾只剩结尾 `;` 未标记，整行都是编辑层
    expect(wholeLineEdits(container)).toEqual([]);
    const inserts = cells(container, 'insert');
    expect(inserts.flatMap(editTexts).join('')).not.toContain('syntaxErrorLine');
    // 同一 hunk 里的行内改动（1 → 2）仍要保留
    expect(inserts.flatMap(editTexts)).toEqual(expect.arrayContaining(['2']));
  });

  it('整行重写不产生 edit 层', () => {
    const { container } = render(<FileDiffView diffText={REWRITE} />);
    expect(wholeLineEdits(container)).toEqual([]);
    expect(cells(container, 'insert').flatMap(editTexts)).toEqual([]);
    expect(cells(container, 'delete').flatMap(editTexts)).toEqual([]);
  });

  it('真正行内修改保留子串级高亮', () => {
    const { container } = render(<FileDiffView diffText={INLINE_EDIT} />);
    expect(wholeLineEdits(container)).toEqual([]);
    // 只标记变了的数字，`const value =` 与 `;` 不受影响
    expect(cells(container, 'insert').flatMap(editTexts)).toEqual(['2']);
    expect(cells(container, 'delete').flatMap(editTexts)).toEqual(['1']);
  });

  it('采纳预览视图与文件 diff 视图表现一致', () => {
    const { container } = render(
      <AdoptDiffView
        diffText={MIXED_BLOCK}
        selectedIds={new Set<string>()}
        onToggleHunk={() => {}}
        onToggleFile={() => {}}
      />
    );
    expect(wholeLineEdits(container)).toEqual([]);
    expect(cells(container, 'insert').flatMap(editTexts)).toEqual(expect.arrayContaining(['new']));
  });

  it('采纳预览视图同样不给新增行叠整行编辑层', () => {
    const { container } = render(
      <AdoptDiffView
        diffText={EDIT_PLUS_NEW_LINE}
        selectedIds={new Set<string>()}
        onToggleHunk={() => {}}
        onToggleFile={() => {}}
      />
    );
    expect(wholeLineEdits(container)).toEqual([]);
  });
});

describe('pruneWholeLineEdits', () => {
  const text = (value: string): TokenNode => ({ type: 'text', value });
  /** 此阶段 edit 只是插在 path[0] 的标记（backToTree 之后才成为包裹） */
  const mark: TokenNode = { type: 'edit', lineNumber: 1, start: 0, length: 1 };

  it('整行被标记时拆掉 edit 标记，保留行内其余节点', () => {
    const line: TokenPath[] = [[mark, { type: 'keyword' }, text('const')]];
    expect(pruneWholeLineEdits(line)).toEqual([[{ type: 'keyword' }, text('const')]]);
  });

  it('未改动部分只剩空白时同样按整行重写处理', () => {
    const line: TokenPath[] = [[text('    ')], [mark, text('bar')]];
    expect(pruneWholeLineEdits(line)).toEqual([[text('    ')], [text('bar')]]);
  });

  it('未改动部分只剩标点（新行的结尾分号）时按整行重写处理', () => {
    const line: TokenPath[] = [[mark, text('syntaxErrorLine()')], [text(';')]];
    expect(pruneWholeLineEdits(line)).toEqual([[text('syntaxErrorLine()')], [text(';')]]);
  });

  it('仍有实义字符未改动时保留子串级 edit（引用不变）', () => {
    const line: TokenPath[] = [[text('const value = ')], [mark, text('1;')]];
    expect(pruneWholeLineEdits(line)).toBe(line);
  });

  it('整行只有被标记的空白时拆掉标记但仍保留该行', () => {
    const line: TokenPath[] = [[mark, text('   ')]];
    expect(pruneWholeLineEdits(line)).toEqual([[text('   ')]]);
  });
});