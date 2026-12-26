// Include the math node types even when the host typecheck excludes the renderer.
import type {} from 'remark-math';
import type { Nodes, PhrasingContent, Root, Text } from 'mdast';

/** Skip the parser for plain labels and cap its work independently of the saved draft.
 * Even very long task descriptions only occupy the first few lines of a card. */
export function previewSource(text: string): string {
  if (text.length <= 2048) return text;
  return text.slice(0, 2048).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function hasPreviewMarkdown(text: string): boolean {
  return /[*_`~\[<$|\\]|(?:^|\n)(?: {4}\S| {0,3}(?:#{1,6}\s|[-+>=]|\d+[.)]\s))|&(?:#\d+|\w+);/.test(text);
}

const literal = (value: string): Text => ({ type: 'text', value });

/** A card is one action. Preserve emphasis and code but never put another action,
 * external media, widgets, HTML, tables or block layout inside its label. */
export function previewInlineNodes(root: Root, imageLabel: string): PhrasingContent[] {
  function join(nodes: Nodes[], separator = ''): PhrasingContent[] {
    const result: PhrasingContent[] = [];
    for (const child of nodes) {
      const content = visit(child);
      if (!content.length) continue;
      if (separator && result.length) result.push(literal(separator));
      result.push(...content);
    }
    return result;
  }

  function visit(node: Nodes): PhrasingContent[] {
    switch (node.type) {
      case 'text': return [node];
      case 'break': return [literal('\n')];
      case 'strong': case 'emphasis': case 'delete':
        return [{ type: node.type, children: join(node.children) }];
      case 'heading': return [{ type: 'strong', children: join(node.children) }];
      case 'code': case 'inlineCode': case 'math': case 'inlineMath':
        return [{ type: 'inlineCode', value: node.value }];
      case 'image': case 'imageReference': return [literal(node.alt || imageLabel)];
      case 'paragraph': case 'link': case 'linkReference': return join(node.children);
      case 'blockquote': return [literal('│ '), ...join(node.children, '\n')];
      case 'list': return node.children.flatMap((item, i) => {
        const marker = item.checked != null ? (item.checked ? '☑' : '☐')
          : node.ordered ? `${(node.start ?? 1) + i}.` : '•';
        return [literal((i ? '\n' : '') + marker + ' '), ...join(item.children, '\n')];
      });
      case 'tableRow': return join(node.children, ' · ');
      case 'tableCell': return join(node.children);
      case 'table': return join(node.children, '\n');
      case 'thematicBreak': return [literal('—')];
      case 'footnoteReference': return [literal(`[${node.label ?? node.identifier}]`)];
      default: return [];
    }
  }
  return join(root.children, '\n');
}
