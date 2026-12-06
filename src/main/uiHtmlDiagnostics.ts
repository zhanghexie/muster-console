import { html, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

// HTML permits these tags to end implicitly, depending on their surroundings.
const implicitEnd = new Set([
  'html', 'head', 'body', 'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'source', 'track', 'wbr', 'li', 'dt', 'dd', 'p', 'rt', 'rp', 'optgroup', 'option',
  'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'
]);

/** Report parser recovery against the original fragment without changing the saved HTML. */
export function uiHtmlDiagnostics(source: string): string[] {
  const warnings: string[] = [];
  const limit = 8;
  const warn = (line: number, column: number, detail: string) => {
    if (warnings.length < limit) warnings.push(`HTML 第 ${line} 行第 ${column} 列：${detail}`);
  };
  const fragment = parseFragment(source, {
    sourceCodeLocationInfo: true,
    onParseError: error => warn(error.startLine, error.startCol, error.code)
  });
  const nodes: DefaultTreeAdapterTypes.ChildNode[] = [...fragment.childNodes].reverse();
  while (nodes.length && warnings.length < limit) {
    const node = nodes.pop()!;
    if (!('tagName' in node)) continue;
    const location = node.sourceCodeLocation;
    if (node.namespaceURI === html.NS.HTML && location?.startTag && !location.endTag && !implicitEnd.has(node.tagName)) {
      warn(location.startLine, location.startCol, `<${node.tagName}> 缺少对应的结束标签`);
    }
    const children = 'content' in node ? (node as DefaultTreeAdapterTypes.Template).content.childNodes : node.childNodes;
    for (let i = children.length - 1; i >= 0; i--) nodes.push(children[i]!);
  }
  return warnings;
}
