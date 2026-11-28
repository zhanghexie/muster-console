/**
 * 自由视图画布 · 建会话：拉线落空白弹菜单（Fork / 交接 / 思路便签）、placeSession 落位、
 * 交接准备期间展示占位；历史快照就绪后打开新建任务窗口。
 * fork / 交接走 window.api.sessions.canvasFork / canvasHandover（协议见 free-canvas-create.md）。
 * 从 FreeCanvas.tsx 原样拆出；raf 延挂菜单与 job 生命周期不变。
 */
import { useCallback, useRef } from 'react';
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
import type { FreeCanvasProps, LinkMenuPayload } from './types';
import type { EditStateSetter, SelListSetter } from './useCanvasEdits';
import { t } from '../../../../shared/i18n';

export interface CanvasCreateOptions {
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
    from?: { id: string; port?: FreePort; kind?: FreeEdgeKind }
  ) => void;
  linkMenu: LinkMenuPayload | null;
  closeLinkMenu: () => void;
  onLinkMenu: (id: string) => void;
  isLinkMenuOpen: () => boolean;
  cancelLinkMenuRequest: () => void;
  requestLinkMenu: (payload: LinkMenuPayload) => void;
  cancelHandover: (jobId: string) => void;
  handoverJobs: Record<string, string>;
  handoverStubs: Record<string, { world: FreePoint; from: string; fromPort: FreePort }>;
  /** 会话落位意向（拆分前即只声明/读取/删除、从不写入——按原样保留，行为不变） */
  pendingPlaceRef: MutableRefObject<Record<string, FreePoint>>;
} {
  const { posOf, flashTip, setStickyEdit, setSelNodes, setSelEdges, setSelGroups, onRequestCreate } = options;
  const { linkMenu, consumeLinkMenu, closeLinkMenu, requestLinkMenu, cancelLinkMenuRequest, isLinkMenuOpen } = useCanvasLinkMenu();
  const { handoverJobs, handoverStubs, begin, cancel: cancelHandover, finish, isLive } = useCanvasHandoverJobs();
  const pendingPlaceRef = useRef<Record<string, FreePoint>>({});

  const placeSessionNode = useCallback(
    (sessionId: string, world: FreePoint, from?: { id: string; port?: FreePort; kind?: FreeEdgeKind }): void => {
      const srcPos = from ? posOf(from.id) : undefined;
      const toPort: FreePort = srcPos ? nearestPort(nodeRect(world), srcPos) : 'w';
      updateFreeViewLayout((l) => {
        const nodesNext = { ...l.nodes, [sessionId]: world };
        let edgesNext = l.edges;
        if (from && !findDuplicateEdge(l.edges, from.id, sessionId)) {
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
        void window.api.sessions
          .canvasFork(menu.from)
          .then((r) => {
            placeSessionNode(r.session.id, menu.world, {
              id: menu.from,
              port: menu.fromPort,
              kind: 'fork'
            });
          })
          .catch((err: unknown) => {
            flashTip(err instanceof Error ? err.message : String(err));
          });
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
    [placeSessionNode, posOf, flashTip, setStickyEdit, setSelNodes, setSelEdges, setSelGroups, onRequestCreate, consumeLinkMenu, begin, finish, isLive]
  );

  return {
    placeSessionNode,
    linkMenu,
    closeLinkMenu,
    onLinkMenu,
    isLinkMenuOpen,
    cancelLinkMenuRequest,
    requestLinkMenu,
    cancelHandover,
    handoverJobs,
    handoverStubs,
    pendingPlaceRef
  };
}
