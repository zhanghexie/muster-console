/**
 * 自由视图画布 · 视图推导：连线几何（锚点/贝塞尔/中点/箭头角）、分组包围盒、
 * 工作区分区 hull（凸包气泡）、拖出中的连线预览路径。
 * Fork 的会话时间、世界坐标与缩放后的文字位置分开推导。任一端不可见的边与空组跳过。
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { getResolvedLocale } from '../../../../shared/i18n';
import {
  bezierMidpoint,
  bezierPath,
  edgeAnchors,
  edgeCurveBoxes,
  endTangent,
  forkLabelCenter,
  forkRoutes,
  forkTime,
  type ForkRoute,
  groupBoxOf,
  nodeRect,
  placeForkStamp,
  portAnchor,
  workspaceHullOf,
  type FreeEdge,
  type FreeGroup,
  type FreePoint,
  type FreePort,
  type FreeRect,
  type FreeSticky
} from '../freeViewGeom';
import type { CanvasForkStub, FreeCanvasItem } from './types';

export interface CanvasViewsOptions {
  edges: FreeEdge[];
  createdAtById?: Readonly<Record<string, number>>;
  zoom: number;
  groups: FreeGroup[];
  items: FreeCanvasItem[];
  /** 布局里的会话节点位置 */
  nodes: Record<string, FreePoint>;
  visibleIdSet: ReadonlySet<string>;
  rectOf: (id: string) => FreeRect | null;
  hOf: (id: string) => number;
  stickyById: ReadonlyMap<string, FreeSticky>;
  forkStubs: CanvasForkStub[];
  linkDrag: {
    from: string;
    fromPort: FreePort;
    to: FreePoint;
    toOut: FreePoint;
    hoverId?: string;
    hoverPort?: FreePort;
  } | null;
}

export interface EdgeView {
  e: FreeEdge;
  path: string;
  an: ReturnType<typeof edgeAnchors>;
  mid: FreePoint;
  angle: number;
  aName: string;
  bName: string;
  fork?: CanvasFork;
}

export interface CanvasFork extends ForkRoute {
  at: number;
  time: string;
  stamp: ReturnType<typeof placeForkStamp>;
  scale: number;
  detail: string;
}

export interface ForkStubView {
  id: string;
  world: FreePoint;
  sourceName: string;
  path: string;
}

export interface GroupView {
  g: FreeGroup;
  box: NonNullable<ReturnType<typeof groupBoxOf>>;
}

export interface HullView {
  id: string;
  label: string;
  unzoned: boolean;
  path: string;
  labelX: number;
  labelY: number;
}

/** 与 .fc-edge-chip 的 12px 字号、左右内边距和最大宽度一致。 */
function labelWidth(label: string): number {
  let width = 16;
  for (const c of label) {
    width += c.charCodeAt(0) > 255 ? 12 : 7;
    if (width >= 160) return 160;
  }
  return width;
}

