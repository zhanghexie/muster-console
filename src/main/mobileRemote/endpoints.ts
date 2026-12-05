import { MOBILE_CONNECT_PATH } from '../../../packages/mobile-protocol';
import { parseSignalEndpoint } from '../../../packages/mobile-protocol/wire';

/** Advertise reachable interfaces for wildcard binds, and only the bound address for explicit binds. */
export function mobileSignalEndpoints(bindAddress: string, port: number, interfaces: readonly string[]): string[] {
  const wildcard = bindAddress === '0.0.0.0' || bindAddress === '::';
  const addresses = wildcard ? [...interfaces, '127.0.0.1'] : [bindAddress];
  const endpoints = new Set<string>();
  for (const address of addresses) {
    const hostname = address.includes(':') ? `[${address}]` : address;
    const endpoint = parseSignalEndpoint(`http://${hostname}:${port}${MOBILE_CONNECT_PATH}`);
    if (endpoint) endpoints.add(endpoint);
  }
  return [...endpoints].slice(0, 8);
}
