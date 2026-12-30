/**
 * 自由视图画布 · 会话集同步：自动补位 / 修剪（含连线与分组成员）；首次从空到有自动适配取景。
 * 修剪口径是 aliveIds（全量未归档），不是当前过滤后的 items——过滤不得丢掉位置。
 * 从 FreeCanvas.tsx 原样拆出；effect 依赖（aliveKey/visibleKey）与执行时序不变。
 */
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useCanvasLayoutSynchronization } from '../../hooks/useCanvasLayoutSynchronization';
import type { FreePoint } from '../freeViewGeom';
import type { FreeCanvasItem } from './types';

export interface CanvasSyncOptions {
  aliveIds: string[];
  forkParents?: ReadonlyMap<string, string>;
  /** 可见会话 id key（items 变化才重跑选集清洗；与拆分前同口径） */
  visibleKey: string;
  visibleIdSet: ReadonlySet<string>;
  setSelNodes: Dispatch<SetStateAction<string[]>>;
  items: FreeCanvasItem[];
  vpRef: MutableRefObject<HTMLDivElement | null>;
  /** 已落位、尚未出现在会话列表中的 fork 结果。 */
  awaitingForkIds: string[];
  /** 建会话落位意向（与 useCanvasCreate 共享同一 ref） */
  pendingPlaceRef: MutableRefObject<Record<string, FreePoint>>;
}

export function useCanvasSync(options: CanvasSyncOptions): void {
  useCanvasLayoutSynchronization(options);
}