export function useCanvasViews(options: CanvasViewsOptions): {
  sourceById: Map<string, FreeCanvasItem>;
  edgeViews: EdgeView[];
  groupViews: GroupView[];
  hullViews: HullView[];
  linkPath: { path: string } | null;
  forkStubViews: ForkStubView[];
} {
  const { edges, createdAtById, zoom, groups, items, nodes, visibleIdSet, rectOf, hOf, stickyById, linkDrag, forkStubs } = options;
  const { t } = useTranslation();

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const nodePos = nodes;

  // 分叉时刻只依赖会话和连线，不必在每个拖动帧重新格式化。
  const locale = getResolvedLocale();
  const formats = useMemo(() => ({
    date: new Intl.DateTimeFormat(locale, { dateStyle: 'long' }),
    day: new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' }),
    time: new Intl.DateTimeFormat(locale, { timeStyle: 'medium', hourCycle: 'h23' }),
    short: new Intl.DateTimeFormat(locale, { timeStyle: 'short', hourCycle: 'h23' })
  }), [locale]);
  const forkById = useMemo(() => {
    const minutes = new Map<string, number>();
    const visible = edges.flatMap(edge => {
      if (edge.kind !== 'fork') return [];
      const source = byId.get(edge.from);
      const target = byId.get(edge.to);
      if (!source || !target || source.todoTask !== undefined || target.todoTask !== undefined) return [];
      const at = forkTime(createdAtById?.[edge.to]);
      const stamp = at === Number.MAX_SAFE_INTEGER ? null : {
        date: formats.date.format(at), day: formats.day.format(at),
        time: formats.time.format(at), short: formats.short.format(at)
      };
      const minute = JSON.stringify([edge.from, stamp?.date, stamp?.short]);
      if (stamp) minutes.set(minute, (minutes.get(minute) ?? 0) + 1);
      const when = stamp ? `${stamp.date} ${stamp.time}` : t('时间未知');
      const detail = `${t('fork')} · ${when}\n${source.name} → ${target.name}`;
      return [{ edge, at, stamp, minute, detail }];
    });
    return new Map(visible.map(({ edge, at, stamp, minute, detail }) => [edge.id, {
      at, detail,
      time: stamp ? (minutes.get(minute)! > 1 ? stamp.time : stamp.short) : t('fork'),
      day: stamp?.day ?? ''
    }]));
  }, [edges, byId, createdAtById, formats, t]);

  // 缩放只影响时刻的可读尺寸与避让，连线和工作区轮廓始终使用世界坐标。
  const { visible, routes } = useMemo(() => {
    const visible = edges.flatMap((e) => {
      if (!visibleIdSet.has(e.from) || !visibleIdSet.has(e.to)) return [];
      const ra = rectOf(e.from);
      const rb = rectOf(e.to);
      if (!ra || !rb) return [];
      return [{ e, an: edgeAnchors(ra, rb, e.fromPort, e.toPort) }];
    });
    const routes = forkRoutes(visible.filter(({ e }) => forkById.has(e.id)), createdAtById);
    return { visible, routes };
  }, [edges, visibleIdSet, rectOf, forkById, createdAtById]);

  const scale = Math.max(0.8, Math.min(zoom, 1.25)) / zoom;
  const edgeViews = useMemo(() => {
    const occupied: FreeRect[] = [];
    const labels = new Map<string, FreePoint>();
    if (routes.size) {
      for (const id of visibleIdSet) {
        const rect = rectOf(id);
        if (rect) occupied.push(rect);
      }
      const bends: FreeRect[] = [];
      for (const { e, an } of visible) {
        const route = routes.get(e.id);
        bends.push(...edgeCurveBoxes(an, route, scale));
        if (!route) continue;
        const { dot } = route;
        const r = 6 * scale;
        occupied.push({ x: dot.x - r, y: dot.y - r, w: r * 2, h: r * 2 });
        occupied.push({ x: an.b.x - 8 * scale, y: an.b.y - r, w: 16 * scale, h: 2 * r });
        if (an.aOut.y && route.rail) {
          bends.push({ x: an.a.x - r, y: Math.min(dot.y, an.a.y), w: 2 * r, h: Math.abs(an.a.y - dot.y) });
        }
      }
      for (const { e, an } of visible) {
        if (!e.label && e.kind !== 'handover') continue;
        const route = routes.get(e.id);
        const w = e.label ? labelWidth(e.label) : 46;
        const p = route ? forkLabelCenter(route, an, w, scale, occupied) : bezierMidpoint(an.a, an.aOut, an.b, an.bOut);
        labels.set(e.id, p);
        occupied.push({ x: p.x - w / 2, y: p.y - 12, w, h: 24 });
      }
      // 自定义标签可以在线上，时刻应留在旁边。
      occupied.push(...bends);
    }
    return visible.map(({ e, an }) => {
      const route = routes.get(e.id);
      const info = forkById.get(e.id);
      const fork = route && info && {
        ...info, ...route, scale, stamp: placeForkStamp(route.dot, an, info.time, info.day, scale, occupied)
      };
      const path = fork?.path ?? bezierPath(an.a, an.aOut, an.b, an.bOut);
      const mid = labels.get(e.id) ?? fork?.mid ?? bezierMidpoint(an.a, an.aOut, an.b, an.bOut);
      const tan = endTangent(an.b, an.bOut);
      const angle = (Math.atan2(tan.y, tan.x) * 180) / Math.PI;
      const aName = byId.get(e.from)?.name ?? stickyById.get(e.from)?.text ?? '';
      const bName = byId.get(e.to)?.name ?? stickyById.get(e.to)?.text ?? '';
      return { e, path, an, mid, angle, aName, bName, fork };
    });
  }, [visible, routes, byId, visibleIdSet, rectOf, stickyById, forkById, scale]);

  const forkStubViews = useMemo(() => {
    return forkStubs.flatMap(({ id, world, from, fromPort, toPort }) => {
      const item = byId.get(from);
      const source = rectOf(from);
      if (!item || !source) return [];
      const { a, aOut, b, bOut } = edgeAnchors(source, nodeRect(world), fromPort, toPort);
      return [{ id, world, sourceName: item.name, path: bezierPath(a, aOut, b, bOut) }];
    });
  }, [forkStubs, byId, rectOf]);

  const groupViews = useMemo(() => {
    return groups.flatMap((g) => {
      const members = g.members.filter((m) => visibleIdSet.has(m) && nodePos[m]);
      const pos = members.map((m) => nodePos[m]) as FreePoint[];
      const heights = members.map((m) => hOf(m));
      const box = groupBoxOf(pos, heights);
      return box ? [{ g, box }] : [];
    });
  }, [groups, nodePos, visibleIdSet, hOf]);

  const hullViews = useMemo(() => {
    const byZone = new Map<string, { pts: FreePoint[]; hs: number[]; bends: FreePoint[] }>();
    const labels = new Map<string, string>();
    for (const item of items) {
      const p = nodePos[item.id];
      if (!p) continue;
      const zid = item.zoneId;
      let list = byZone.get(zid);
      if (!list) {
        list = { pts: [], hs: [], bends: [] };
        byZone.set(zid, list);
      }
      list.pts.push(p);
      list.hs.push(hOf(item.id));
      if (!labels.has(zid)) {
        labels.set(zid, zid === '' ? t('未分区') : (item.workspaceName ?? t('未分区')));
      }
    }
    for (const { e } of visible) {
      const route = routes.get(e.id);
      if (!route) continue;
      const zone = byId.get(e.from)?.zoneId;
      if (zone === undefined || zone !== byId.get(e.to)?.zoneId) continue;
      byZone.get(zone)?.bends.push(...route.samples);
    }
    return [...byZone.entries()].flatMap(([id, members]) => {
      const h = workspaceHullOf(members.pts, members.hs, members.bends);
      return h ? [{ id, label: labels.get(id) ?? '', unzoned: id === '', ...h }] : [];
    });
  }, [items, nodePos, t, hOf, visible, routes, byId]);

  const linkPath = useMemo(() => {
    if (!linkDrag) return null;
    const fromRect = rectOf(linkDrag.from);
    if (!fromRect) return null;
    const a = portAnchor(fromRect, linkDrag.fromPort);
    return { path: bezierPath(a.p, a.out, linkDrag.to, linkDrag.toOut) };
  }, [linkDrag, rectOf]);

  return { sourceById: byId, edgeViews, groupViews, hullViews, linkPath, forkStubViews };
}
