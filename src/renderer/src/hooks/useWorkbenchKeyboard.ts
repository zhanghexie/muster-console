import { isTerminalTarget, useKeybindingsOptional } from '../keybindings/KeybindingHost';
import { getSetupInteractionLock, overlayDepth } from '../keybindings/overlayStack';
import { useDomEvent } from './useDomEvent';

const COMPOSER = '.agent-composer [role="textbox"], .agent-composer textarea';

function canFocus(element: HTMLElement): boolean {
  return !element.closest('[inert], [hidden], [aria-hidden="true"], [data-h-peek], .xfade:not(.is-shown)') &&
    !element.matches(':disabled, [aria-disabled="true"], [contenteditable="false"]') &&
    (typeof element.checkVisibility !== 'function' || element.checkVisibility({ visibilityProperty: true }));
}

export function focusWorkbenchComposer(root: HTMLElement, page: 'terminal' | 'git', workspaceId?: string | null, sessionId?: string): boolean {
  const visiblePage = root.querySelector(`[data-h-page="${page}"]`);
  const overview = root.querySelector('.scheduler-overview:not([inert])');
  const overviewSlots = Array.from(overview?.querySelectorAll<HTMLElement>('[data-scheduler-workspace]') ?? []);
  const focusedSession = sessionId ? Array.from(visiblePage?.querySelectorAll<HTMLElement>('[data-session-id]') ?? [])
    .find(view => view.dataset.sessionId === sessionId)?.closest('.agent-chat-view, .cli-session-view') : undefined;
  const scope = overview ? overviewSlots.find(slot => slot.dataset.schedulerWorkspace === workspaceId) ?? overviewSlots[0] :
    page === 'terminal' ? root.querySelector('.agent-float-panel.is-open') ?? focusedSession ?? visiblePage : visiblePage;
  const input = Array.from(scope?.querySelectorAll<HTMLElement>(COMPOSER) ?? []).find(canFocus);
  if (input) {
    input.focus({ preventScroll: true });
    return document.activeElement === input;
  }
  const toggle = Array.from(scope?.querySelectorAll<HTMLButtonElement>('.cli-composer-toggle') ?? []).find(canFocus);
  if (!toggle) return false;
  toggle.click();
  return true;
}

export function useWorkbenchKeyboard({ sink, focusComposer, switchPage }: {
  sink: React.RefObject<HTMLElement | null>;
  focusComposer: () => boolean;
  switchPage: (page: 'terminal' | 'git') => boolean;
}): void {
  const recording = useKeybindingsOptional()?.recording ?? false;
  // Bubble after editors and controls get first refusal on Escape.
  useDomEvent(window, 'keydown', event => {
    if (recording || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || overlayDepth() || getSetupInteractionLock() ||
      document.fullscreenElement) return;
    const root = sink.current;
    const active = document.activeElement;
    if (!root || !active) return;
    const atRoot = active === root || active === document.body;
    if (event.key === 'Escape') {
      if (atRoot || isTerminalTarget(active) || active.closest('select, [data-overlay-root]')) return;
      root.focus({ preventScroll: true });
    } else {
      if (!atRoot) return;
      if (event.key === '/') {
        if (!focusComposer()) return;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (!switchPage(event.key === 'ArrowLeft' ? 'terminal' : 'git')) return;
      } else return;
    }
    event.preventDefault();
  });
}
