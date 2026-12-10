import { prefersReducedMotion } from '../components/motion';

export type StagePanelBounds = { layer: HTMLElement; bounds: DOMRect };

export function captureStagePanelBounds(track: HTMLElement | null): StagePanelBounds[] {
  if (!track || prefersReducedMotion()) return [];
  return Array.from(track.querySelectorAll<HTMLElement>(
    ':scope > .scheduler-overview-slot:not([hidden]) > .scheduler-overview-panel-motion'
  ), layer => ({
    layer,
    bounds: layer.getBoundingClientRect()
  }));
}

/** Keep the painted rectangle in place at the layout commit, including mid-flight. */
export function animateStageLayout(track: HTMLElement, before: StagePanelBounds[], positionScroll: () => void): (() => void) | undefined {
  if (!before.length || prefersReducedMotion()) {
    positionScroll();
    return;
  }
  track.dataset.stageMotion = 'prepare';
  const scroller = track.parentElement;
  track.toggleAttribute('data-stage-fits', !track.hasAttribute('data-stage-manager')
    && !!scroller && scroller.scrollWidth <= scroller.clientWidth);
  positionScroll();
  const moves = before.flatMap(({ layer, bounds }) => {
    const slot = layer.parentElement;
    if (!slot || !track.contains(layer)) return [];
    const target = slot.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !target.width || !target.height) return [];
    const x = bounds.left - target.left;
    const y = bounds.top - target.top;
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5
      && Math.abs(bounds.width - target.width) < 0.5 && Math.abs(bounds.height - target.height) < 0.5) return [];
    const scaleX = bounds.width / target.width;
    const scaleY = bounds.height / target.height;
    return [{ layer, transform: `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})` }];
  });
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    delete track.dataset.stageMotion;
    delete track.dataset.stageFits;
    for (const { layer } of moves) delete layer.dataset.stageMoving;
  };
  if (!moves.length) {
    finish();
    return;
  }

  for (const { layer, transform } of moves) {
    layer.dataset.stageMoving = '';
    layer.style.setProperty('--scheduler-stage-invert', transform);
  }
  void track.offsetWidth;
  track.dataset.stageMotion = 'play';
  for (const { layer } of moves) layer.style.removeProperty('--scheduler-stage-invert');
  const transitions = moves.flatMap(({ layer }) => layer.getAnimations?.() ?? []);
  if (!transitions.length) {
    finish();
    return;
  }
  void Promise.allSettled(transitions.map(transition => transition.finished)).then(finish);
  return () => {
    if (finished) return;
    finish();
    // Removing the transition rule can leave its interpolated transform applied.
    // Release it before the next layout is measured. Its drawing was captured by the click.
    for (const transition of transitions) transition.cancel();
  };
}
