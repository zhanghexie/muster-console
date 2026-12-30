import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasFork, EdgeView } from './useCanvasViews';

type Branch = EdgeView & { fork: CanvasFork };

/** 圆点回到原会话的分叉消息，时间和线段仍由画布的 data-fc-edge 处理选中与编辑。 */
export function CanvasForkTimeline({ edges, selected, selectedNodes, zoom, onLocate }: {
  edges: EdgeView[];
  selected: ReadonlySet<string>;
  selectedNodes: ReadonlySet<string>;
  zoom: number;
  onLocate: (sourceId: string, childId: string) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState<string | null>(null);
  // 焦点按分叉时间前进，同一时刻沿用保存顺序。
  const branches = useMemo(() => edges.filter((edge): edge is Branch => !!edge.fork)
    .sort((a, b) => a.fork.at - b.fork.at), [edges]);
  if (!branches.length) return null;
  const hitProps = ({ e, fork }: Branch) => ({
    'data-fc-edge': e.id,
    title: fork.detail,
    onPointerEnter: () => setHovered(e.id),
    onPointerLeave: () => setHovered(null)
  });
  return <g className="fc-fork-timeline" style={{ '--fc-fork-scale': branches[0].fork.scale } as React.CSSProperties}>
    {/* 保留整条线的宽热区。弧线贴着主线分出时，主线正中的点击优先归主线，圆点和时刻始终优先。 */}
    <g aria-hidden>
      {branches.map(({ e, fork }) => fork.rail &&
        <path key={e.id} className="fc-fork-rail" d={fork.rail} />)}
      {branches.map(edge => <path key={edge.e.id} className="fc-edge-hit"
        d={`${edge.fork.lead} ${edge.path}`} {...hitProps(edge)} />)}
      {branches.map(edge => <path key={edge.e.id} className="fc-edge-hit fc-fork-lead"
        d={edge.fork.lead} {...hitProps(edge)} />)}
    </g>
    {branches.map(({ e, path, an, angle, fork, aName, bName }) => {
      const { dot, time, stamp, detail, scale } = fork;
      const jump = () => onLocate(e.from, e.to);
      const state = [
        'fc-fork-event',
        selected.has(e.id) && 'is-selected',
        selectedNodes.size === 1 && selectedNodes.has(e.to) && 'is-targeted',
        hovered === e.id && 'is-hovered'
      ].filter(Boolean).join(' ');
      return <g key={e.id} className={state} data-fc-edge={e.id} role="group" aria-label={detail}>
        <path className="fc-edge" d={path} />
        <path className="fc-arrow" d="M 0 0 L -7 -4 L -7 4 Z"
          transform={`translate(${an.b.x} ${an.b.y}) rotate(${angle}) scale(${1 / zoom})`} />
        <g className="fc-fork-jump" role="button" tabIndex={0}
          aria-label={t('回到「{{source}}」中分叉出「{{child}}」的消息', { source: aName, child: bName })} aria-description={detail}
          {...{ title: `${detail}\n${t('点击跳转到原会话的分叉消息')}` }}
          onClick={jump}
          onDoubleClick={event => event.stopPropagation()}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.stopPropagation();
            event.preventDefault();
            if (event.key === 'Enter' && !event.repeat) jump();
          }}
          onKeyUp={event => {
            if (event.key === ' ') jump();
          }}>
          <circle className="fc-fork-hit" cx={dot.x} cy={dot.y} r={Math.min(12 / zoom, fork.step / 2)} />
          <circle className="fc-fork-dot" cx={dot.x} cy={dot.y} r={Math.min(4.5 * scale, fork.step / 3)} />
        </g>
        {stamp && <text className="fc-fork-stamp" dominantBaseline="central" {...{ title: detail }}
          transform={`translate(${stamp.center.x} ${stamp.center.y}) scale(${scale})`}>
          {stamp.day && !stamp.stacked && <tspan className="fc-fork-date">{stamp.day}</tspan>}
          <tspan className="fc-fork-time" dx={stamp.day && !stamp.stacked ? 6 : 0}
            y={stamp.day && stamp.stacked ? -7 : undefined}>{time}</tspan>
          {stamp.day && stamp.stacked && <tspan className="fc-fork-date" x={0} y={7}>{stamp.day}</tspan>}
        </text>}
      </g>;
    })}
  </g>;
}
