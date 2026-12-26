import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import type { Definition, Nodes, PhrasingContent, Root, RootContent, Table } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { t } from '../i18n';
import { useMobileLocale } from './language';
import { remarkStripCjkEmphasisZwsp, softenCjkMarkdownEmphasis } from '../../../../src/shared/cjkMarkdownEmphasis';
import { guardInlineMathCurrency } from '../../../../src/shared/markdownMathGuard';
import { hasPreviewMarkdown, previewInlineNodes, previewSource } from '../../../../src/shared/markdownPreview';
import { NativeMath } from './NativeMath';
import { NativeMermaid } from './NativeMermaid';
import { CopyButton } from './Primitives';
import type { MobileColors } from './theme';

interface NativeMarkdownProps {
  text: string;
  colors: MobileColors;
  foreground?: string;
  renderImage?: (source: string, alt: string, title?: string) => ReactNode;
  onActions?: () => void;
}

interface RenderContext {
  colors: MobileColors;
  foreground: string;
  definitions: ReadonlyMap<string, Definition>;
  footnotes: ReadonlyMap<string, number>;
  renderImage: NativeMarkdownProps['renderImage'];
  onActions: NativeMarkdownProps['onActions'];
}

const parser = unified().use(remarkParse).use(remarkMath).use(remarkGfm).use(remarkStripCjkEmphasisZwsp).freeze();
const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const headingSizes = [22, 20, 18, 16, 15, 15];

function parse(text: string): Root | undefined {
  try {
    return parser.runSync(parser.parse(guardInlineMathCurrency(softenCjkMarkdownEmphasis(text)))) as Root;
  } catch { return undefined; }
}

function selectionText(node: Nodes): string {
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'break') return '\n';
  if (node.type === 'footnoteReference') return `[${node.label ?? node.identifier}]`;
  if (node.type === 'definition') return '';
  if ('value' in node) return node.value;
  if (!('children' in node)) return '';
  const contents = node.children.map(selectionText);
  if (node.type === 'root' || node.type === 'blockquote') return contents.filter(Boolean).join('\n\n');
  if (node.type === 'tableRow') return contents.join('\t');
  if (node.type === 'table' || node.type === 'listItem' || node.type === 'footnoteDefinition') return contents.join('\n');
  if (node.type === 'list') return contents.map((item, index) =>
    `${node.ordered ? `${(node.start ?? 1) + index}.` : '•'} ${item}`).join('\n');
  return contents.join('');
}

export function markdownSelectionText(text: string): string {
  const ast = parse(text);
  return ast ? selectionText(ast).trim() : text;
}

function openableUrl(value: string | undefined): string | undefined {
  const url = value?.trim();
  return url && /^(https?:\/\/|mailto:)[^\s\p{Cc}]+$/iu.test(url) ? url : undefined;
}

function openLink(url: string): void {
  void Linking.openURL(url).catch(() => Alert.alert(t('链接无法打开'), t('请检查链接地址后重试。')));
}

function imageRef(node: PhrasingContent, context: RenderContext) {
  if (node.type === 'image') return { source: node.url, alt: node.alt ?? '', title: node.title ?? undefined };
  if (node.type !== 'imageReference') return undefined;
  const definition = context.definitions.get(node.identifier);
  return definition && { source: definition.url, alt: node.alt ?? '', title: definition.title ?? undefined };
}

function inline(node: PhrasingContent, key: number, ctx: RenderContext): ReactNode {
  switch (node.type) {
    case 'text': return node.value;
    case 'break': return '\n';
    case 'html': return node.value;
    case 'inlineCode': return <Text key={key} style={[styles.inlineCode, { backgroundColor: ctx.colors.raised }]}>{node.value}</Text>;
    case 'inlineMath': return <NativeMath key={key} source={node.value} color={ctx.foreground} />;
    case 'footnoteReference': return <Text key={key} style={[styles.footnoteMarker, { color: ctx.colors.accent }]}>{`[${ctx.footnotes.get(node.identifier) ?? node.label}]`}</Text>;
    case 'strong': return <Text key={key} style={styles.strong}>{node.children.map((child, i) => inline(child, i, ctx))}</Text>;
    case 'emphasis': return <Text key={key} style={styles.emphasis}>{node.children.map((child, i) => inline(child, i, ctx))}</Text>;
    case 'delete': return <Text key={key} style={styles.deleted}>{node.children.map((child, i) => inline(child, i, ctx))}</Text>;
    case 'link':
    case 'linkReference': {
      const target = openableUrl(node.type === 'link' ? node.url : ctx.definitions.get(node.identifier)?.url);
      const children = node.children.map((child, i) => inline(child, i, ctx));
      return target ? <Text key={key} accessibilityRole="link" onPress={() => openLink(target)}
        style={[styles.link, { color: ctx.colors.accent }]}>{children}</Text> : <Text key={key}>{children}</Text>;
    }
    case 'image':
    case 'imageReference': return node.alt ?? '';
  }
}

