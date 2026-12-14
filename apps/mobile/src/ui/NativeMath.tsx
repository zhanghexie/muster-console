import { memo, useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { LiteElement } from 'mathjax-full/js/adaptors/lite/Element.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { t } from '../i18n';
import { useMobileLocale } from './language';

const MAX_SOURCE_LENGTH = 8_192;
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const document = mathjax.document('', {
  InputJax: new TeX({ packages: ['base', 'ams'], maxBuffer: MAX_SOURCE_LENGTH, maxMacros: 1024,
    formatError: (_jax: unknown, error: Error) => { throw error; } }),
  OutputJax: new SVG({ fontCache: 'none' }),
});

function renderFormula(source: string, block: boolean): { xml: string; width: number; height: number } | undefined {
  if (source.length > MAX_SOURCE_LENGTH || !source.trim()) return undefined;
  try {
    const svg = adaptor.firstChild(document.convert(source, { display: block }));
    if (!(svg instanceof LiteElement) || adaptor.kind(svg) !== 'svg') return undefined;
    const width = Number.parseFloat(adaptor.getAttribute(svg, 'width') ?? '');
    const height = Number.parseFloat(adaptor.getAttribute(svg, 'height') ?? '');
    const xml = adaptor.outerHTML(svg).replace(/<svg style="[^"]*" /, '<svg ');
    if (xml.length > 500_000 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
    return { xml, width, height };
  } catch { return undefined; }
}

export const NativeMath = memo(function NativeMath({ source, color, block = false }: { source: string; color: string; block?: boolean }) {
  useMobileLocale();
  const expression = useMemo(() => renderFormula(source, block), [source, block]);
  const window = useWindowDimensions();
  const fallback = <Text style={[styles.source, { color }]}>{source}</Text>;
  if (!expression) return fallback;
  const em = Math.max(13, Math.min(30, 15 * window.fontScale));
  const ex = 0.442 * em;
  const capWidth = block ? 2200 : Math.min(260, window.width - 96);
  const scale = Math.min(ex, Math.max(95, capWidth) / expression.width, 450 / expression.height);
  const width = Math.ceil(expression.width * scale);
  const height = Math.ceil(expression.height * scale);
  const label = t('公式 {{source}}', { source });
  const svg = <SvgXml xml={expression.xml} width={width} height={height} color={color} fallback={fallback} />;
  // Inline views in native Text require an explicit pixel size on both axes.
  return block ? <ScrollView horizontal nestedScrollEnabled overScrollMode="never" bounces={false} style={styles.block}
    contentContainerStyle={styles.blockContent} accessibilityLabel={label}>
    {svg}
  </ScrollView> : <View style={{ width, height }} accessibilityRole="image" accessibilityLabel={label}>{svg}</View>;
});

const styles = StyleSheet.create({
  source: { fontStyle: 'italic' },
  block: { maxWidth: '100%', flexGrow: 0 },
  blockContent: { minWidth: '100%', alignItems: 'center', justifyContent: 'center', paddingVertical: 7 },
});
