/**
 * 主进程/渲染进程反压与流量止血信号总线（零外部依赖，避免循环导入）：
 * 维护三个相互独立且互不覆盖清零的压力源，对外综合压力取 max(renderer, eventLoop, resource)：
 * - renderer：主窗口触发 BrowserWindow `unresponsive` 时上报 `critical`；
 * - eventLoop：主进程事件循环看门狗检测到持续阻塞（>200ms）时上报 `elevated`；
 * - resource：进程级资源看护器在 RSS / 子进程内存 / 持续高 CPU 超限时上报 `elevated` 或 `critical`；
 * - normal：三源全部恢复常规低延迟节奏，触发监听器排空暂缓队列。
 */

export type PressureLevel = 'normal' | 'elevated' | 'critical';

const PRESSURE_RANK: Record<PressureLevel, number> = {
  normal: 0,
  elevated: 1,
  critical: 2
};

let rendererUnresponsive = false;
let mainLoopPressured = false;
let resourcePressure: PressureLevel = 'normal';
const listeners = new Set<(level: PressureLevel) => void>();

function maxPressure(a: PressureLevel, b: PressureLevel): PressureLevel {
  return PRESSURE_RANK[a] >= PRESSURE_RANK[b] ? a : b;
}

export function getPressureLevel(): PressureLevel {
  const rendererLevel: PressureLevel = rendererUnresponsive ? 'critical' : 'normal';
  const loopLevel: PressureLevel = mainLoopPressured ? 'elevated' : 'normal';
  return maxPressure(maxPressure(rendererLevel, loopLevel), resourcePressure);
}

export function isBackpressured(): boolean {
  return getPressureLevel() !== 'normal';
}

export function isRendererUnresponsive(): boolean {
  return rendererUnresponsive;
}

export function getResourcePressure(): PressureLevel {
  return resourcePressure;
}

function notifyIfChanged(prev: PressureLevel): void {
  const next = getPressureLevel();
  if (next === prev) return;
  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch {
      /* 单个订阅方异常不得阻断其他流量止血订阅 */
    }
  }
}

export function setRendererUnresponsive(unresponsive: boolean): void {
  const prev = getPressureLevel();
  rendererUnresponsive = unresponsive;
  notifyIfChanged(prev);
}

export function setMainLoopPressured(pressured: boolean): void {
  const prev = getPressureLevel();
  mainLoopPressured = pressured;
  notifyIfChanged(prev);
}

export function setResourcePressure(level: PressureLevel): void {
  const prev = getPressureLevel();
  resourcePressure = level;
  notifyIfChanged(prev);
}

export function subscribePressure(listener: (level: PressureLevel) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetBackpressureForTest(): void {
  rendererUnresponsive = false;
  mainLoopPressured = false;
  resourcePressure = 'normal';
}
