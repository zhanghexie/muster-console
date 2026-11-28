import { useEffect, type RefObject } from 'react';

/** Locate a lazy settings item, reveal its details and briefly mark it. */
export function useSettingsItemFocus(root: RefObject<HTMLElement | null>, focus: { id: string; n: number } | null, tab: unknown, ready: boolean, setupGuide: unknown): void {
  useEffect(() => {
    if (!focus) return;
    let cancelled = false;
    let timer = 0;
    let highlighted: HTMLElement | undefined;
    const deadline = Date.now() + 3000;
    const tick = (): void => {
      if (cancelled) return;
      const el = root.current?.querySelector(`[data-settings-item="${CSS.escape(focus.id)}"]`);
      if (el instanceof HTMLElement) {
        const details = el.closest('details');
        if (details) details.open = true;
        if (el instanceof HTMLDetailsElement) el.open = true;
        const heading = el.querySelector(':scope > :is(.s-sec-h, .settings-subgroup-heading)');
        (heading ?? el).scrollIntoView({ block: 'center', behavior: 'instant' });
        if (setupGuide === 'model' && focus.id === 'agent-provider-enabled') el.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus({ preventScroll: true });
        highlighted = el;
        el.classList.add('is-settings-flash');
        timer = window.setTimeout(() => { if (!cancelled) el.classList.remove('is-settings-flash'); }, 1600);
      } else if (Date.now() < deadline) timer = window.setTimeout(tick, 50);
    };
    timer = window.setTimeout(tick, 0);
    return () => { cancelled = true; window.clearTimeout(timer); highlighted?.classList.remove('is-settings-flash'); };
  }, [root, focus, tab, ready, setupGuide]);
}
