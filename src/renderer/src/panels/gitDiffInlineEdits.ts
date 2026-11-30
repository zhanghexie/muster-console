/**
 * Diff 行内修改高亮：只在真正被改动的子串上着色。
 *
 * `markEdits(hunks, { type: 'block' })` 把一个 change block 的全部删除行/插入行
 * 各自拼成 oldSource/newSource 做一次整段 diff，再把 diff 区间按 '\n' 摊回各行。
 * 它保证多行改写能对齐（`type: 'line'` 只把相邻的一条删除对一条插入配对，在
 * 「2 删 2 增」时会错配，故不用），但代价是：混有删除+插入的 block 里，某一行
 * 可能整段落在改动区间内 —— 典型是「改一行 + 顺手新增一行」时的那个新行，
 * 例如
 *
 *   -const a = 1;
 *   +const a = 2;
 *   +syntaxErrorLine();
 *
 * 里 `syntaxErrorLine();` 会被整行（只把 `;` 留给「未改动」）包成
 * `.diff-code-edit`。行底色 12% 上再叠一层 18%，视觉上就是「双层绿/红」。
 *
 * 这里保留 markEdits 的配对结果，逐行做一次 prune：一行里未被标记的可见文本
 * **不含任何实义字符（字母/数字/汉字）** 时，说明改动已经覆盖了整行，它是整行
 * 重写而不是行内微调 —— 拆掉 edit 标记只留行级底色。仍有实义字符未改动的行
 * （`const a = ` 里的前缀、`const value = ` 里的前缀等）保留子串级高亮。
 *
 * 只按「未改动文本还剩下多少实义字符」判断，不看行类型，因此纯新增/纯删除行、
 * 混块里的新行、整行重写都被同一条规则覆盖，两个 diff 视图行为一致。
 */
import { markEdits, type HunkData, type TokenizeEnhancer, type TokenPath } from 'react-diff-view';

/** 实义字符：字母、数字、汉字（其它语言的表意文字同样落在这个大类里） */
const MEANINGFUL = /[\p{L}\p{N}]/u;

/**
 * 一条 path 的可见文本。此阶段还是「行 → path 列表」的扁平结构
 * （`backToTree` 才把祖先节点折成 children），祖先语法节点只带 type，
 * 只有叶子 text 节点带 value，故按 value 拼接即可。
 */
function pathText(path: TokenPath): string {
  return path.map((node) => (typeof node.value === 'string' ? node.value : '')).join('');
}

/** 一条 path 内任一节点是 edit 标记即该段被标记（split/wrap 把标记插在 path[0]） */
function isMarkedPath(path: TokenPath): boolean {
  return path.some((node) => node.type === 'edit');
}

/** 未被 edit 标记的可见文本（真正的「未改动部分」） */
function unmarkedTextOfLine(line: TokenPath[]): string {
  return line
    .filter((path) => !isMarkedPath(path))
    .map(pathText)
    .join('');
}

/** 改动已覆盖整行（未改动部分只剩空白/标点）→ 整行重写，否则是行内微调 */
function isWholeLineRewrite(line: TokenPath[]): boolean {
  return !MEANINGFUL.test(unmarkedTextOfLine(line));
}

/** 整行重写 → 拆掉 edit 标记；行内修改 → 原样返回（保持引用不变） */
export function pruneWholeLineEdits(line: TokenPath[]): TokenPath[] {
  if (!line.some(isMarkedPath)) return line;
  if (!isWholeLineRewrite(line)) return line;
  const pruned = line
    .map((path) => (isMarkedPath(path) ? path.filter((node) => node.type !== 'edit') : path))
    .filter((path) => path.length > 0);
  return pruned.length > 0 ? pruned : line;
}

/** 逐行 prune（旧侧/新侧同样处理） */
export function pruneWholeLineEditsOfLines(lines: TokenPath[][]): TokenPath[][] {
  return lines.map(pruneWholeLineEdits);
}

/**
 * markEdits 的替代品：配对逻辑不变，仅削掉「整行重写」的编辑层，
 * 使纯新增/纯删除行与整行重写只保留行级底色，真正的行内修改仍保留编辑层高亮。
 */
export function markInlineEdits(hunks: HunkData[]): TokenizeEnhancer {
  const base = markEdits(hunks, { type: 'block' });
  return (input) => {
    const [oldLines, newLines] = base(input);
    return [pruneWholeLineEditsOfLines(oldLines), pruneWholeLineEditsOfLines(newLines)];
  };
}