function RichText({ nodes, style, ctx, heading }: {
  nodes: PhrasingContent[]; style?: StyleProp<TextStyle>; ctx: RenderContext; heading?: boolean;
}) {
  let line: ReactNode[] = [];
  const items: ReactNode[] = [];
  const flush = () => {
    if (!line.length) return;
    items.push(<Text key={items.length} accessibilityRole={heading ? 'header' : undefined}
      accessibilityActions={ctx.onActions ? [{ name: 'messageActions', label: t('消息操作') }] : undefined}
      onAccessibilityAction={ctx.onActions ? event => {
        if (event.nativeEvent.actionName === 'messageActions') ctx.onActions?.();
      } : undefined}
      style={[styles.text, { color: ctx.foreground }, style]}>{line}</Text>);
    line = [];
  };
  nodes.forEach((node, index) => {
    const image = (node.type === 'link' || node.type === 'linkReference') && node.children.length === 1 ? node.children[0]! : node;
    const reference = imageRef(image, ctx);
    if (reference && ctx.renderImage) {
      flush();
      items.push(<Fragment key={items.length}>{ctx.renderImage(reference.source, reference.alt, reference.title)}</Fragment>);
    } else line.push(inline(node, index, ctx));
  });
  flush();
  return <>{items}</>;
}

function inlineText(nodes: PhrasingContent[]): string {
  return nodes.map(node => 'value' in node ? node.value
    : 'children' in node ? inlineText(node.children) : 'alt' in node ? node.alt ?? '' : '').join('');
}

