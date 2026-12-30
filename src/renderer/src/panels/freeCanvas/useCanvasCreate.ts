/**
 * 自由视图画布 · 建会话：拉线落空白弹菜单（Fork / 交接 / 思路便签）、placeSession 落位、
 * Fork 完成前展示占位卡与临时连线；交接历史快照就绪后打开新建任务窗口。
 * fork / 交接走 window.api.sessions.canvasFork / canvasHandover（协议见 free-canvas-create.md）。
 */
import { useCallback, useRef, useState } from 'react';
import { useCanvasHandoverJobs } from '../../hooks/useCanvasHandoverJobs';
import { useCanvasLinkMenu } from '../../hooks/useCanvasLinkMenu';
import type { MutableRefObject } from 'react';
import { updateFreeViewLayout } from '../freeViewStore';
import {
  nearestPort,
  nodeRect,
  stickyRect,
  uid,
  type FreeEdgeKind,
  type FreePoint,
  type FreePort
} from '../freeViewGeom';
import { findDuplicateEdge } from './canvasOps';
import type { CanvasForkStub, FreeCanvasProps, LinkMenuPayload } from './types';
import type { EditStateSetter, SelListSetter } from './useCanvasEdits';
import { t } from '../../../../shared/i18n';

type SessionNodeSource = { id: string; port?: FreePort; toPort?: FreePort; kind?: FreeEdgeKind };

export interface CanvasCreateOptions {
  /** 会话列表的全量存活节点，含过滤隐藏项。 */
  aliveIds: readonly string[];
  /** 取源节点当前位置（连线锚点用；便签与会话卡都查） */
  posOf: (id: string) => FreePoint | undefined;
  /** 全局 flash 提示（fork/交接失败时） */
  flashTip: (msg: string) => void;
  /** 「思路便签」：建便签后立即进入编辑 */
  setStickyEdit: EditStateSetter;
  setSelNodes: SelListSetter;
  setSelEdges: SelListSetter;
  setSelGroups: SelListSetter;
  onRequestCreate?: FreeCanvasProps['onRequestCreate'];
}

