import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { definitionLayout, type Direction } from './workflowDefinitionLayout';
import { useElementSize } from '../hooks/useElementSize';
import { useDomEvent } from '../hooks/useDomEvent';
import { IconBranch, IconChat, IconCheckSquare, IconClock, IconFile, IconFolderOpen, IconFork, IconLayers, IconPuzzle, IconRefresh, IconTerminal, IconWorkflow, IconWrench } from '../components/icons';
import './WorkflowGraphCanvas.css';
import { t } from '../../../shared/i18n';
import type { WorkflowDefinitionTopology } from '../../../shared/workflow';
import { graphEdgeSelected, isGraphNodeTerminal, type WorkflowGraphNodeStatus, type WorkflowGraphSnapshot, type WorkflowGraphEdge } from '../../../shared/workflowGraph';

// Margins keep spare pan room even when the whole graph fits the viewport.
const PAN_MARGIN = 96;
const GROUP_STATUS_ORDER = ['failed', 'blocked', 'waiting-input', 'running', 'pending', 'cancelled', 'skipped', 'succeeded'] as const;
type Point = { x: number; y: number };
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);
const MIN_ZOOM = .02;
const clampZoom = (zoom: number): number => Math.max(MIN_ZOOM, Math.min(1.5, zoom));
const nodeIcons = { agent: IconChat, approval: IconCheckSquare, command: IconTerminal, condition: IconBranch,
  decision: IconPuzzle, expansion: IconFork, glob: IconFolderOpen, join: IconLayers, read: IconFile,
  repeat: IconRefresh, tool: IconWrench, wait: IconClock, workflow: IconWorkflow };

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
  return graphEdgeSelected(edge, source) ? 'selected' : 'skipped';
}

export function conditionLabel(edge: WorkflowGraphEdge): string | undefined {
  if (!edge.condition) return edge.when === 'failure' ? t('失败') : undefined;
  const { path, equals } = edge.condition;
  if (path === 'matched' && typeof equals === 'boolean') return equals ? t('满足') : t('不满足');
  const value = equals !== null && typeof equals === 'object' ? '…' : JSON.stringify(equals);
  return `${edge.when === 'failure' ? `${t('失败')} · ` : ''}${path} = ${value}`;
}

/** Stable dependency ranks; appending a dynamic branch never reorders existing siblings. */
export function graphLayout(graph: { definition: Pick<WorkflowDefinitionTopology, 'nodes' | 'edges'> }) {
  const ranks = new Map<string, number>();
  const parents = new Map<string, string[]>();
  for (const edge of graph.definition.edges) {
    const list = parents.get(edge.to);
    if (list) list.push(edge.from);
    else parents.set(edge.to, [edge.from]);
  }
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const known = ranks.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let rank = 0;
    for (const parent of parents.get(id) ?? []) rank = Math.max(rank, visit(parent) + 1);
    visiting.delete(id);
    ranks.set(id, rank);
    return rank;
  };
  const rows = new Map<number, number>();
  return graph.definition.nodes.map(node => {
    const rank = visit(node.id), row = rows.get(rank) ?? 0; rows.set(rank, row + 1);
    return { node, x: 24 + rank * 248, y: 28 + row * 124 };
  });
}

type CanvasSource = { graph: WorkflowGraphSnapshot; topology?: never; configurationId?: string; zoom?: never; onZoom?: never }
  | { graph?: never; topology: WorkflowDefinitionTopology; configurationId: string; zoom: number; onZoom: (zoom: number) => void };