function MarkdownTable({ node, ctx }: { node: Table; ctx: RenderContext }) {
  const columns = node.children[0]?.children.length ?? 0;
  const widths = Array.from({ length: columns }, (_, column) => {
    const greatest = node.children.reduce((max, row) => {
      const cell = row.children[column];
      return Math.max(max, cell ? Array.from(inlineText(cell.children)).length : 0);
    }, 0);
    return Math.min(216, Math.max(102, greatest * 8 + 26));
  });
  return (
    <ScrollView horizontal nestedScrollEnabled overScrollMode="never" bounces={false} accessibilityLabel={t('Markdown 表格')}
      showsHorizontalScrollIndicator style={styles.scroll} keyboardShouldPersistTaps="handled">
      <View testID="markdown-table" style={[styles.table, { borderColor: ctx.colors.line }]}>
        {node.children.map((row, index) => (
          <View key={index} style={[styles.tableRow, {
            borderColor: ctx.colors.line, borderTopWidth: index > 0 ? StyleSheet.hairlineWidth : 0,
            backgroundColor: index === 0 ? ctx.colors.raised : ctx.colors.page,
          }]}>
            {widths.map((width, column) => (
              <View key={column} style={[styles.tableCell, { width, borderColor: ctx.colors.line,
                borderLeftWidth: column > 0 ? StyleSheet.hairlineWidth : 0 }]}>
                <RichText nodes={row.children[column]?.children ?? []} ctx={ctx} heading={index === 0}
                  style={{ fontWeight: index === 0 ? '700' : '400', textAlign: node.align?.[column] ?? 'left' }} />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function CodeBlock({ value, lang, colors }: { value: string; lang?: string | null; colors: MobileColors }) {
  return (
    <View testID="markdown-code" style={[styles.code, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      <View style={styles.codeActions}>
        {lang ? <Text style={[styles.codeLabel, { color: colors.muted }]}>{lang}</Text> : null}
        <CopyButton label={t('复制代码')} value={value} colors={colors} />
      </View>
      <ScrollView horizontal nestedScrollEnabled overScrollMode="never" bounces={false} keyboardShouldPersistTaps="handled" style={styles.scroll}>
        <Text style={[styles.codeText, { color: colors.text }]}>{value}</Text>
      </ScrollView>
    </View>
  );
}

function blocks(nodes: RootContent[], ctx: RenderContext): ReactNode[] {
  return nodes.map((node, key) => {
    switch (node.type) {
      case 'heading': {
        const fontSize = headingSizes[node.depth - 1];
        return <RichText key={key} nodes={node.children} ctx={ctx} heading style={[styles.strong, { fontSize, lineHeight: fontSize + 7 }]} />;
      }
      case 'paragraph': return <RichText key={key} nodes={node.children} ctx={ctx} />;
      case 'table': return <MarkdownTable key={key} node={node} ctx={ctx} />;
      case 'code': return node.lang?.toLowerCase() === 'mermaid'
        ? <NativeMermaid key={key} source={node.value} colors={ctx.colors}
            fallback={<CodeBlock value={node.value} lang="Mermaid" colors={ctx.colors} />} />
        : <CodeBlock key={key} value={node.value} lang={node.lang} colors={ctx.colors} />;
      case 'math': return <NativeMath key={key} source={node.value} color={ctx.foreground} block />;
      case 'blockquote': return <View key={key} style={[styles.quote, { borderColor: ctx.colors.line }]}>{blocks(node.children, ctx)}</View>;
      case 'list':
        return <View key={key} style={styles.list}>{node.children.map((item, index) => {
          const checked = typeof item.checked === 'boolean';
          const marker = checked ? item.checked ? '✓' : '□' : node.ordered ? `${(node.start ?? 1) + index}.` : '•';
          return <View key={index} style={styles.listItem}>
            <Text accessibilityLabel={checked ? item.checked ? t('已完成') : t('待完成') : undefined}
              style={[styles.text, styles.marker, { color: checked && item.checked ? ctx.colors.accent : ctx.foreground }]}>{marker}</Text>
            <View style={styles.itemBody}>{blocks(item.children, ctx)}</View>
          </View>;
        })}</View>;
      case 'footnoteDefinition':
        return <View key={key} style={styles.listItem}>
          <Text style={[styles.footnoteMarker, { color: ctx.colors.muted }]}>{`[${ctx.footnotes.get(node.identifier) ?? node.label}]`}</Text>
          <View style={styles.itemBody}>{blocks(node.children, ctx)}</View>
        </View>;
      case 'thematicBreak': return <View key={key} style={[styles.rule, { backgroundColor: ctx.colors.line }]} />;
      case 'html': return <Text key={key} style={[styles.text, { color: ctx.foreground }]}>{node.value}</Text>;
      case 'definition': return null;
    }
  });
}

/** Keep card text and its screen-reader label in sync. No nested tap targets. */
export function useMarkdownPreview(text: string | undefined, colors: MobileColors) {
  const locale = useMobileLocale();
  return useMemo(() => {
    const source = previewSource(text ?? '');
    const tree = hasPreviewMarkdown(source) ? parse(source) : undefined;
    if (!tree) return { label: source, content: source };
    const nodes = previewInlineNodes(tree, t('会话图片'));
    const label = nodes.map(selectionText).join('').trim();
    if (!label) return { label: source, content: source };
    const ctx: RenderContext = { colors, foreground: colors.text, definitions: new Map(), footnotes: new Map(),
      renderImage: undefined, onActions: undefined };
    return { label, content: nodes.map((node, i) => inline(node, i, ctx)) };
  }, [text, colors, locale]);
}

export const NativeMarkdown = memo(function NativeMarkdown({ text, colors, foreground = colors.text, renderImage, onActions }: NativeMarkdownProps) {
  useMobileLocale();
  const tree = useMemo(() => parse(text), [text]);
  const { definitions, footnotes } = useMemo(() => {
    const definitions = new Map<string, Definition>();
    const footnotes = new Map<string, number>();
    const collect = (items: RootContent[]) => {
      for (const item of items) {
        if (item.type === 'definition' && !definitions.has(item.identifier)) definitions.set(item.identifier, item);
        if (item.type === 'footnoteDefinition' && !footnotes.has(item.identifier)) footnotes.set(item.identifier, footnotes.size + 1);
        if (item.type === 'blockquote' || item.type === 'list' || item.type === 'listItem' || item.type === 'footnoteDefinition') collect(item.children);
      }
    };
    if (tree) collect(tree.children);
    return { definitions, footnotes };
  }, [tree]);
  if (!tree) return <Text style={[styles.text, { color: foreground }]}>{text}</Text>;
  return <View testID="native-markdown" style={styles.body}>{blocks(tree.children, { colors, foreground, definitions, footnotes, renderImage, onActions })}</View>;
});

const styles = StyleSheet.create({
  body: { gap: 8, minWidth: 0, flexShrink: 1 },
  text: { fontSize: 15, lineHeight: 23 },
  strong: { fontWeight: '700' },
  emphasis: { fontStyle: 'italic' },
  deleted: { textDecorationLine: 'line-through' },
  link: { textDecorationLine: 'underline' },
  inlineCode: { fontFamily: mono, fontSize: 13 },
  footnoteMarker: { fontSize: 12, fontWeight: '600' },
  code: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 10, paddingBottom: 10, minWidth: 0 },
  codeActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  codeLabel: { flex: 1, fontSize: 11, fontWeight: '600' },
  codeText: { fontFamily: mono, fontSize: 13, lineHeight: 20 },
  scroll: { maxWidth: '100%', flexGrow: 0 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: 'hidden' },
  tableRow: { flexDirection: 'row' },
  tableCell: { paddingHorizontal: 10, paddingVertical: 6 },
  quote: { gap: 6, paddingLeft: 11, borderLeftWidth: 2 },
  list: { gap: 3 },
  listItem: { flexDirection: 'row', gap: 7 },
  marker: { minWidth: 15, textAlign: 'right' },
  // A content-sized bubble needs the body's intrinsic width before the row wraps.
  itemBody: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 5 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
});
