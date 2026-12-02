import React, { useCallback, useId, useRef, useState } from 'react';
import { useDomEvent } from '../hooks/useDomEvent';
import './WorkflowGraphCanvas.css';
import { t } from '../../../shared/i18n';
import type { WorkflowDefinitionTopology } from '../../../shared/workflow';
import { graphPredicateMatches, isGraphNodeTerminal, type WorkflowGraphSnapshot, type WorkflowGraphEdge } from '../../../shared/workflowGraph';

// Margins keep spare pan room even when the whole graph fits the viewport.
const PAN_MARGIN = 96;

export function graphNodeStatus(status: string, nodeType?: string): string {
  if (status === 'waiting-input' && nodeType === 'decision') return t('等调度判断');
  switch (status) {
    case 'pending': return t('待执行'); case 'running': return t('运行中'); case 'waiting-input': return t('待你答复');
    case 'blocked': return t('已阻塞'); case 'succeeded': return t('已完成'); case 'failed': return t('失败');
    case 'cancelled': return t('已取消'); case 'skipped': return t('已跳过'); case 'paused': return t('已暂停'); default: return status;
  }
}
export function graphNodeType(type: string): string {
  switch (type) {
    case 'agent': return t('智能体'); case 'condition': return t('条件'); case 'join': return t('汇合');
    case 'approval': return t('审批'); case 'expansion': return t('动态扩展'); case 'repeat': return t('有界循环');
    case 'command': return t('执行命令'); case 'tool': return t('调用工具'); case 'read': return t('读取文件');
    case 'glob': return t('查找文件'); case 'wait': return t('等待事件'); case 'workflow': return t('子工作流');
    case 'decision': return t('调度决策'); default: return type;
  }
}

export function graphEdgeState(graph: WorkflowGraphSnapshot, edge: WorkflowGraphEdge): string {
  const source = graph.nodes[edge.from];
  if (!source || !isGraphNodeTerminal(source.status)) return 'pending';
  if (source.status === 'skipped' || source.status === 'cancelled') return 'skipped';
  const outcome = edge.when ?? 'success';
  if (outcome !== 'always' && (outcome === 'success') !== (source.status === 'succeeded')) return 'skipped';
  return edge.condition && !graphPredicateMatches(source.output, edge.condition) ? 'skipped' : 'selected';
}

/** Stable dependency ranks; appending a dynamic branch never reorders existing siblings. */
export function graphLayout(graph: { definition: Pick<WorkflowDefinitionTopology, 'nodes' | 'edges'> }) {
  const ranks = new Map<string, number>();
  const visit = (id: string, seen = new Set<string>()): number => {
    if (ranks.has(id)) return ranks.get(id)!;
    if (seen.has(id)) return 0;
    const next = new Set(seen).add(id);
    const parents = graph.definition.edges.filter(edge => edge.to === id);
    const rank = parents.length ? Math.max(...parents.map(edge => visit(edge.from, next) + 1)) : 0;
    ranks.set(id, rank); return rank;
  };
  const rows = new Map<number, number>();
  return graph.definition.nodes.map(node => {
    const rank = visit(node.id), row = rows.get(rank) ?? 0; rows.set(rank, row + 1);
    return { node, x: 24 + rank * 248, y: 28 + row * 124 };
  });
}

type CanvasSource = { graph: WorkflowGraphSnapshot; topology?: never; configurationId?: never }
  | { graph?: never; topology: WorkflowDefinitionTopology; configurationId: string };