export function WorkflowGraphCanvas({ graph, topology, configurationId, selectedId, onSelect, onNavigate, workerSessions,
  onOpenSession, sessionClickScope, zoom = 1, onZoom, initialScroll, onScroll, locateRequest, toolbarSummary, inspector, inspectorWidth = 360, children }: CanvasSource & {
  selectedId: string; onSelect: (id: string) => void;
  onNavigate?: (id: string) => void;
  workerSessions?: ReadonlyMap<string, string>;
  onOpenSession?: (sessionId: string) => void;
  sessionClickScope?: React.RefObject<HTMLElement>;
  initialScroll?: { left?: number; top?: number };
  onScroll?: (left: number, top: number) => void;
  locateRequest?: { nodeId: string };
  children?: React.ReactNode;
  toolbarSummary?: React.ReactNode;
  inspector?: 'general' | 'objects' | null;
  inspectorWidth?: number;
}): React.JSX.Element {
  const marker = useId().replace(/:/g, '');
  const fixedScale = !!graph;
  const [frame, size] = useElementSize<HTMLDivElement>();
  const [direction, setDirection] = useState<Direction>();
  const definition = graph?.definition ?? topology!;
  const title = topology ? t('工作流结构') : t('执行地图');
  const roles = useMemo(() => new Map(definition.roles?.map(role => [role.id, role.name])), [definition.roles]);
  const [baseline] = useState(() => new Set(definition.nodes.map(node => node.id)));
  const instances = graph?.nodes;
  const newIds = useMemo(() => new Set(instances ? definition.nodes.filter(node => !baseline.has(node.id) || (instances[node.id]?.expansionDepth ?? 0) > 0).map(node => node.id) : []), [baseline, definition.nodes, instances]);
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  const [overview, setOverview] = useState(false);
  const [page, setPage] = useState({ index: 0, selectedId });
  const pendingLocate = useRef<string | null>(null);
  const [lastLocate, setLastLocate] = useState(locateRequest);
  const prepareLocate = (nodeId: string) => {
    setOverview(false);
    const groupId = definition.nodes.find(node => node.id === nodeId)?.groupId;
    if (groupId) setGroupOverrides(current => ({ ...current, [groupId]: false }));
    pendingLocate.current = nodeId;
    setPage({ index: 0, selectedId: '' });
  };
  if (locateRequest !== lastLocate) {
    setLastLocate(locateRequest);
    if (locateRequest) prepareLocate(locateRequest.nodeId);
  }
  const viewport = useRef<HTMLDivElement | null>(null);
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const pendingZoom = useRef<{ zoom: number; left: number; top: number } | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const touches = useRef(new Map<number, Point>());
  const touchAnchor = useRef<Point | null>(null);
  const suppressClick = useRef(false);
  const firstWorkerClick = useRef<{ nodeId: string; x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const initial = useRef(initialScroll);
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    viewport.current = element;
    setViewportElement(element);
    if (element) {
      element.scrollLeft = initial.current?.left ?? (fixedScale ? element.clientWidth / 2 : PAN_MARGIN);
      element.scrollTop = initial.current?.top ?? (fixedScale ? element.clientHeight / 2 : PAN_MARGIN);
    }
  }, [fixedScale]);
  const scaleAt = (element: HTMLDivElement, factor: number, anchor: Point, destination = anchor) => {
    if (!onZoom) return;
    const current = pendingZoom.current ?? { zoom, left: element.scrollLeft - planeX(zoom), top: element.scrollTop - planeY(zoom) };
    const bounds = element.getBoundingClientRect();
    const offset = { x: bounds.left + element.clientLeft, y: bounds.top + element.clientTop };
    const next = clampZoom(current.zoom * factor);
    const ratio = next / current.zoom;
    const left = (current.left + anchor.x - offset.x) * ratio - (destination.x - offset.x);
    const top = (current.top + anchor.y - offset.y) * ratio - (destination.y - offset.y);
    if (next === zoom) {
      pendingZoom.current = null;
      element.scrollLeft = left + planeX(zoom);
      element.scrollTop = top + planeY(zoom);
    } else {
      pendingZoom.current = { zoom: next, left, top };
    }
    if (next !== current.zoom) onZoom(next);
  };
  useDomEvent(viewportElement, 'wheel', event => {
    if (!viewportElement || !event.deltaY) return;
    firstWorkerClick.current = null;
    if (!onZoom) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportElement.clientHeight : 1);
    scaleAt(viewportElement, Math.exp(-Math.max(-100, Math.min(100, delta)) * .002), { x: event.clientX, y: event.clientY });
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
    if (touches.current.delete(event.pointerId)) {
      touchAnchor.current = touches.current.values().next().value ?? null;
      if (!touches.current.size) setPanning(false);
      return;
    }
    if (drag.current?.pointerId !== event.pointerId) return;
    suppressClick.current = drag.current.moved;
    drag.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const { nodes, edges } = definition;
  const fullLayout = useMemo(() => graphLayout({ definition: { nodes, edges } }), [nodes, edges]);
  const groups = useMemo(() => {
    const groups = new Map<string, typeof fullLayout>();
    if (graph) for (const item of fullLayout) {
      const id = item.node.groupId;
      if (!id) continue;
      const members = groups.get(id);
      if (members) members.push(item);
      else groups.set(id, [item]);
    }
    return groups;
  }, [fullLayout, !!graph]);
  const { collapsed, representatives, visible } = useMemo(() => {
    const collapsed = new Map([...groups].filter(([id, members]) => groupOverrides[id] ?? members.length >= 4));
    const representatives = new Map<string, string>();
    for (const members of collapsed.values()) for (const item of members) representatives.set(item.node.id, members[0].node.id);
    const visible = fullLayout.filter(item => !representatives.has(item.node.id) || representatives.get(item.node.id) === item.node.id);
    return { collapsed, representatives, visible };
  }, [fullLayout, groups, groupOverrides]);
  const groupStatuses = useMemo(() => new Map([...groups].map(([id, members]) => {
    const counts = new Map<WorkflowGraphNodeStatus, number>();
    for (const { node } of members) {
      const status = instances?.[node.id]?.status ?? 'pending';
      counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    return [id, GROUP_STATUS_ORDER.filter(status => counts.has(status)).map(status => ({ status, count: counts.get(status)! }))];
  })), [groups, instances]);
  const visibleSelected = representatives.get(selectedId) ?? selectedId;
  const selectedIndex = Math.max(0, visible.findIndex(item => item.node.id === visibleSelected));
  const pageCount = Math.max(1, Math.ceil(visible.length / 80));
  const pageIndex = Math.min(pageCount - 1, page.selectedId === selectedId ? page.index : Math.floor(selectedIndex / 80));
  const { layout, positions, width, height, paths, nodeWidth, nodeHeight, vertical, compact } = useMemo(() => {
    const layout = visible.slice(pageIndex * 80, (pageIndex + 1) * 80);
    if (!fixedScale) return definitionLayout(layout, edges, size, direction);
    const positions = new Map(layout.map(item => [item.node.id, item]));
    const paths = edges.flatMap((edge, index) => {
      const from = representatives.get(edge.from) ?? edge.from;
      const to = representatives.get(edge.to) ?? edge.to;
      const a = positions.get(from), b = positions.get(to);
      if (!a || !b || from === to) return [];
      const x = a.x + 204, y = a.y + 44, endY = b.y + 44, mid = (x + b.x) / 2;
      return [{ edge, index, d: `M ${x} ${y} C ${mid} ${y}, ${mid} ${endY}, ${b.x} ${endY}`, mid, labelY: (y + endY) / 2 - 7 }];
    });
    const width = Math.max(480, ...layout.map(item => item.x + 224));
    const height = Math.max(240, ...layout.map(item => item.y + 112));
    return { layout, positions, width, height, paths, nodeWidth: 204, nodeHeight: 88, vertical: false, compact: false };
  }, [edges, pageIndex, representatives, visible, fixedScale, size, direction]);
  const inset = inspector && (size?.width ?? 0) > inspectorWidth + 190 ? inspectorWidth + 16 : 0;
  const usableWidth = (size?.width ?? 0) - inset;
  const usableHeight = (size?.height ?? 0) - 48;
  const planeX = (scale: number) => PAN_MARGIN + Math.max(0, Math.floor((usableWidth - width * scale) / 2));
  const planeY = (scale: number) => PAN_MARGIN + Math.max(0, Math.floor((usableHeight - height * scale) / 2));
  const savedView = useRef<{ left: number; top: number; zoom: number; vertical: boolean } | null>(null);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || fixedScale || !size || overview) return;
    if (!inspector) {
      const previous = savedView.current;
      if (previous && previous.zoom === zoom && previous.vertical === vertical) {
        element.scrollLeft = previous.left;
        element.scrollTop = previous.top;
      }
      savedView.current = null;
      return;
    }
    savedView.current ??= { left: element.scrollLeft, top: element.scrollTop, zoom, vertical };
    const selected = positions.get(selectedId);
    if (inspector !== 'objects' || !selected || !inset) return;
    const x = planeX(zoom) + selected.x * zoom, y = planeY(zoom) + selected.y * zoom;
    if (x < element.scrollLeft || x + nodeWidth * zoom > element.scrollLeft + usableWidth) {
      element.scrollLeft = x + (nodeWidth * zoom - usableWidth) / 2;
    }
    if (y < element.scrollTop || y + nodeHeight * zoom > element.scrollTop + usableHeight) {
      element.scrollTop = y + (nodeHeight * zoom - usableHeight) / 2;
    }
  }, [inspector, inset, selectedId, positions, size, overview, vertical, fixedScale]);
  const revealNode = (element: HTMLElement) => {
    const scroller = viewport.current;
    if (fixedScale && scroller) {
      // Half a viewport of padding puts the center at the node's plane coordinates.
      scroller.scrollLeft = element.offsetLeft + element.offsetWidth / 2;
      scroller.scrollTop = element.offsetTop + element.offsetHeight / 2;
    } else {
      element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  };
  const focusNode = (id: string) => {
    (onNavigate ?? onSelect)(id);
    const element = [...viewport.current?.querySelectorAll<HTMLElement>('[data-node-id]') ?? []].find(item => item.dataset.nodeId === id);
    if (element) { element.focus({ preventScroll: true }); revealNode(element); }
  };
  const switchPage = (index: number) => {
    setOverview(false);
    const id = visible[index * 80].node.id;
    pendingLocate.current = id; (onNavigate ?? onSelect)(id); setPage({ index, selectedId: id });
  };
  const fit = (entire: boolean): void => {
    const element = viewport.current;
    if (!onZoom || !element || !element.clientWidth || (entire && !element.clientHeight)) return;
    const factor = Math.min((element.clientWidth - inset) / width, entire ? (element.clientHeight - 48) / height : 1);
    onZoom(Math.min(1, Math.max(entire ? MIN_ZOOM : .25, Math.floor(factor * 100) / 100)));
    element.scrollLeft = PAN_MARGIN;
    element.scrollTop = PAN_MARGIN;
  };
  const current = graph && ['waiting-input', 'failed', 'blocked', 'running'].map(status =>
    nodes.find(node => graph.nodes[node.id]?.status === status)).find(Boolean);
  const currentStatus = current && graph?.nodes[current.id]?.status;
  const overviewPositions = overview ? new Map(fullLayout.map(item => [item.node.id, item])) : undefined;
  return <section className={`workflow-graph-map${topology ? ' workflow-definition-topology' : ''}`} aria-label={title}
    data-inspecting={inspector || undefined} {...(inspector && size && size.width <= 580 ? { inert: '' } : {})}>
    <div className="workflow-graph-toolbar" style={inset ? { maxInlineSize: `calc(100% - ${inset + 20}px)` } : undefined}>
      {fixedScale && <div className="workflow-graph-toolbar-heading"><h3>{title}</h3>{toolbarSummary}</div>}
      {pageCount > 1 && <><button type="button" className="bg-btn ghost" disabled={pageIndex === 0} onClick={() => switchPage(pageIndex - 1)}>{t('上一组节点')}</button><span>{pageIndex + 1} / {pageCount}</span><button type="button" className="bg-btn ghost" disabled={pageIndex + 1 === pageCount} onClick={() => switchPage(pageIndex + 1)}>{t('下一组节点')}</button></>}
      {onZoom && !overview && <button type="button" className="bg-btn ghost" onClick={() => {
        setDirection(vertical ? 'horizontal' : 'vertical');
        if (viewport.current) { viewport.current.scrollLeft = PAN_MARGIN; viewport.current.scrollTop = PAN_MARGIN; }
      }}>{vertical ? t('横排') : t('竖排')}</button>}
      {onZoom && !overview && <button type="button" className="bg-btn ghost" onClick={() => fit(false)}>{t('适配图宽')}</button>}
      {(onZoom || pageCount > 1) && <button type="button" className="bg-btn ghost" aria-pressed={pageCount > 1 ? overview : undefined} onClick={() => {
        if (pageCount > 1) setOverview(value => !value);
        else fit(true);
      }}>{t(overview ? '返回节点视图' : fixedScale ? '全图概览' : '适配整图')}</button>}
      {onZoom && !overview ? <div className="workflow-graph-toolbar-zoom">
        <button className="bg-btn ghost" type="button" aria-label={t('缩小')} disabled={zoom <= MIN_ZOOM} onClick={() => onZoom(clampZoom(zoom - .1))}>−</button>
        <button className="bg-btn ghost" type="button" aria-label={t('重置缩放')} onClick={() => onZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button className="bg-btn ghost" type="button" aria-label={t('放大')} disabled={zoom >= 1.5} onClick={() => onZoom(Math.min(1.5, zoom + .1))}>+</button>
      </div> : !overview && <span className="workflow-run-muted">100%</span>}
      {current && <button type="button" className="bg-btn ghost" onClick={() => {
        prepareLocate(current.id);
        if (currentStatus === 'waiting-input' || currentStatus === 'failed') onSelect(current.id);
        else (onNavigate ?? onSelect)(current.id);
      }}>{currentStatus === 'waiting-input' ? t('定位待处理节点') : currentStatus === 'failed' ? t('定位失败节点') : t('定位当前步骤')}</button>}
      {newIds.size > 0 && <button type="button" className="bg-btn ghost" onClick={() => {
        const newest = [...newIds].at(-1)!;
        prepareLocate(newest); onSelect(newest);
      }}>{t('定位新增')} ({newIds.size})</button>}
    </div>
    {pageCount > 1 && !overview && <p className="workflow-run-muted">{topology ? t('仅显示本页节点与内部连线') : t('仅显示本页节点与内部连线；跨页依赖见节点详情')}</p>}
    {graph && groups.size > 0 && <div className="workflow-graph-groups" aria-label={t('分组')}>
      {[...groups].map(([id, members]) => <button type="button" className="bg-btn ghost" key={id} aria-expanded={!collapsed.has(id)} onClick={() => setGroupOverrides(current => ({ ...current, [id]: !collapsed.has(id) }))}>
        {id} · {members.length} · {groupStatuses.get(id)?.map(({ status, count }) => `${graphNodeStatus(status)} ${count}`).join(' / ')}
      </button>)}
    </div>}
    <div className="workflow-graph-viewport-frame" ref={fixedScale ? undefined : frame}>
    {overviewPositions && <svg className="workflow-graph-overview" role="img" aria-label={t('全图概览')}
      viewBox={`0 0 ${Math.max(...fullLayout.map(item => item.x + 224))} ${Math.max(...fullLayout.map(item => item.y + 112))}`}>
      {edges.map((edge, index) => {
        const a = overviewPositions.get(edge.from), b = overviewPositions.get(edge.to);
        return a && b && <line key={index} x1={a.x + 204} x2={b.x} y1={a.y + 44} y2={b.y + 44} />;
      })}
      {fullLayout.map(({ node, x, y }) => <rect key={node.id} x={x} y={y} width={204} height={88} rx={8}
        data-status={graph?.nodes[node.id]?.status} data-selected={node.id === selectedId || undefined} onClick={() => {
          prepareLocate(node.id); (onNavigate ?? onSelect)(node.id);
        }}><title>{node.name}</title></rect>)}
    </svg>}
    <div hidden={overview} className={`workflow-graph-viewport${fixedScale ? ' is-fixed-scale' : ''}${panning ? ' is-panning' : ''}`} ref={attachViewport}
      onPointerDown={event => {
        if (event.pointerType === 'touch') {
          if (!touches.current.size) suppressClick.current = false;
          if (touches.current.size >= 2) return;
          const point = { x: event.clientX, y: event.clientY };
          touches.current.set(event.pointerId, point);
          if (touches.current.size === 1) touchAnchor.current = point;
          return;
        }
        suppressClick.current = false;
        if (drag.current) return;
        if (event.button !== 1 && (event.button !== 0 || (event.target as Element).closest('button, a, input, textarea, select, [contenteditable="true"]'))) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - bounds.left - event.currentTarget.clientLeft;
        const y = event.clientY - bounds.top - event.currentTarget.clientTop;
        if (event.currentTarget.clientWidth > 0 && (x < 0 || y < 0 || x >= event.currentTarget.clientWidth || y >= event.currentTarget.clientHeight)) return;
        event.preventDefault();
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop, moved: false };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const previousTouch = touches.current.get(event.pointerId);
        if (previousTouch) {
          const point = { x: event.clientX, y: event.clientY };
          const other = [...touches.current].find(([id]) => id !== event.pointerId)?.[1];
          const anchor = touchAnchor.current ?? previousTouch;
          if (!other && !suppressClick.current && distance(point, anchor) < 4) return;
          touches.current.set(event.pointerId, point);
          suppressClick.current = true;
          setPanning(true);
          if (other) {
            scaleAt(event.currentTarget, Math.max(1, distance(point, other)) / Math.max(1, distance(previousTouch, other)), midpoint(previousTouch, other), midpoint(point, other));
          } else {
            event.currentTarget.scrollLeft -= point.x - previousTouch.x;
            event.currentTarget.scrollTop -= point.y - previousTouch.y;
          }
          return;
        }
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
      onScroll={event => onScroll?.(event.currentTarget.scrollLeft, event.currentTarget.scrollTop)}>
      <div className="workflow-graph-scaled" ref={element => {
        const pending = pendingZoom.current;
        if (!element || !viewport.current || !pending || pending.zoom !== zoom) return;
        viewport.current.scrollLeft = pending.left + planeX(zoom);
        viewport.current.scrollTop = pending.top + planeY(zoom);
        pendingZoom.current = null;
      }} style={{
        width: fixedScale ? `calc(100% + ${width}px)` : `max(calc(100% + ${2 * PAN_MARGIN}px), ${width * zoom + 2 * PAN_MARGIN + inset}px)`,
        height: fixedScale ? `calc(100% + ${height}px)` : `max(calc(100% + ${2 * PAN_MARGIN}px), ${height * zoom + 2 * PAN_MARGIN + 48}px)`
      }}>
        <div className="workflow-graph-plane" data-orientation={vertical ? 'vertical' : 'horizontal'} data-compact={compact || undefined} style={{ width, height,
          left: fixedScale ? `calc((100% - ${width}px) / 2)` : planeX(zoom),
          top: fixedScale ? `calc((100% - ${height}px) / 2)` : planeY(zoom),
          transform: onZoom ? `scale(${zoom})` : undefined }}>
          <svg className="workflow-graph-edges" width={width} height={height} aria-hidden="true">
            <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>
            {paths.map(({ edge, index, d, mid, labelY }) => {
              const state = graph ? graphEdgeState(graph, edge) : undefined;
              const destination = graph?.nodes[edge.to];
              const traversed = state === 'selected' && !!(destination?.attempts.length || destination?.startedAt !== undefined);
              const label = conditionLabel(edge);
              return <g key={`${edge.from}-${edge.to}-${index}`} data-edge-state={state}
                data-edge-traversed={traversed || undefined} data-edge-related={((fixedScale || inspector === 'objects') && (edge.from === selectedId || edge.to === selectedId)) || undefined}>
                {state === 'selected' && !traversed && <title>{t('已选路径，目标尚未开始')}</title>}
                <path d={d} markerEnd={`url(#${marker})`} />
                {label && <text textAnchor="middle" x={mid} y={labelY}><title>{label}</title>{label.length > 22 ? `${label.slice(0, 21)}…` : label}</text>}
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
              const groupStatus = collapsedGroup && node.groupId ? groupStatuses.get(node.groupId)?.[0]?.status : undefined;
              const status = groupStatus ?? instances?.[node.id]?.status ?? 'pending';
              const TypeIcon = collapsedGroup ? IconLayers : nodeIcons[node.type];
              return <button key={node.id} type="button" role="tab" className="workflow-graph-node"
              ref={element => { if (element && pendingLocate.current === node.id) { revealNode(element); pendingLocate.current = null; } }}
              data-node-id={node.id} data-node-type={node.type} data-status={graph ? status : undefined}
              aria-selected={visibleSelected === node.id} aria-controls={visibleSelected === node.id ? configurationId : undefined}
              title={sessionId ? t('双击打开会话') : undefined}
              tabIndex={visibleSelected === node.id || (!positions.has(visibleSelected) && index === 0) ? 0 : -1} style={{ left: x, top: y, width: nodeWidth, height: nodeHeight }} onClick={event => {
                if (event.detail === 1 && sessionId && (!('pointerType' in event.nativeEvent) || event.nativeEvent.pointerType === 'mouse')) {
                  firstWorkerClick.current = { nodeId: node.id, x: event.clientX, y: event.clientY };
                }
                if (node.groupId && collapsedGroup) setGroupOverrides(current => ({ ...current, [node.groupId!]: false }));
                if (fixedScale) revealNode(event.currentTarget);
                onSelect(node.id);
              }}>
              <span className="workflow-graph-node-kind"><TypeIcon size={14} /><span>{graphNodeType(node.type)}{category ? ` · ${category}` : ''}</span></span>
              <strong>{collapsedGroup ? `${node.groupId} · ${collapsedGroup.length}` : node.name}</strong>
              {graph && <span className="workflow-graph-node-status">{graphNodeStatus(status, collapsedGroup ? undefined : node.type)}{collapsedGroup ? ` · ${t('展开分组')}` : ''}{newIds.has(node.id) ? ` · ${t('新增')}` : ''}</span>}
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
