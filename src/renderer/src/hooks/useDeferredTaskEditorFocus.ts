import { useEffect, type RefObject } from 'react';

/** Focus a newly opened task editor after its dialog has settled, unless focus is already inside. */
export function useDeferredTaskEditorFocus(active: boolean, task: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      if (popup.current || task.current?.closest('[role="dialog"]')?.contains(document.activeElement)) return;
      task.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [active, task, popup]);
}
