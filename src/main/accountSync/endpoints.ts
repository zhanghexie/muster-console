import { BlockList, isIP } from 'node:net';
import { normalizeModelCatalogEndpoint, type PiCatalogView } from '../../shared/piCatalog';
import { digest } from './crypto';

export type CatalogProvider = PiCatalogView['providers'][number];
export interface Destination { target: string; baseUrl?: string }

// Addresses whose meaning depends on the current machine must stay there.
// This is a synchronous format check. Sync never contacts a model endpoint or resolves DNS.
const local = new BlockList();
local.addSubnet('0.0.0.0', 8);
local.addSubnet('127.0.0.0', 8);
local.addSubnet('169.254.0.0', 16);
local.addAddress('::', 'ipv6');
local.addAddress('::1', 'ipv6');
local.addSubnet('fe80::', 10, 'ipv6');

export function portableUrl(input: string): URL | undefined {
  if (input.length > 2048 || !/^https:\/\/[^/?#\\]/i.test(input) || /^https:\/\/[^/]*@/i.test(input) ||
      /[\p{C}\s\\?#{}]/u.test(input)) return;
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port === '0') return;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, '');
  if (!host || host.endsWith('.') || host.includes('..') || /[*{}]|(?:^|\.)(?:localhost|local)$/i.test(host)) return;
  const family = isIP(host);
  if (family && local.check(host, family === 6 ? 'ipv6' : 'ipv4')) return;
  // Reject common credentials embedded in paths, including percent-encoded forms.
  let path: string;
  try { path = decodeURIComponent(url.pathname); } catch { return; }
  if (/[\p{C}\\{}]|(?:^|\/)(?:sk-[a-z0-9_-]{12,}|muster-key:|(?:api[_-]?key|token|access_token)[=/])/iu.test(path)) return;
  return url;
}

/** Keep the original catalog fingerprint for existing encrypted records. */
export function catalogDestination(meta?: CatalogProvider): string | undefined {
  if (!meta?.baseUrl || meta.accountEndpointExample || !meta.authMethods.includes('apiKey')) return;
  const fixed = normalizeModelCatalogEndpoint(meta.baseUrl, meta.api || 'openai-completions');
  return fixed && digest(JSON.stringify([meta.id, fixed]));
}

/** Bind each custom key to one instance, host, port and path. Preserve the user's URL for display and use. */
export function customDestination(id: string, baseUrl: string): string | undefined {
  const url = portableUrl(baseUrl);
  return url && digest(JSON.stringify(['custom-v1', id, url.href.replace(/\/+$/, '')]));
}

export function resolveDestination(id: string, baseUrl: string, meta?: CatalogProvider,
  remote?: Destination): Destination | undefined {
  if (meta && !meta.authMethods.includes('apiKey')) return;
  const custom = customDestination(id, baseUrl);
  if (!custom) return;
  // An endpoint added to the catalog after it was synced should retain its existing binding.
  if (remote?.baseUrl && custom === remote.target) return { target: custom, baseUrl: remote.baseUrl };
  const fixed = catalogDestination(meta);
  if (fixed && meta && normalizeModelCatalogEndpoint(baseUrl, meta.api || 'openai-completions') ===
      normalizeModelCatalogEndpoint(meta.baseUrl!, meta.api || 'openai-completions')) return { target: fixed };
  return { target: custom, baseUrl };
}
