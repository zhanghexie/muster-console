import { hPageOf, subscribePeekPointer, type PeekPage } from '../browserPointer';
import { useDomEvent } from './useDomEvent';
import { useExternalEvent } from './useExternalEvent';

/**
 * 虚拟屏切页的唯一入口：点击 / 悬停另一屏即激活它。
 *
 * 只按真实 DOM 判定手势落在哪一屏（页根带 `data-h-page`）：内容可能经 portal 渲染在另一屏
 * （固定到右侧的会话 / 工具、右侧扩展标签），React 合成事件按组件树冒泡、enter/leave 按组件树
 * 计算，都会把它算到原组件所在的屏。因此在 `.h-strip` 上挂原生监听，面板无需任何接线。
 * 当前屏上的点击与悬停天然无效（alreadyThere），不需要排除控件。
 *
 * iframe / webview 会吞掉宿主指针事件，露条态由覆盖层经 dispatchPeekPointer 转入同一入口，
 * 覆盖层所在屏同样按 DOM 解析（见 browserPointer.ts）。
 */

export interface PageActivationOptions {
  hDock: PeekPage;
  narrow: boolean;
  /** 程序化切页后的静默截止时间（跳转瞬间的跟随 click 不算切页手势） */
  suppressUntil: { readonly current: number };
  clickHSwitch: (alreadyThere: boolean, apply: () => void) => void;
  armHSwitch: (alreadyThere: boolean, apply: () => void) => void;
  clearHTimer: () => void;
  show: Record<PeekPage, () => void>;
}

export function usePageActivation(strip: HTMLElement | null, options: PageActivationOptions): void {
  const activate = (page: PeekPage): void => {
    options.clearHTimer();
    options.clickHSwitch(options.hDock === page, options.show[page]);
  };
  const hover = (page: PeekPage): void => {
    options.armHSwitch(options.hDock === page, options.show[page]);
  };
  useExternalEvent(subscribePeekPointer, ({ type, page }) => {
    // 窄屏是抽屉；覆盖层的 pointerdown 是一次新手势，可立即激活。
    if (options.narrow) return;
    if (type === 'down') activate(page);
    else hover(page);
  });
  useDomEvent(strip, 'click', event => {
    if (Date.now() < options.suppressUntil.current) return;
    const page = hPageOf(event.target);
    if (page) activate(page);
  });
  useDomEvent(strip, 'pointerover', event => {
    const page = hPageOf(event.target);
    if (page === hPageOf(event.relatedTarget)) return;
    if (page) hover(page);
    else options.clearHTimer();
  });
  useDomEvent(strip, 'pointerout', event => {
    if (!hPageOf(event.relatedTarget)) options.clearHTimer();
  });
}