export function useCanvasCreate(options: CanvasCreateOptions): {
  placeSessionNode: (
    sessionId: string,
    world: FreePoint,
    from?: SessionNodeSource
  ) => void;
  linkMenu: LinkMenuPayload | null;
  closeLinkMenu: () => void;
  onLinkMenu: (id: string) => void;
  isLinkMenuOpen: () => boolean;
  cancelLinkMenuRequest: () => void;
  requestLinkMenu: (payload: LinkMenuPayload) => void;
  forkStubs: CanvasForkStub[];
  forkPendingForMenu: boolean;
  cancelHandover: (jobId: string) => void;
  handoverJobs: Record<string, string>;
  handoverStubs: Record<string, { world: FreePoint; from: string; fromPort: FreePort }>;
  /** 会话落位意向（拆分前即只声明/读取/删除、从不写入——按原样保留，行为不变） */
  pendingPlaceRef: MutableRefObject<Record<string, FreePoint>>;
} {
  const { aliveIds, posOf, flashTip, setStickyEdit, setSelNodes, setSelEdges, setSelGroups, onRequestCreate } = options;
  const { linkMenu, consumeLinkMenu, closeLinkMenu, requestLinkMenu, cancelLinkMenuRequest, isLinkMenuOpen } = useCanvasLinkMenu();
  const { handoverJobs, handoverStubs, begin, cancel: cancelHandover, finish, isLive } = useCanvasHandoverJobs();
  const pendingPlaceRef = useRef<Record<string, FreePoint>>({});
  const [forkStubs, setForkStubs] = useState<CanvasForkStub[]>([]);
  // 真实卡或过滤后的会话列表接手时，与占位在同一帧内交替。
  if (forkStubs.some(({ sessionId }) => sessionId && aliveIds.includes(sessionId))) {
    setForkStubs(forkStubs.filter(({ sessionId }) => !sessionId || !aliveIds.includes(sessionId)));
  }

  const placeSessionNode = useCallback(
    (sessionId: string, world: FreePoint, from?: SessionNodeSource): void => {
      const srcPos = from ? posOf(from.id) : undefined;
      const toPort = from?.toPort ?? (srcPos ? nearestPort(nodeRect(world), srcPos) : 'w');
      updateFreeViewLayout((l) => {
        const nodesNext = { ...l.nodes, [sessionId]: world };
        let edgesNext = l.edges;
        if (from?.kind === 'fork' && l.edges.some(e => e.kind === 'fork' && e.from === from.id && e.to === sessionId)) {
          // 会话广播可能先于 IPC 回执落位，保留刚建的边并用实际拖动端口覆盖自动选边。
          edgesNext = l.edges.map(e => e.kind === 'fork' && e.from === from.id && e.to === sessionId
            ? { ...e, fromPort: from.port ?? 'e', toPort } : e);
        } else if (from && !findDuplicateEdge(l.edges, from.id, sessionId)) {
          edgesNext = [
            ...l.edges,
            {
              id: uid('e'),
              from: from.id,
              to: sessionId,
              fromPort: from.port ?? 'e',
              toPort,
              ...(from.kind ? { kind: from.kind } : {})
            }
          ];
        }
        return { ...l, nodes: nodesNext, edges: edgesNext };
      });
      setSelNodes([sessionId]);
      setSelEdges([]);
      setSelGroups([]);
    },
    [posOf, setSelNodes, setSelEdges, setSelGroups]
  );

  const onLinkMenu = useCallback(
    (id: string): void => {
      const menu = consumeLinkMenu();
      if (!menu) return;
      if (id === 'note') {
        const nid = uid('note');
        updateFreeViewLayout((l) => ({
          ...l,
          stickies: [...(l.stickies ?? []), { id: nid, x: menu.world.x, y: menu.world.y, text: '' }],
          edges: [
            ...l.edges,
            {
              id: uid('e'),
              from: menu.from,
              to: nid,
              fromPort: menu.fromPort,
              toPort: nearestPort(stickyRect({ x: menu.world.x, y: menu.world.y }), posOf(menu.from) ?? menu.world)
            }
          ]
        }));
        setStickyEdit({ id: nid, value: '' });
        setSelNodes([nid]);
        setSelEdges([]);
        setSelGroups([]);
        return;
      }
      if (id === 'fork') {
        if (forkStubs.some((stub) => stub.from === menu.from)) return;
        const srcPos = posOf(menu.from);
        const stub: CanvasForkStub = {
          id: uid('fork'),
          world: menu.world,
          from: menu.from,
          fromPort: menu.fromPort,
          toPort: srcPos ? nearestPort(nodeRect(menu.world), srcPos) : 'w'
        };
        setForkStubs((current) => [...current, stub]);
        void (async () => {
          let sessionId: string | undefined;
          let errorMessage: string | undefined;
          try {
            const result = await window.api.sessions.canvasFork(stub.from);
            placeSessionNode(result.session.id, stub.world, {
              id: stub.from,
              port: stub.fromPort,
              toPort: stub.toPort,
              kind: 'fork'
            });
            sessionId = result.session.id;
          } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
          } finally {
            setForkStubs((current) => sessionId === undefined
              ? current.filter((job) => job.id !== stub.id)
              : current.map((job) => job.id === stub.id ? { ...job, sessionId } : job));
          }
          if (errorMessage !== undefined) flashTip(errorMessage);
        })();
        return;
      }
      if (id === 'handover') {
        if (!onRequestCreate) { flashTip(t('无法打开新建任务窗口')); return; }
        const requestId = uid('handover');
        const request = begin(requestId, { world: menu.world, from: menu.from, fromPort: menu.fromPort });
        if (!request) { flashTip(t('正在准备交接，请稍候')); return; }
        void (async () => {
          let prepared = false;
          try {
            const draft = await window.api.sessions.canvasHandover(menu.from);
            prepared = true;
            if (!isLive(request)) {
              await window.api.sessions.canvasHandoverCancel(draft.id);
              return;
            }
            try { onRequestCreate({ world: menu.world, handover: { draft, fromPort: menu.fromPort } }); }
            catch (error) { await window.api.sessions.canvasHandoverCancel(draft.id); throw error; }
          } catch (err) {
            if (!request.cancelled || prepared) flashTip(err instanceof Error ? err.message : String(err));
          } finally {
            finish(requestId, menu.from);
          }
        })();
      }
    },
    [placeSessionNode, posOf, flashTip, setStickyEdit, setSelNodes, setSelEdges, setSelGroups, onRequestCreate, consumeLinkMenu, forkStubs, begin, finish, isLive]
  );

  return {
    placeSessionNode,
    linkMenu,
    closeLinkMenu,
    onLinkMenu,
    isLinkMenuOpen,
    cancelLinkMenuRequest,
    requestLinkMenu,
    forkStubs,
    forkPendingForMenu: linkMenu !== null && forkStubs.some((stub) => stub.from === linkMenu.from),
    cancelHandover,
    handoverJobs,
    handoverStubs,
    pendingPlaceRef
  };
}
