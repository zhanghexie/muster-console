import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type MobileNetworkRoute = string | null;

interface NativeNetworkRoutes {
  getDefaultNetworkRoute?(): unknown;
  addListener(event: 'onNetworkRouteChanged', listener: (event: { available?: unknown; token?: unknown }) => void): { remove(): void };
}

function nativeNetworkRoutes(): NativeNetworkRoutes | undefined {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return undefined;
  const module = requireOptionalNativeModule<NativeNetworkRoutes>(
    Platform.OS === 'ios' ? 'MusterNetworkRoute' : 'MusterRemoteConnection'
  );
  return typeof module?.getDefaultNetworkRoute === 'function' ? module : undefined;
}

/** Null is an observed offline route. Undefined means the native route is unavailable. */
export function getMobileNetworkRoute(): MobileNetworkRoute | undefined {
  try {
    const route = nativeNetworkRoutes()?.getDefaultNetworkRoute?.();
    if (route === null || (typeof route === 'string' && route.length > 0)) return route;
  } catch { /* Legacy builds and briefly unavailable system state use the normal reconnect path. */ }
  return undefined;
}

export function subscribeMobileNetworkRoute(listener: (route: MobileNetworkRoute) => void): () => void {
  try {
    const subscription = nativeNetworkRoutes()?.addListener('onNetworkRouteChanged', ({ available, token }) => {
      if (available === false) listener(null);
      if (available === true && typeof token === 'string' && token.length > 0) listener(token);
    });
    return () => subscription?.remove();
  } catch {
    return () => {};
  }
}
