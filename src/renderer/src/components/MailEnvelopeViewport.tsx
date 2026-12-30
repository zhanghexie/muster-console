import React, { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { MAIL_COLLECT_MS } from '../../../shared/mailActivity';
import { MOTION, prefersReducedMotion, usePresence } from './motion';
import { subscribeInteractionPreferences } from '../interactionPreferences';
import { isWebGateway } from '../webGatewayEnvironment';
import { EnvelopePaper, envelopeTimingVars } from './envelope/EnvelopePaper';
import { emptyMailEnvelopeState, mailEnvelopeReducer, mailPreviewDeadline, type MailEnvelopeAction } from './envelope/mailEnvelopeQueue';
import { subscribeMailExpansion } from './envelope/mailExpansion';
import { useExternalEvent } from '../hooks/useExternalEvent';
import { useTimeoutAt } from '../hooks/useTimeoutAfter';
import { useEnvelopeMotion } from './envelope/useEnvelopeMotion';

function documentForeground(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

/** Outgoing previews release their pending writes at launch. Incoming previews follow stored mail. */
export function MailEnvelopeViewport({ mailboxId, enabled = true, showIncoming = true, style }: {
  mailboxId: string; enabled?: boolean; showIncoming?: boolean; style?: React.CSSProperties;
}) {
  const { t, i18n } = useTranslation();
  const viewportId = useId();
  const [state, setState] = useState(emptyMailEnvelopeState);
  const latest = useRef(state);
  const dispatch = useCallback((action: MailEnvelopeAction) => {
    const next = mailEnvelopeReducer(latest.current, action);
    if (next === latest.current) return false;
    latest.current = next;
    setState(next);
    return true;
  }, []);
  const scene = useRef<HTMLDivElement>(null);
  const reduced = useSyncExternalStore(subscribeInteractionPreferences, prefersReducedMotion, () => false);
  const active = state.active;
  const presence = usePresence(enabled && !!active && active.phase !== 'exit', MOTION.exitMs, () => {
    if (active?.phase === 'exit') dispatch({ type: 'next', now: Date.now() });
  });
  const seen = useRef(new Set<string>());
  const done = useCallback((played: boolean) => {
    dispatch(played ? { type: 'motionDone', now: Date.now() } : { type: 'dismiss' });
  }, [dispatch]);
  const commit = useCallback((ids: string[]) => window.api.mailPresentation?.depart(viewportId, ids)
    .then(result => result?.ok === true)
    .catch(error => {
      console.warn('[mailbox] departure could not be confirmed', error);
      return false;
    }) ?? Promise.resolve(false), [viewportId]);
  const departureIds = active?.departureIds;
  const depart = useCallback(() => commit(departureIds ?? []), [commit, departureIds]);
  useEnvelopeMotion(scene, enabled && active?.phase === 'motion', active?.direction ?? 'send', reduced, done,
    departureIds?.length ? depart : undefined);

  useLayoutEffect(() => {
    dispatch({ type: 'reset' });
    seen.current.clear();
    if (!enabled) return;
    const api = isWebGateway() ? undefined : window.api.mailPresentation;
    let registered = false;
    const register = (value: boolean) => {
      if (!api || value === registered) return;
      registered = value;
      void api.setViewport(viewportId, mailboxId, value)
        .then(result => { if (result?.ok === false) console.warn('[mailbox] viewport registration failed', result.error); })
        .catch(error => console.warn('[mailbox] viewport registration failed', error));
    };
    const syncVisibility = () => {
      const visible = documentForeground(), motionReduced = prefersReducedMotion();
      register(visible && !motionReduced);
      if (!visible || (motionReduced && latest.current.active?.departureIds.length)) dispatch({ type: 'reset' });
    };
    const blur = () => { register(false); dispatch({ type: 'reset' }); };
    const pageHide = (event: PageTransitionEvent) => {
      // Main already releases departing documents on navigation/quit. The ensuing
      // visibilitychange must not invoke a viewport handler torn down during quit.
      if (!event.persisted) registered = false;
    };
    const offActivity = window.api.on('messages:activity', letter => {
      if (!documentForeground() || letter.from === letter.to) return;
      const direction = letter.to === mailboxId && showIncoming ? 'receive'
        : letter.from === mailboxId && prefersReducedMotion() ? 'send' : null;
      if (!direction) return;
      const key = `${letter.mailboxWorkspaceId}:${letter.id}`;
      if (seen.current.has(key)) return;
      seen.current.add(key);
      if (seen.current.size > 512) seen.current.delete(seen.current.values().next().value!);
      dispatch({ type: 'arrive', direction, letter, now: Date.now() });
    });
    const offDeparture = api && window.api.on('messages:departure', ({ requestId, viewportId: target, letter }) => {
      if (target !== viewportId) return;
      const accepted = letter.from === mailboxId && documentForeground() && !prefersReducedMotion() &&
        dispatch({ type: 'arrive', direction: 'send', letter, departureId: requestId, now: Date.now() });
      if (!accepted) void commit([requestId]);
    });
    const offPreferences = subscribeInteractionPreferences(syncVisibility);
    window.addEventListener('focus', syncVisibility);
    window.addEventListener('blur', blur);
    window.addEventListener('pagehide', pageHide);
    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
    return () => {
      offActivity();
      offDeparture?.();
      offPreferences();
      window.removeEventListener('focus', syncVisibility);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pagehide', pageHide);
      document.removeEventListener('visibilitychange', syncVisibility);
      register(false);
    };
  }, [enabled, showIncoming, mailboxId, viewportId, commit, dispatch]);

  // A stored envelope can yield to its reader. Never interrupt a pending departure.
  useExternalEvent(enabled && active && !active.departureIds.length ? subscribeMailExpansion : null, ({ direction, source }) => {
    if (active?.direction !== direction || active.phase === 'exit') return;
    if (!active.letters.some(letter => letter.id === source.messageId && letter.from === source.from
      && letter.mailboxWorkspaceId === source.mailboxWorkspaceId)) return;
    dispatch(active.phase === 'collect' ? { type: 'next', now: Date.now() } : { type: 'dismiss' });
  });

  const deadline = enabled && active && active.phase === 'collect' ? active.firstAt + MAIL_COLLECT_MS
    : enabled && active && active.phase === 'preview' ? mailPreviewDeadline(active) : null;
  useTimeoutAt(deadline, () => {
    if (!active || latest.current.active !== active) return;
    if (active.phase === 'collect' && reduced) dispatch({ type: 'motionDone', now: Date.now() });
    else if (active.phase === 'preview' && (active.direction === 'receive' || reduced)) dispatch({ type: 'dismiss' });
    else dispatch({ type: 'begin' });
  }, active);

  if (!enabled || !active || !presence.mounted) return null;
  // One address on the front envelope, even when a burst contains several peers.
  const participants = (side: 'from' | 'to') => {
    const names = active.letters.map(letter => {
      const id = letter[side];
      const name = side === 'from' ? letter.fromName : letter.toName;
      return id.startsWith('orchestrator:') && (side === 'to' || name === t('调度', { lng: 'zh-CN' })) ? t('调度') : name || id;
    });
    return [...new Set(names)].join(i18n.resolvedLanguage?.startsWith('en') ? ', ' : '、');
  };
  const from = participants('from'), to = participants('to');
  const route = <div className="mail-letter-route" role="status" aria-label={t('{{from}} 寄给 {{to}}', { from, to })}>
    <span dir="auto">{from}</span><span aria-hidden="true">→</span><span dir="auto">{to}</span>
  </div>;
  return <div className="mail-envelope-viewport" style={{ ...style, zIndex: 20 }} data-mailbox-id={mailboxId}>
    <div className="mail-envelope-presence mp-panel" {...presence.spread}>
      <div ref={scene} className="mail-envelope-scene" style={envelopeTimingVars}
        data-direction={active.direction} data-phase={active.phase} data-count={active.count}
        data-running={active.phase === 'motion'} data-playing={active.phase === 'collect' ? 'true' : active.phase === 'preview' ? 'false' : undefined}>
        {[...active.letters].reverse().map((letter, i) => <div className="mail-envelope-page" key={letter.id}
          style={{ '--mail-depth': active.letters.length - i - 1 } as React.CSSProperties}>
          <EnvelopePaper address={i === active.letters.length - 1 ? route : undefined} />
        </div>)}
      </div>
    </div>
  </div>;
}