export function WorkflowGraphCanvas({ graph, topology, configurationId, selectedId, onSelect, onNavigate, workerSessions,
  onOpenSession, sessionClickScope, zoom, onZoom, initialScroll, onScroll, children }: CanvasSource & {
  selectedId: string; onSelect: (id: string) => void;
  onNavigate?: (id: string) => void;
  workerSessions?: ReadonlyMap<string, string>;
  onOpenSession?: (sessionId: string) => void;
  sessionClickScope?: React.RefObject<HTMLElement>;
  zoom: number; onZoom: (zoom: number) => void; initialScroll?: { left: number; top: number };
  onScroll?: (left: number, top: number) => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  const marker = useId().replace(/:/g, '');
  const definition = graph?.definition ?? topology!;
  const title = topology ? t('工作流结构') : t('执行地图');
  const roles = new Map(definition.roles?.map(role => [role.id, role.name]));
  const baseline = useRef(new Set(definition.nodes.map(node => node.id)));
  const newIds = new Set(graph ? definition.nodes.filter(node => !baseline.current.has(node.id) || (graph.nodes[node.id]?.expansionDepth ?? 0) > 0).map(node => node.id) : []);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState({ index: 0, selectedId });
  const pendingLocate = useRef<string | null>(null);
  const viewport = useRef<HTMLDivElement | null>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const pendingZoom = useRef<{ zoom: number; left: number; top: number } | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const firstWorkerClick = useRef<{ nodeId: string; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const initial = useRef(initialScroll);
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewport.current = element;
    setViewportElement(element);
    if (element) {
      element.scrollLeft = PAN_MARGIN + (initial.current?.left ?? 0);
      element.scrollTop = PAN_MARGIN + (initial.current?.top ?? 0);
    }
  }, []);
  useDomEvent(viewportElement, 'wheel', event => {
    if (!viewportElement || !event.deltaY) return;
    firstWorkerClick.current = null;
    event.preventDefault();
    const current = pendingZoom.current ?? { zoom, left: viewportElement.scrollLeft - PAN_MARGIN, top: viewportElement.scrollTop - PAN_MARGIN };
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportElement.clientHeight : 1);
    const next = Math.max(.25, Math.min(1.5, current.zoom * Math.exp(-Math.max(-100, Math.min(100, delta)) * .002)));
    if (next === current.zoom) return;
    const bounds = viewportElement.getBoundingClientRect();
    const x = event.clientX - bounds.left - viewportElement.clientLeft;
    const y = event.clientY - bounds.top - viewportElement.clientTop;
    pendingZoom.current = { zoom: next, left: (current.left + x) * next / current.zoom - x, top: (current.top + y) * next / current.zoom - y };
    onZoom(next);
  }, { passive: false });
  const sessionClickTarget = onOpenSession ? document : null;
  useDomEvent(sessionClickTarget, 'pointermove', event => {
    const first = firstWorkerClick.current;
    if (first && Math.hypot(event.clientX - first.x, event.clientY - first.y) > 4) firstWorkerClick.current = null;
  }, true);
  useDomEvent(sessionClickTarget, 'click', event => {
    const first = firstWorkerClick.current;
    firstWorkerClick.current = null;
    if (!first || event.detail !== 2 || Math.hypot(event.clientX - first.x, event.clientY - first.y) > 4) return;
    const scope = sessionClickScope?.current ?? viewport.current?.parentElement;
    if (!(event.target instanceof Node) || !scope?.contains(event.target)) return;
    const sessionId = workerSessions?.get(first.nodeId);
    if (sessionId && onOpenSession) {
      // The same double-click can land on the inspector after its first click opens it.
      event.preventDefault();
      event.stopPropagation();
      onOpenSession(sessionId);
    }
  }, true);
  const endPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    suppressClick.current = drag.current.moved;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const fullLayout = graphLayout({ definition });
  const groups = new Map<string, typeof fullLayout>();
  if (graph) for (const item of fullLayout) if (item.node.groupId) groups.set(item.node.groupId, [...groups.get(item.node.groupId) ?? [], item]);
  const collapsed = new Map([...groups].filter(([id, members]) => groupOverrides[id] ?? members.length >= 4));
  const representatives = new Map<string, string>();
  for (const members of collapsed.values()) for (const item of members) representatives.set(item.node.id, members[0].node.id);
  const visible = fullLayout.filter(item => !representatives.has(item.node.id) || representatives.get(item.node.id) === item.node.id);
  const visibleSelected = representatives.get(selectedId) ?? selectedId;
  const selectedIndex = Math.max(0, visible.findIndex(item => item.node.id === visibleSelected));
  const pageCount = Math.max(1, Math.ceil(visible.length / 80));
  const pageIndex = Math.min(pageCount - 1, page.selectedId === selectedId ? page.index : Math.floor(selectedIndex / 80));
  const layout = visible.slice(pageIndex * 80, (pageIndex + 1) * 80);
  const positions = new Map(layout.map(item => [item.node.id, item]));
  const width = Math.max(480, ...layout.map(item => item.x + 224)), height = Math.max(240, ...layout.map(item => item.y + 112));
  const focusNode = (id: string) => {
    (onNavigate ?? onSelect)(id);
    const element = [...viewport.current?.querySelectorAll<HTMLElement>('[data-node-id]') ?? []].find(item => item.dataset.nodeId === id);
    element?.focus(); element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  const switchPage = (index: number) => {
    const id = visible[index * 80].node.id;
    pendingLocate.current = id; (onNavigate ?? onSelect)(id); setPage({ index, selectedId: id });
  };
  return <section className={`workflow-graph-map${topology ? ' workflow-definition-topology' : ''}`} aria-label={title}>
    <div className="workflow-graph-toolbar">
      <h3>{title}</h3>
      {pageCount > 1 && <><button type="button" className="bg-btn ghost" disabled={pageIndex === 0} onClick={() => switchPage(pageIndex - 1)}>{t('上一组节点')}</button><span>{pageIndex + 1} / {pageCount}</span><button type="button" className="bg-btn ghost" disabled={pageIndex + 1 === pageCount} onClick={() => switchPage(pageIndex + 1)}>{t('下一组节点')}</button></>}
      <button type="button" className="bg-btn ghost" onClick={() => {
        if (!viewport.current) return;
        onZoom(Math.max(.25, Math.min(1, Math.floor(viewport.current.clientWidth / width * 100) / 100)));
        viewport.current.scrollLeft = PAN_MARGIN;
        viewport.current.scrollTop = PAN_MARGIN;
      }}>{t('适配图宽')}</button>
      <button className="bg-btn ghost" type="button" aria-label={t('缩小')} disabled={zoom <= .25} onClick={() => onZoom(Math.max(.25, zoom - .1))}>−</button>
      <button className="bg-btn ghost" type="button" aria-label={t('重置缩放')} onClick={() => onZoom(1)}>{Math.round(zoom * 100)}%</button>
      <button className="bg-btn ghost" type="button" aria-label={t('放大')} disabled={zoom >= 1.5} onClick={() => onZoom(Math.min(1.5, zoom + .1))}>+</button>
      {newIds.size > 0 && <button type="button" className="bg-btn ghost" onClick={() => {
        const newest = [...newIds].at(-1)!;
        const groupId = definition.nodes.find(node => node.id === newest)?.groupId;
        if (groupId) setGroupOverrides(current => ({ ...current, [groupId]: false }));
        pendingLocate.current = newest; onSelect(newest); setPage({ index: 0, selectedId: '' });
      }}>{t('定位新增')} ({newIds.size})</button>}
    </div>
    {pageCount > 1 && <p className="workflow-run-muted">{topology ? t('仅显示本页节点与内部连线') : t('仅显示本页节点与内部连线；跨页依赖见节点详情')}</p>}
    {graph && groups.size > 0 && <div className="workflow-graph-groups" aria-label={t('分组')}>
      {[...groups].map(([id, members]) => <button type="button" className="bg-btn ghost" key={id} aria-expanded={!collapsed.has(id)} onClick={() => setGroupOverrides(current => ({ ...current, [id]: !collapsed.has(id) }))}>
        {id} · {members.length} · {([...new Set(members.map(item => graph.nodes[item.node.id]?.status ?? 'pending'))]).map(status => `${graphNodeStatus(status)} ${members.filter(item => (graph.nodes[item.node.id]?.status ?? 'pending') === status).length}`).join(' / ')}
      </button>)}
    </div>}
    <div className="workflow-graph-viewport-frame">
    <div className={`workflow-graph-viewport${panning ? ' is-panning' : ''}`} ref={attachViewport}
      onPointerDown={event => {
        suppressClick.current = false;
        if (drag.current) return;
        if (event.button !== 1 && (event.button !== 0 || (event.target as Element).closest('button, a, input, textarea, select, [contenteditable="true"]'))) return;
        if (event.pointerType === 'touch') return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - bounds.left - event.currentTarget.clientLeft;
        const y = event.clientY - bounds.top - event.currentTarget.clientTop;
        if (event.currentTarget.clientWidth > 0 && (x < 0 || y < 0 || x >= event.currentTarget.clientWidth || y >= event.currentTarget.clientHeight)) return;
        event.preventDefault();
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop, moved: false };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const dx = event.clientX - current.x, dy = event.clientY - current.y;
        if (!current.moved && Math.hypot(dx, dy) < 4) return;
        current.moved = true;
        setPanning(true);
        event.currentTarget.scrollLeft = current.left - dx;
        event.currentTarget.scrollTop = current.top - dy;
      }}
      onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}
      onClickCapture={event => { if (suppressClick.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; } }}
      onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}
      onScroll={event => onScroll?.(event.currentTarget.scrollLeft - PAN_MARGIN, event.currentTarget.scrollTop - PAN_MARGIN)}>
      <div className="workflow-graph-scaled" ref={element => {
        const pending = pendingZoom.current;
        if (!element || !viewport.current || !pending || pending.zoom !== zoom) return;
        viewport.current.scrollLeft = pending.left + PAN_MARGIN;
        viewport.current.scrollTop = pending.top + PAN_MARGIN;
        pendingZoom.current = null;
      }} style={{
        width: `max(calc(100% + ${2 * PAN_MARGIN}px), ${width * zoom + 2 * PAN_MARGIN}px)`,
        height: `max(calc(100% + ${2 * PAN_MARGIN}px), ${height * zoom + 2 * PAN_MARGIN}px)`
      }}>
        <div className="workflow-graph-plane" style={{ width, height, left: PAN_MARGIN, top: PAN_MARGIN, transform: `scale(${zoom})` }}>
          <svg className="workflow-graph-edges" width={width} height={height} aria-hidden="true">
            <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>
            {definition.edges.map((edge, index) => {
              const from = representatives.get(edge.from) ?? edge.from, to = representatives.get(edge.to) ?? edge.to;
              const a = positions.get(from), b = positions.get(to); if (!a || !b || from === to) return null;
              const x = a.x + 204, y = a.y + 44, endY = b.y + 44, mid = (x + b.x) / 2;
              return <g key={`${edge.from}-${edge.to}-${index}`} data-edge-state={graph ? graphEdgeState(graph, edge) : undefined}>
                <path d={`M ${x} ${y} C ${mid} ${y}, ${mid} ${endY}, ${b.x} ${endY}`} markerEnd={`url(#${marker})`} />
                {(edge.condition || edge.when === 'failure') && <text textAnchor="middle" x={mid} y={(y + endY) / 2 - 6}>{edge.when === 'failure' ? t('失败') : t('条件')}</text>}
              </g>;
            })}
          </svg>
          <div role="tablist" aria-label={t('工作流节点')} onKeyDown={event => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !event.key.startsWith('Arrow')) return;
            const target = event.target as HTMLElement;
            if (target.getAttribute('role') !== 'tab') return;
            const rect = target.getBoundingClientRect();
            const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight', positive = event.key === 'ArrowRight' || event.key === 'ArrowDown';
            const candidates = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')].filter(item => item !== target).map(item => {
              const r = item.getBoundingClientRect();
              const gap = horizontal ? (positive ? r.left - rect.right : rect.left - r.right) : (positive ? r.top - rect.bottom : rect.top - r.bottom);
              const overlap = horizontal ? r.top < rect.bottom && r.bottom > rect.top : r.left < rect.right && r.right > rect.left;
              const offset = horizontal ? Math.abs(r.top + r.bottom - rect.top - rect.bottom) / 2 : Math.abs(r.left + r.right - rect.left - rect.right) / 2;
              return { item, gap, overlap, score: gap + offset * 2, visible: r.width > 0 && r.height > 0 };
            }).filter(item => item.visible && item.gap >= -1).sort((a, b) => Number(b.overlap) - Number(a.overlap) || a.score - b.score);
            if (candidates[0]) { event.preventDefault(); focusNode(candidates[0].item.dataset.nodeId!); }
          }}>
            {layout.map(({ node, x, y }, index) => {
              const collapsedGroup = node.groupId ? collapsed.get(node.groupId) : undefined;
              const roleName = node.roleId ? roles.get(node.roleId) : undefined;
              const category = collapsedGroup ? node.groupId : roleName ?? node.groupId;
              const sessionId = collapsedGroup ? undefined : workerSessions?.get(node.id);
              return <button key={node.id} type="button" role="tab" className="workflow-graph-node"
              ref={element => { if (element && pendingLocate.current === node.id) { element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); pendingLocate.current = null; } }}
              data-node-id={node.id} data-status={graph ? graph.nodes[node.id]?.status ?? 'pending' : undefined}
              aria-selected={visibleSelected === node.id} aria-controls={configurationId}
              title={sessionId ? t('双击打开会话') : undefined}
              tabIndex={visibleSelected === node.id || (!positions.has(visibleSelected) && index === 0) ? 0 : -1} style={{ left: x, top: y }} onClick={event => {
                if (event.detail === 1 && sessionId && (!('pointerType' in event.nativeEvent) || event.nativeEvent.pointerType === 'mouse')) {
                  firstWorkerClick.current = { nodeId: node.id, x: event.clientX, y: event.clientY };
                }
                if (node.groupId && collapsedGroup) setGroupOverrides(current => ({ ...current, [node.groupId!]: false }));
                onSelect(node.id);
              }}>
              <span className="workflow-graph-node-kind">{graphNodeType(node.type)}{category ? ` · ${category}` : ''}</span>
              <strong>{collapsedGroup ? `${node.groupId} · ${collapsedGroup.length}` : node.name}</strong>
              {graph && <span className="workflow-graph-node-status">{collapsedGroup ? t('展开分组') : graphNodeStatus(graph.nodes[node.id]?.status ?? 'pending', node.type)}{newIds.has(node.id) ? ` · ${t('新增')}` : ''}</span>}
            </button>;
            })}
          </div>
        </div>
      </div>
    </div>
    {children}
    </div>
  </section>;
}
