import React, { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDurationMs } from '../chatSurface/harnessAnnotations';
import { bindThinkingIndicator } from '../chatSurface/thinkingIndicatorMotion';
import { prefersReducedMotionPreference, subscribeInteractionPreferences } from '../interactionPreferences';
import { ThinkingActivityIcon } from './ActivityIcons';
import { MOTION, usePresence } from './motion';

export function ThinkingIndicator({ text, durationMs, afterBadge }: {
  text: string;
  durationMs: number | null;
  afterBadge?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const viewportRef = React.useRef<HTMLSpanElement>(null);
  const trackRef = React.useRef<HTMLSpanElement>(null);
  const binding = React.useRef<ReturnType<typeof bindThinkingIndicator>>();
  const [drained, setDrained] = React.useState(durationMs !== null);
  const reduced = useSyncExternalStore(subscribeInteractionPreferences, prefersReducedMotionPreference, () => false);
  const done = durationMs !== null;
  const showBadge = done && (drained || reduced);
  const presence = usePresence(!showBadge, MOTION.exitMs);

  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track || drained) return;
    if (reduced || typeof ResizeObserver === 'undefined') {
      viewport.dataset.mode = 'waiting';
      return;
    }
    const controller = bindThinkingIndicator(viewport, track, () => setDrained(true));
    binding.current = controller;
    return () => {
      controller.dispose();
      binding.current = undefined;
    };
  }, [reduced, drained]);

  React.useLayoutEffect(() => {
    if (binding.current) binding.current.receive(text, done);
    else if (done) setDrained(true);
  }, [text, done, reduced]);

  const badge = done ? t('已思考 · {{duration}}', { duration: formatDurationMs(durationMs, 's') }) : '';
  return <span className="thinking-indicator" data-complete={showBadge || undefined}>
    <span className="thinking-indicator-status" role="status" aria-label={showBadge ? badge : t('思考中')}>
      {showBadge ? badge : t('思考中…')}
    </span>
    {presence.mounted && <span className="thinking-indicator-live mp-scrim" {...presence.spread} aria-hidden="true">
      <ThinkingActivityIcon active />
      <span className="thinking-indicator-channel">
        <span className="thinking-live-text" ref={viewportRef} data-mode="waiting">
          <span className="thinking-indicator-waiting">{t('思考中…')}</span>
          <span className="thinking-live-content" ref={trackRef} />
        </span>
        <span className="thinking-indicator-band" />
      </span>
    </span>}
    <span className="thinking-indicator-result">
      <span className="thinking-indicator-badge" aria-hidden="true">{badge}</span>
      {showBadge && afterBadge ? <span className="thinking-indicator-after">{afterBadge}</span> : null}
    </span>
  </span>;
}
