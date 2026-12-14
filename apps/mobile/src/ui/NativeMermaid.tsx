import { memo, useMemo, useState, type ReactElement } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { render } from 'pele';
import { SvgCss } from 'react-native-svg/css';
import { t } from '../i18n';
import { useMobileLocale } from './language';
import type { MobileColors } from './theme';

const FONT_SIZE = 15;

function inlineTheme(svg: string, colors: MobileColors): string {
  const variables = new Map(Object.entries({
    '--pele-bg': colors.page, '--pele-fg': colors.text, '--pele-muted': colors.muted,
    '--pele-line': colors.secondary, '--pele-surface': colors.raised, '--pele-surface-alt': colors.tint,
    '--pele-border': colors.line, '--pele-accent': colors.accent, '--pele-radius': '5',
    '--pele-font': 'sans-serif', '--pele-font-mono': 'monospace', '--pele-title-weight': 'bold',
  }));
  const root = svg.match(/^<svg\b([^>]*)>/i)?.[1];
  const style = root?.match(/\sstyle="([^"]*)"/)?.[1] ?? '';
  for (const item of style.split(';')) {
    const declaration = item.match(/^(--[\w-]+):\s*(.+)$/);
    if (declaration) variables.set(declaration[1], declaration[2]);
  }
  // Apply the theme before passing the XML to native SVG. Its CSS parser has
  // no DOM custom-property inheritance. Read aliases only from Pele's root.
  const resolve = (input: string, depth = 0): string => {
    if (depth >= 8) return input;
    const marker = /var\(\s*(--[\w-]+)\s*/g;
    let output = '';
    let position = 0;
    for (let match = marker.exec(input); match; match = marker.exec(input)) {
      let end = marker.lastIndex;
      let nesting = 1;
      while (end < input.length && nesting) {
        if (input[end] === '(') nesting++;
        if (input[end] === ')') nesting--;
        end++;
      }
      if (nesting) break;
      const fallback = input.slice(marker.lastIndex, end - 1).replace(/^,\s*/, '').trim();
      output += input.slice(position, match.index) + resolve(variables.get(match[1]) ?? (fallback || 'inherit'), depth + 1);
      position = end;
      marker.lastIndex = end;
    }
    return output + input.slice(position);
  };
  const nativeRoot = (root ?? '').replace(/\sstyle="[^"]*"/, '');
  const body = root === undefined ? svg : svg.slice(root.length + 5);
  return resolve(`<svg${nativeRoot} font-size="${FONT_SIZE}" font-family="sans-serif">${body}`);
}

export function renderNativeMermaid(source: string, colors: MobileColors): { xml: string; width: number; height: number } | undefined {
  try {
    const picture = render(source, {
      fontFamily: 'sans-serif', fontSize: FONT_SIZE, links: false, images: false,
      limit: 26_000, outputLimit: 650_000, maxEdges: 240, padding: 10,
    });
    if (!Number.isFinite(picture.width) || !Number.isFinite(picture.height) || picture.width <= 0 || picture.height <= 0) return undefined;
    return { xml: inlineTheme(picture.svg, colors), width: picture.width, height: picture.height };
  } catch { return undefined; }
}

export const NativeMermaid = memo(function NativeMermaid({ source, colors, fallback }: { source: string; colors: MobileColors; fallback?: ReactElement }) {
  useMobileLocale();
  const picture = useMemo(() => renderNativeMermaid(source, colors), [source, colors]);
  const [measured, setMeasured] = useState(0);
  const { width } = useWindowDimensions();
  if (!picture) return <>{fallback}</>;
  const viewport = measured || Math.max(100, width - 96);
  // Keep wide diagrams legible on narrow devices and allow a horizontal swipe
  // to inspect the rest. The hard geometry cap also bounds native SVG memory.
  const fit = Math.max(0.75, (viewport - 12) / picture.width);
  const scale = Math.min(1, fit, 2400 / picture.width, 1800 / picture.height);
  return (
    <View style={[styles.frame, { borderColor: colors.line, backgroundColor: colors.page }]}
      onLayout={event => setMeasured(event.nativeEvent.layout.width)}>
      <ScrollView testID="markdown-mermaid" horizontal nestedScrollEnabled overScrollMode="never" bounces={false} showsHorizontalScrollIndicator
        accessibilityLabel={t('Mermaid 图表')} keyboardShouldPersistTaps="handled" style={styles.scroll}
        contentContainerStyle={styles.content}>
        <SvgCss xml={picture.xml} width={Math.ceil(picture.width * scale)} height={Math.ceil(picture.height * scale)} fallback={fallback} />
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, minWidth: 0, overflow: 'hidden' },
  scroll: { maxWidth: '100%', flexGrow: 0 },
  content: { padding: 6, minWidth: '100%', justifyContent: 'center' },
});
