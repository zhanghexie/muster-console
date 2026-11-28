import { useEffect, type RefObject } from 'react';
import { subscribeAppearance } from '../theme';
import type { AppOperation } from '../../../shared/agentApps';

/** Synchronize committed locale, presentation and theme into a ready sandboxed frame. */
export function usePhoneFramePresentation(frame: RefObject<HTMLIFrameElement>, ready: boolean, token: string, locale: string, labels: { readTimeout: string; useAppActions: string }, presentation: { entityId?: string; operation?: AppOperation; revision: number }): void {
  useEffect(() => {
    if (!ready) return;
    frame.current?.contentWindow?.postMessage({ phoneApp: token, type: 'locale', locale, labels }, '*');
  }, [frame, ready, token, locale, labels.readTimeout, labels.useAppActions]);
  useEffect(() => {
    if (!ready) return;
    const publish = () => {
      if (!frame.current) return;
      const style = getComputedStyle(frame.current);
      const theme = Object.fromEntries(['--phone-bg', '--phone-fg', '--phone-muted', '--phone-accent', '--dur-micro', '--dur-panel', '--dur-exit', '--ease-standard'].map(key => [key, style.getPropertyValue(key)]));
      frame.current.contentWindow?.postMessage({ phoneApp: token, type: 'present', theme, presentation }, '*');
    };
    publish();
    return subscribeAppearance(publish);
  }, [frame, ready, token, presentation.entityId, presentation.operation, presentation.revision]);
}
