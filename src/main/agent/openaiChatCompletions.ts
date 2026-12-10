import { normalizePiBaseUrl } from '../../shared/piCatalog';

export function isOfficialOpenAiEndpoint(baseUrl: string): boolean {
  if (!baseUrl.trim()) return false;
  return URL.parse(normalizePiBaseUrl(baseUrl))?.href === 'https://api.openai.com/v1';
}

export function chatCompletionOutputLimit(baseUrl: string, limit: number) {
  return isOfficialOpenAiEndpoint(baseUrl) ? { max_completion_tokens: limit } : { max_tokens: limit };
}

export function redactLlmKey(text: string, key: string): string {
  return key ? text.replaceAll(key, '••••') : text;
}

export function readOpenAiError(body: string): { code?: string; param?: string } | undefined {
  try { return JSON.parse(body)?.error; }
  catch { return undefined; }
}

/** Switch the budget field once after a gateway explicitly rejects the legacy field. */
export async function fetchChatCompletion(
  url: string,
  init: RequestInit & { body: string },
  probe?: { limit: number; onRetry: (body: string) => void }
): Promise<{ response: Response; errorBody?: string }> {
  const response = await fetch(url, init);
  if (response.status !== 400) return { response };
  const errorBody = await response.text().catch(() => '');
  const error = readOpenAiError(errorBody);
  if (error?.code !== 'unsupported_parameter' || error.param !== 'max_tokens') return { response, errorBody };

  const { max_tokens: legacyLimit, ...payload } = JSON.parse(init.body);
  const limit = legacyLimit ?? probe?.limit;
  if (typeof limit !== 'number' || 'max_completion_tokens' in payload) return { response, errorBody };
  init.signal?.throwIfAborted();
  probe?.onRetry(errorBody);
  console.info('[llm] HTTP 400 unsupported_parameter max_tokens. Retrying once with max_completion_tokens');
  return { response: await fetch(url, { ...init, body: JSON.stringify({ ...payload, max_completion_tokens: limit }) }) };
}
