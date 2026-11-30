import { describe, expect, it, vi } from 'vitest';
import { initialCompactBreakerState } from '../../../src/shared/compactBreaker';
import type { AutoCompactConfig } from '../../../src/shared/autoCompact';
import type { OrchestratorHost } from '../../../src/main/agent/orchestrator/internal';
import { maybeAutoCompact, maybeIdleMicrocompact } from '../../../src/main/agent/orchestrator/compaction';

vi.mock('../../../src/main/agent/providers/piProvider', () => ({ compactOrchestratorSession: vi.fn() }));

function fixture(autoCompact?: AutoCompactConfig) {
  const message = (id: number) => ({
    role: 'toolResult', toolName: 'host_sessions_observe', toolCallId: String(id),
    content: [{ type: 'text', text: 'x'.repeat(4_000) }]
  });
  const entries = Array.from({ length: 8 }, (_, i) => ({
    sourceEntry: { type: 'message', message: message(i) }, messages: [message(i)]
  }));
  const buildSessionProjection = vi.fn(() => ({ entries }));
  const bucket = {
    busy: false, queue: [], compactBreaker: initialCompactBreakerState(),
    lastTurnCompletedAt: Date.now() - 31 * 60_000,
    piSession: { sessionManager: { buildSessionProjection }, getContextUsage: () => ({ tokens: 60_000, contextWindow: 100_000 }) }
  };
  const compactSession = vi.fn(async () => ({ ok: true }));
  const host = {
    buckets: new Map([['ws', bucket]]), ctx: { config: { get: () => ({ autoCompact }) } }, compactSession
  } as unknown as OrchestratorHost;
  return { host, entries, buildSessionProjection, compactSession };
}

describe('调度宿主微压缩', () => {
  it('在默认 60% 边界按 Pi 当前投影中的轮询正文触发', () => {
    const { host, entries, compactSession } = fixture();
    maybeAutoCompact(host, 'ws');
    expect(compactSession).toHaveBeenCalledExactlyOnceWith('ws', expect.stringContaining('host.sessions.observe'), { source: 'auto' });
    compactSession.mockClear();
    for (const row of entries) row.messages[0].content[0].text = '已摘录';
    maybeAutoCompact(host, 'ws');
    expect(compactSession).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, true],
    [{ enabled: false }, false],
    [{ enabled: true, micro: { enabled: false } }, false]
  ] as const)('空闲唤醒遵守配置 %j', async (config, enabled) => {
    const { host, buildSessionProjection, compactSession } = fixture(config);
    await maybeIdleMicrocompact(host, 'ws');
    expect(buildSessionProjection).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(compactSession).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });
});
