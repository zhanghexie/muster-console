import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SPLIT_RATIO_MAX, SPLIT_RATIO_MIN } from '../../../shared/workspaceUiPersist';

export type SplitAxis = 'row' | 'column';

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function clampRatio(n: number): number {
  return clamp(n, SPLIT_RATIO_MIN, SPLIT_RATIO_MAX);
}

/** 落盘前去掉 0.4+0.02 这类二进制尘，避免 workspace.json 写出 0.42000000000000004 */
function snapRatio(n: number): number {
  return Math.round(clampRatio(n) * 10000) / 10000;
}

/**
 * 两栏可拖分割。拖动跟手；松手 / 键盘微调后才 `onRatioCommit`（调用方再 patch）。
 * `primaryRatio`：第一子节点占比；`axis=row` 为左右，`column` 为上下。
 */
export function SplitPane({
  axis,
  defaultPrimaryRatio,
  primaryRatio: primaryRatioProp,
  onRatioCommit,
  minPrimary,
  minSecondary,
  dividerSize = 6,
  overlayDivider = false,
  className,
  reverse,
  children,
  'aria-label': ariaLabel
}: {
  axis: SplitAxis;
  /** 0–1，默认第一栏占比 */
  defaultPrimaryRatio: number;
  /** 受控：外部持久化值；拖动中用本地态，外部变更（切工作区）时同步 */
  primaryRatio?: number;
  /** 松手或键盘提交，供落盘。拖动过程不调用 */
  onRatioCommit?: (ratio: number) => void;
  minPrimary: number;
  minSecondary: number;
  /** 手柄命中宽度（上下分栏为高度）。 */
  dividerSize?: number;
  /** 左右分栏的手柄可以跨在接缝上，不占两侧内容宽度。 */
  overlayDivider?: boolean;
  className?: string;
  /** 视觉上把主栏换到次栏另一侧（如右栏面板让内容靠屏幕内侧、列表贴外缘） */
  reverse?: boolean;
  /** 恰好两个子节点：主栏 / 次栏 */
  children: React.ReactNode;
  'aria-label'?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const panes = React.Children.toArray(children);
  const primary = panes[0] ?? null;
  const secondary = panes[1] ?? null;
  const [primaryRatio, setPrimaryRatio] = useState(() =>
    clampRatio(primaryRatioProp ?? defaultPrimaryRatio)
  );
  const [hot, setHot] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [axisLength, setAxisLength] = useState(0);
  const grabOffset = useRef<number | null>(null);
  const ratioRef = useRef(primaryRatio);
  ratioRef.current = primaryRatio;
  const onRatioCommitRef = useRef(onRatioCommit);
  onRatioCommitRef.current = onRatioCommit;
  const overlay = axis === 'row' && overlayDivider;
  const dividerGap = overlay ? 0 : dividerSize;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      const rect = body.getBoundingClientRect();
      setAxisLength(axis === 'row' ? rect.width : rect.height);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [axis]);

  const [previousRatio, setPreviousRatio] = useState(primaryRatioProp);
  if (!Object.is(previousRatio, primaryRatioProp)) {
    setPreviousRatio(primaryRatioProp);
    if (!hot && primaryRatioProp != null) setPrimaryRatio(clampRatio(primaryRatioProp));
  }

  const applyFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = bodyRef.current;
      if (!el || grabOffset.current === null) return;
      const rect = el.getBoundingClientRect();
      const row = axis === 'row';
      const usable = (row ? rect.width : rect.height) - dividerGap;
      if (usable <= minPrimary + minSecondary) return;
      const seamX = clientX - grabOffset.current;
      // 左右分栏从接缝中心算起，主栏从哪侧起就量到哪侧边缘。
      const raw = row ? (reverse ? rect.right - seamX : seamX - rect.left) - dividerGap / 2 : clientY - rect.top;
      setPrimaryRatio(clampRatio(clamp(raw, minPrimary, usable - minSecondary) / usable));
    },
    [axis, dividerGap, minPrimary, minSecondary, reverse]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      grabOffset.current = 0;
      if (axis === 'row') {
        const { left, width } = e.currentTarget.getBoundingClientRect();
        grabOffset.current = e.clientX - (left + width / 2);
      }
      setHot(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      if (axis === 'column') applyFromPointer(e.clientX, e.clientY);
    },
    [applyFromPointer, axis]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      applyFromPointer(e.clientX, e.clientY);
    },
    [applyFromPointer]
  );

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (grabOffset.current === null) return;
    grabOffset.current = null;
    setHot(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    onRatioCommitRef.current?.(snapRatio(ratioRef.current));
  }, []);

  // 键盘可调：方向键 ±2%，Home/End 到端点（separator 角色的标准交互）
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = 0.02;
      const isRow = axis === 'row';
      let delta = 0;
      // reverse 时主栏在右：向左调 = 主栏变宽
      if (isRow && e.key === 'ArrowLeft') delta = reverse ? step : -step;
      else if (isRow && e.key === 'ArrowRight') delta = reverse ? -step : step;
      else if (!isRow && e.key === 'ArrowUp') delta = -step;
      else if (!isRow && e.key === 'ArrowDown') delta = step;
      else if (e.key === 'Home') {
        e.preventDefault();
        setPrimaryRatio(SPLIT_RATIO_MIN);
        onRatioCommitRef.current?.(snapRatio(SPLIT_RATIO_MIN));
        return;
      } else if (e.key === 'End') {
        e.preventDefault();
        setPrimaryRatio(SPLIT_RATIO_MAX);
        onRatioCommitRef.current?.(snapRatio(SPLIT_RATIO_MAX));
        return;
      } else return;
      e.preventDefault();
      setPrimaryRatio((r) => {
        const next = snapRatio(r + delta);
        onRatioCommitRef.current?.(next);
        return next;
      });
    },
    [axis, reverse]
  );

  const usable = Math.max(0, axisLength - dividerGap);
  // A narrow host cannot satisfy both pixel minima. Fit proportionally, while
  // retaining the user's saved ratio for when the host grows again.
  const minimumTotal = minPrimary + minSecondary;
  const minimumScale = usable > 0 && minimumTotal > 0 ? Math.min(1, usable / minimumTotal) : 1;
  const primaryMinimum = minPrimary * minimumScale;
  const secondaryMinimum = minSecondary * minimumScale;
  const displayedRatio = usable > 0
    ? clamp(primaryRatio, primaryMinimum / usable, 1 - secondaryMinimum / usable)
    : primaryRatio;
  const minKey = axis === 'row' ? 'minWidth' : 'minHeight';

  return (
    <div
      ref={bodyRef}
      className={`split-pane split-pane-${axis}${reverse ? ' is-reversed' : ''}${overlay ? ' is-divider-overlay' : ''}${className ? ` ${className}` : ''}`}
      style={{ '--split-pane-divider-size': `${dividerSize}px` } as React.CSSProperties}
    >
      <div
        className="split-pane-panel split-pane-primary"
        style={{ flex: `1 1 calc((100% - ${dividerGap}px) * ${displayedRatio})`, [minKey]: primaryMinimum }}
      >
        {primary}
      </div>
      <div
        className={`split-pane-handle split-pane-handle-${axis}${hot ? ' is-hot' : ''}`}
        role="separator"
        tabIndex={0}
        aria-orientation={axis === 'row' ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(displayedRatio * 100)}
        aria-label={ariaLabel ?? t('拖动调整面板大小')}
        title={t('拖动调整大小（方向键微调）')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div className={`split-pane-handle-line${axis === 'row' ? ' resize-divider-line' : ''}`} />
      </div>
      <div
        className="split-pane-panel split-pane-secondary"
        style={{ flex: `0 0 calc((100% - ${dividerGap}px) * ${1 - displayedRatio})`, [minKey]: secondaryMinimum }}
      >
        {secondary}
      </div>
    </div>
  );
}
