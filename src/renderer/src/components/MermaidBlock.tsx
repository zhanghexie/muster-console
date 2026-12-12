import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useTimeoutAfter } from '../hooks/useTimeoutAfter';
import { ZoomContent } from './ZoomContent';
import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { contrastMermaidLabels, normalizeMermaidSvg } from '../../../shared/mermaidView';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';

interface Props {
  source: string;
}

let peleLoad: Promise<typeof import('pele')> | null = null;
// Keep successful, ID-free diagrams across transcript remounts. Bound both entries and
// string storage; font environments are weakly held and readiness changes the key.
const svgCaches = new WeakMap<object, Map<string, string>>();
const readyFonts = new WeakSet<object>();
const noFonts = {};
function diagramCache(): Map<string, string> {
  const environment = document.fonts || noFonts;
  let cache = svgCaches.get(environment);
  if (!cache) { cache = new Map(); svgCaches.set(environment, cache); }
  return cache;
}
function diagramKey(source: string, fontFamily: string): string {
  const fonts = document.fonts;
  const ready = !fonts || (fonts.status ? fonts.status === 'loaded' : readyFonts.has(fonts));
  return JSON.stringify([source, fontFamily, ready]);
}
function cacheDiagram(key: string, svg: string): void {
  // Never reuse DOM IDs across independent diagrams (data-id is merely metadata).
  if (/\sid\s*=/i.test(svg) || key.length + svg.length > 2_000_000) return;
  const cache = diagramCache();
  cache.delete(key);
  cache.set(key, svg);
  let size = Array.from(cache, ([k, value]) => k.length + value.length).reduce((a, b) => a + b, 0);
  while (cache.size > 32 || size > 2_000_000) {
    const oldest = cache.keys().next().value!;
    size -= oldest.length + cache.get(oldest)!.length;
    cache.delete(oldest);
  }
}

function loadPele(): Promise<typeof import('pele')> {
  if (!peleLoad) peleLoad = import('pele');
  return peleLoad;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

async function renderPeleSvg(source: string, fontFamily: string, key: string): Promise<string> {
  const pele = await loadPele();
  // pele 同步渲染、无临时 DOM；主题色经 SVG 内联 var(--pele-*) 引用容器映射（见 markdown.css），切主题无需重渲。
  // contrastMermaidLabels：源码 classDef 字面浅色填充配对比文字色（深色主题浅底浅字不可读）。
  // normalizeMermaidSvg 剥掉 pele 内联的 max-width/height，交给 .md-mermaid / 全屏 stage 的 CSS 管尺寸。
  const { svg } = pele.render(source, { fontFamily });
  const normalized = normalizeMermaidSvg(contrastMermaidLabels(svg));
  cacheDiagram(key, normalized);
  return normalized;
}

function MermaidLightbox({ svg, onClose }: { svg: string; onClose: () => void }): React.JSX.Element {
  const { t } = useTranslation();
  useOverlayDismiss(true, onClose);
  return createPortal(
    <div className="md-mermaid-overlay backdrop-blur-overlay" role="dialog" aria-modal="true" aria-label={t('mermaid 图查看')}>
      <ZoomContent mermaidSvg={svg} onClose={onClose} />
    </div>,
    document.body
  );
}

/**
 * mermaid 围栏（pele 渲染）：懒加载 pele、同步 render、160ms 流式防抖，
 * 半成品解析失败回退源码；主题色走 CSS 变量（--pele-* 映射），仅字体就绪后重渲一次。
 * 点击预览弹出可缩放查看器。
 */
export function MermaidBlock({ source }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fonts = useAsyncQuery([], async () => {
    const environment = document.fonts;
    await environment?.ready;
    if (environment) readyFonts.add(environment);
    return true;
  });
  const trimmed = source.trim();
  const fontFamily = cssVar('--font-sans') || 'sans-serif';
  const key = diagramKey(trimmed, fontFamily);
  const cached = diagramCache().get(key);
  const next = useMemo(() => ({ source: trimmed, fontsReady: fonts.data === true }), [trimmed, fonts.data]);
  const [requested, setRequested] = useState<typeof next | null>(null);
  if (!trimmed && requested) setRequested(null);
  useTimeoutAfter(trimmed && !cached ? 160 : null, () => setRequested(next), next);

  const rendered = useAsyncQuery(!cached && requested === next ? [requested, key] : null, () => renderPeleSvg(next.source, fontFamily, key));
  const failed = !!trimmed && requested !== null && Boolean(rendered.error);
  const svg = cached || (trimmed && requested && !failed ? rendered.data : null);

  if (svg) {
    return (
      <>
        <div
          className="md-mermaid is-openable"
          role="button"
          tabIndex={0}
          aria-label={t('点击放大 mermaid 图')}
          title={t('点击放大')}
          onClick={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setOpen(true);
            }
          }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        {open ? <MermaidLightbox svg={svg} onClose={() => setOpen(false)} /> : null}
      </>
    );
  }

  return (
    <pre
      className={failed ? 'md-mermaid-fallback is-error' : 'md-mermaid-fallback'}
      title={failed ? t('图表语法尚未完整或无法解析') : undefined}
    >
      <code className="language-mermaid">{source}</code>
    </pre>
  );
}
