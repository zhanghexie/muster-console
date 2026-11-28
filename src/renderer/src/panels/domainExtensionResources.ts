import { useEffect, type RefObject } from 'react';
import { getResolvedAppearance, subscribeAppearance } from '../theme';
import { getUiFontStylesheets, subscribeUiFont } from '../uiFont';
import { getResolvedLocale, subscribeLocale } from '../../../shared/i18n';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { useScopedState } from '../hooks/useScopedState';
import { getWebGatewayStatus } from '../webGatewayStatus';

export type DomainPanelView = {
  token: string;
  identity?: { extensionInstanceId?: string; surfaceId?: string; sourceRootId?: string };
  manifest: { name: string; icon?: string; version?: string; permissions?: string[]; theme?: { accent?: string; tokens?: Record<string, string> }; surface: { entry?: string } };
  entry: string;
  sessionId?: string;
};

export function readDomainExtensionAppearance(): { theme: Record<string, string>; colorScheme: string; fontStylesheets: string[]; revision: number; locale: string } {
  const appearance = getResolvedAppearance();
  return { theme: { ...appearance.cssVars }, colorScheme: appearance.appearance, fontStylesheets: getUiFontStylesheets(), revision: appearance.revision, locale: getResolvedLocale() };
}

type OpenInput = Parameters<typeof window.api.extensionSurface.openExtension>[0];

/** Acquire the native extension token and release it when its surface is gone. */
export function useDomainExtensionView(input: OpenInput, connected: boolean, reportError: (text: string) => void) {
  const [view, setView] = useScopedState<DomainPanelView | null>([input, connected], null);
  const requests = useRequestOwner(connected ? input : null);
  useEffect(() => {
    if (!connected) return;
    const generation = requests.begin();
    let token: string | undefined;
    const close = (id: string): void => {
      if (getWebGatewayStatus().connected) void window.api.extensionSurface.closeExtension(id).catch(() => {});
    };
    void window.api.extensionSurface.openExtension(input).then(value => {
      const opened = value as unknown as DomainPanelView;
      token = opened.token;
      if (!requests.isCurrent(generation)) close(token);
      else setView(opened);
    }).catch(error => { if (requests.isCurrent(generation)) reportError(String(error)); });
    return () => {
      requests.invalidate();
      if (token) close(token);
    };
  }, [input, connected, reportError, requests, setView]);
  return [view, setView] as const;
}

export function useDomainExtensionPresentation(token: string | undefined, frame: RefObject<HTMLIFrameElement>,
  placement: 'window' | 'center' | 'tab' | null, reportError: (text: string) => void): void {
  useEffect(() => {
    if (!token) return;
    const publish = (): void => {
      const appearance = readDomainExtensionAppearance();
      frame.current?.contentWindow?.postMessage({ __ma: true, type: 'appearance', ...appearance }, '*');
      void window.api.workbench.panelAppearance({ token, appearance }).catch(() => {});
    };
    publish();
    const stopAppearance = subscribeAppearance(publish), stopFont = subscribeUiFont(publish), stopLocale = subscribeLocale(publish);
    return () => { stopAppearance(); stopFont(); stopLocale(); };
  }, [token, frame]);
  const nativePlacement = placement === 'tab' ? 'center' : placement;
  useAsyncQuery(token && nativePlacement ? [token, nativePlacement] : null, () =>
    window.api.workbench.panelPlacement({ token: token!, placement: nativePlacement! }), error => reportError(String(error)));
}
