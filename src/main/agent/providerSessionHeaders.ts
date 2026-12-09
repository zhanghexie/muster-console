/**
 * OpenCode 路由头：opencode.ai 系供应商的每个请求都必须带 `x-opencode-session`，
 * 缺失时服务端直接回 400 MissingSessionID（不是鉴权错误，设置页会误报「不可用」）。
 * 驱动层由 pi-ai 注入真实对话会话 id；本仓自建 fetch（连通性探针、划词、读屏、档位探测）
 * 没有对话上下文，用进程级稳定 id 代替：同一进程内所有请求共用一个 id，重启后换新。
 */
import { randomUUID } from 'node:crypto';

export const OPENCODE_SESSION_HEADER = 'x-opencode-session';
/** 无真实会话 id 时的替代值：模块加载时生成，进程内稳定、跨进程不重复 */
export const RUNTIME_SESSION_ID = randomUUID();

/** baseUrl 可能不带协议（划词配置允许 `host:port`），逐种写法解析出主机名 */
function endpointHost(baseUrl: string): string | undefined {
  const text = baseUrl.trim();
  if (!text) return;
  for (const candidate of [text, `https://${text}`]) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const host = url.hostname.replace(/\.+$/, '').toLowerCase();
    if (host) return host;
  }
}

/** 只认 opencode.ai 及其子域：`evil-opencode.ai`、`opencode.ai.evil.com` 都不算 */
export function isOpencodeEndpoint(baseUrl: string): boolean {
  const host = endpointHost(baseUrl);
  return host !== undefined && (host === 'opencode.ai' || host.endsWith('.opencode.ai'));
}

/** 仅 opencode.ai 域返回该头，其它供应商一个字段都不加（不把无关头发给第三方） */
export function providerSessionHeaders(baseUrl: string, sessionId?: string): Record<string, string> {
  if (!isOpencodeEndpoint(baseUrl)) return {};
  return { [OPENCODE_SESSION_HEADER]: sessionId?.trim() || RUNTIME_SESSION_ID };
}

/** 已有该头（大小写不敏感）时原样返回，保证同一请求不出现重复头 */
export function mergeProviderSessionHeaders(
  headers: Record<string, string>,
  baseUrl: string,
  sessionId?: string
): Record<string, string> {
  const extra = providerSessionHeaders(baseUrl, sessionId);
  if (!Object.keys(extra).length) return headers;
  if (Object.keys(headers).some(key => key.toLowerCase() === OPENCODE_SESSION_HEADER)) return headers;
  return { ...headers, ...extra };
}

/** 与 fetch 的 init.headers 同形（node 侧无 DOM lib，HeadersInit 不是全局名） */
type HeaderInput = NonNullable<RequestInit['headers']>;

function hasSessionHeader(headers: HeaderInput | undefined): boolean {
  if (!headers) return false;
  if (Array.isArray(headers)) return headers.some(([key]) => key.toLowerCase() === OPENCODE_SESSION_HEADER);
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.has(OPENCODE_SESSION_HEADER);
  return Object.keys(headers).some(key => key.toLowerCase() === OPENCODE_SESSION_HEADER);
}

function withSessionHeader(headers: HeaderInput | undefined, extra: Record<string, string>): HeaderInput {
  if (!headers) return extra;
  if (Array.isArray(headers)) return [...headers, ...Object.entries(extra)];
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const merged = new Headers(headers);
    for (const [key, value] of Object.entries(extra)) merged.set(key, value);
    return merged;
  }
  return { ...headers, ...extra };
}

/**
 * 包装调用方注入的 fetch（模型目录等自带 headers 构造的内部请求）：
 * 非 opencode 域原样返回，opencode 域在每次调用的 init.headers 上补头，已有则不重复。
 */
export function withProviderSessionHeaders(request: typeof fetch, baseUrl: string, sessionId?: string): typeof fetch {
  const extra = providerSessionHeaders(baseUrl, sessionId);
  if (!Object.keys(extra).length) return request;
  return async (input, init) => {
    if (hasSessionHeader(init?.headers)) return request(input, init);
    return request(input, { ...init, headers: withSessionHeader(init?.headers, extra) });
  };
}
