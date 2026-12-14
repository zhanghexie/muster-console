import { useZoomViewport } from '../hooks/useZoomViewport';
import { useNextAnimationFrame } from '../hooks/useNextAnimationFrame';
import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  fitMermaidView,
  MERMAID_ZOOM_STEP,
  zoomMermaidToward
} from '../../../shared/mermaidView';
import { IconClose, IconMinus, IconPlus } from './icons';

function sizeFromSvg(svg: SVGSVGElement): { w: number; h: number } {
  const vb = svg.viewBox?.baseVal;
  const w = (vb && vb.width) || svg.clientWidth || svg.getBBox().width || 1;
  const h = (vb && vb.height) || svg.clientHeight || svg.getBBox().height || 1;
  svg.style.maxWidth = 'none';
  svg.style.width = `${w}px`;
  svg.style.height = `${h}px`;
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  return { w, h };
}

type ZoomContentProps = { onClose: () => void } & (
  | { src: string; alt?: string }
  | { mermaidSvg: string }
);

/** Both viewers share the same stage, gestures and controls. The parent owns dismissal and presence. */
export function ZoomContent(props: ZoomContentProps): React.JSX.Element {
  const { t } = useTranslation();
  const contentRef = useRef<HTMLDivElement>(null);
  const image = 'src' in props;
  const dragRef = useRef<{ px: number; py: number; x: number; y: number; content: boolean } | null>(null);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const { viewportRef, attachViewport } = useZoomViewport(setView);
  const [dragging, setDragging] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  // 首帧定位完成前隐藏舞台：初始 view 是原点，等 fit() 算好居中再显示，防左上角闪帧
  const [fitted, setFitted] = useState(false);

  const fit = useCallback(() => {
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!vp || !content) return;
    const img = image ? content.querySelector('img') : null;
    const svg = !image && content.querySelector('svg');
    const size = img ? { w: img.naturalWidth || 1, h: img.naturalHeight || 1 } : svg && sizeFromSvg(svg);
    if (!size) return;
    if (img) setNatural(size);
    const { w, h } = size;
    setView(fitMermaidView(vp.clientWidth, vp.clientHeight, w, h));
    setFitted(true);
  }, [image, viewportRef]);

  useNextAnimationFrame([image ? props.src : props.mermaidSvg, fit], () => fit());

  const zoomBtn = (dir: 1 | -1): void => {
    const vp = viewportRef.current;
    if (!vp) return;
    const factor = dir > 0 ? MERMAID_ZOOM_STEP : 1 / MERMAID_ZOOM_STEP;
    setView((cur) =>
      zoomMermaidToward(cur, cur.scale * factor, vp.clientWidth / 2, vp.clientHeight / 2)
    );
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    // img 和 svg 本身 pointer-events:none，图上点击实际命中的是舞台层 div，故按 stage 包含判定
    dragRef.current = {
      px: e.clientX,
      py: e.clientY,
      x: view.x,
      y: view.y,
      content: e.target instanceof Element && e.target.closest('.md-mermaid-stage') !== null
    };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    setView((cur) => ({
      ...cur,
      x: drag.x + (e.clientX - drag.px),
      y: drag.y + (e.clientY - drag.py)
    }));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setDragging(false);
    // 点击图片外空白关闭：未拖动（<4px）且落点不在图上（stage 内）；pointercancel 不当点击
    if (e.type === 'pointerup' && !drag.content && Math.hypot(e.clientX - drag.px, e.clientY - drag.py) < 4) {
      props.onClose();
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return (
    <>
      <div
        ref={attachViewport}
        className={`md-mermaid-viewport${dragging ? ' is-dragging' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={fit}
      >
        <div
          ref={contentRef}
          className="md-mermaid-stage"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            visibility: fitted ? undefined : 'hidden'
          }}
          {...(image
            ? { children: <img src={props.src} alt={props.alt ?? ''} onLoad={fit} draggable={false} /> }
            : { dangerouslySetInnerHTML: { __html: props.mermaidSvg } })}
        />
      </div>
      <div className="md-mermaid-toolbar" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="git-btn ghost" aria-label={t('缩小')} onClick={() => zoomBtn(-1)}>
          <IconMinus size={14} />
        </button>
        <span className="md-mermaid-zoom-label">{Math.round(view.scale * 100)}%</span>
        <button type="button" className="git-btn ghost" aria-label={t('放大')} onClick={() => zoomBtn(1)}>
          <IconPlus size={14} />
        </button>
        {natural ? (
          <span className="md-mermaid-hint">
            {natural.w}×{natural.h}
          </span>
        ) : null}
        <button type="button" className="git-btn ghost" title={t('适应窗口')} onClick={fit}>
          {t('适应')}
        </button>
        <span className="md-mermaid-hint">{t('滚轮缩放 · 拖动移动 · 点击空白或 Esc 关闭')}</span>
        <button type="button" className="git-btn ghost" aria-label={t('关闭')} onClick={props.onClose}>
          <IconClose size={14} />
        </button>
      </div>
    </>
  );
}
