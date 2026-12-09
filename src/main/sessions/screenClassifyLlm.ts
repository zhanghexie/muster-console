/**
 * 无头 LLM 读屏：一次非流式短补全，不进调度对话、不拉 Worker。
 */
import type { OpenAIConfig } from '../../shared/types';
import type { SessionPhaseKind } from '../../shared/types';
import { parseScreenClassifyOutput, SCREEN_CLASSIFY_MAX_CHARS } from '../../shared/screenClassify';
import { usableLlmModelId } from '../../shared/llmModelSelection';
import { chatCompletionOutputLimit, fetchChatCompletion } from '../agent/openaiChatCompletions';
import { providerSessionHeaders } from '../agent/providerSessionHeaders';

/** 读屏是后台旁路，超时就当 unknown，别把生命周期轮询拖住 */
const CLASSIFY_TIMEOUT_MS = 12_000;

const SYSTEM = `You classify a coding-agent terminal screen (plain text).
Reply with exactly one token: idle | needs_you | done | unknown
- idle: ordinary conversation ended or the agent is awaiting a new task
- needs_you: the user must supply input, make a decision, grant permission or accept delivery
- done: an explicit task was delivered and verified, with no user action pending
- unknown: cannot tell`;

export async function classifyTerminalScreen(
  cfg: OpenAIConfig,
  screenText: string,
  signal?: AbortSignal
): Promise<SessionPhaseKind | 'unknown'> {
  const key = cfg.apiKey?.trim();
  const base = (cfg.baseUrl || '').trim().replace(/\/+$/, '');
  if (!key || !base) return 'unknown';
  // 占位名（default/undefined）与空串不是可用模型：宁可整档跳过，也不出网换一个 404。
  const model = usableLlmModelId(cfg.model);
  if (!model) {
    console.warn(`[sessions] screen classify skipped: no usable text model configured (model=${JSON.stringify(cfg.model ?? '')})`);
    return 'unknown';
  }
  const url = /\/v\d+$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const text = screenText.slice(-SCREEN_CLASSIFY_MAX_CHARS);
  const ac = new AbortController();
  const abort = () => ac.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => ac.abort(), CLASSIFY_TIMEOUT_MS);
  try {
    ac.signal.throwIfAborted();
    // 走既有实现：网关若拒 max_tokens，它只切一次 max_completion_tokens，401/超时照旧上抛。
    const { response: res } = await fetchChatCompletion(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'api-key': key,
          // opencode.ai 系缺 `x-opencode-session` 会被 400 MissingSessionID，其它域不加
          ...providerSessionHeaders(base)
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: text || '(empty screen)' }
          ],
          // 官方端点只认 max_completion_tokens；旧字段会被 400 拒掉。
          ...chatCompletionOutputLimit(base, 8),
          stream: false
        }),
        signal: ac.signal
      },
      {
        limit: 8,
        onRetry: () => {
          console.warn('[sessions] screen classify: endpoint rejected max_tokens, retrying once with max_completion_tokens');
        }
      }
    );
    if (!res.ok) throw new Error(`classify HTTP ${res.status}`);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content ?? '';
    return parseScreenClassifyOutput(content);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
