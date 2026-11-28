import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CHAT_SEARCH_MAX_HITS, type ChatSearchHit } from '../../../shared/chatSearch';
import { t } from '../../../shared/i18n';
import { runtimeSurface, type SessionMeta, type AgentRuntimeEntry } from '../../../shared/types';
import { dispatchFindId, isDispatchFindId, type ChatFindScope } from './chatFindRegistry';

const ALL_DEBOUNCE_MS = 150;
const EMPTY_HITS: ChatSearchHit[] = [];

/** Own debounced native history searches and cancel both IPC domains on scope changes. */
export function useChatHistorySearch(opts: {
  scope: ChatFindScope; query: string; searching: boolean; workspaceId?: string; findId: string;
  historyIncomplete?: boolean; sessionId: string; sessionName: string; surfaceKind: 'dispatch' | 'gui-session';
  sessions: SessionMeta[]; runtimes: AgentRuntimeEntry[];
}) {
  const { scope, query, searching, findId } = opts;
  const EMPTY_REMOTE = { hits: EMPTY_HITS, failedSessions: 0, truncated: false, query: '', currentId: '' } as const;
  const [remote, setRemote] = useState<{
    hits: ChatSearchHit[];
    failedSessions: number;
    truncated: boolean;
    query: string;
    currentId: string;
  }>(EMPTY_REMOTE);
  const fetchGen = useRef(0);

  // 拉取防抖只在 query/scope/open 变化时重排：sessions/runtimes 引用随会话状态 tick
  // 高频更换，进依赖会把 150ms 防抖无限推迟——定时器触发时经 ref 读最新值。
  const sessionsRef = useRef(opts.sessions);
  const runtimesRef = useRef(opts.runtimes);

  useLayoutEffect(() => { sessionsRef.current = opts.sessions; runtimesRef.current = opts.runtimes; }, [opts.sessions, opts.runtimes]);
  useEffect(() => {
    const gen = ++fetchGen.current;
    if ((scope !== 'all' && !opts.historyIncomplete) || !query.trim() || !searching) {
      setRemote(EMPTY_REMOTE);
      return;
    }
    setRemote(EMPTY_REMOTE);
    const requestId = crypto.randomUUID();
    let active = true;
    const timer = window.setTimeout(() => {
      void loadAllSessionHits({
        query: query,
        workspaceId: opts.workspaceId,
        sessions: sessionsRef.current,
        runtimes: runtimesRef.current,
        skipId: findId,
        requestId,
        active: () => active,
        all: scope === 'all',
        current: opts.historyIncomplete ? { id: findId, sessionId: opts.sessionId, name: opts.sessionName, kind: opts.surfaceKind } : undefined
      }).then((next) => {
        if (fetchGen.current === gen) setRemote(next);
      });
    }, ALL_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      active = false;
      void window.api.chat.searchCancel(requestId).catch(() => {});
      void window.api.agentSession.searchCancel(requestId).catch(() => {});
      // 取消已发出的请求的结果投递；关闭、隐藏或改词均不能被旧结果回写。
      fetchGen.current += 1;
    };
  }, [scope, query, searching, opts.workspaceId, findId, opts.historyIncomplete, opts.sessionId, opts.sessionName, opts.surfaceKind]);

  return remote;
}

/**
 * 拉全部会话命中：调度面在最前，GUI 会话按传入顺序各自成桶并发拉取后按桶拼接——
 * 完成顺序不影响最终顺序（规范序的输入必须稳定）。
 * 单会话拉取失败不再静默成空桶（F-01）：计入 failedSessions 供结果列表提示
 * 「N 个会话读取失败」，与「该会话确实无命中」区分开；任一会话命中触达上限时
 * truncated=true（F-02）。
 */
async function loadAllSessionHits(input: {
  query: string;
  workspaceId?: string;
  sessions: SessionMeta[];
  runtimes: AgentRuntimeEntry[];
  skipId: string;
  requestId: string;
  active: () => boolean;
  all: boolean;
  current?: { id: string; sessionId: string; name: string; kind: 'dispatch' | 'gui-session' };
}): Promise<{ hits: ChatSearchHit[]; failedSessions: number; truncated: boolean; query: string; currentId: string }> {
  const query = input.query.trim();
  const buckets: Array<{ id: string; sessionId: string; name: string; kind: 'dispatch' | 'gui-session'; hits: ChatSearchHit[] }> = [];
  if (input.current) buckets.push({ ...input.current, hits: [] });
  if (input.all) {
    const runtimes = Object.fromEntries(input.runtimes.map(runtime => [runtime.id, runtime]));
    if (!isDispatchFindId(input.skipId) && input.workspaceId) buckets.push({ id: dispatchFindId(input.workspaceId), sessionId: input.workspaceId, name: t('调度'), kind: 'dispatch', hits: [] });
    for (const session of input.sessions) {
      if (session.archived || session.id === input.skipId || (input.workspaceId && session.workspaceId && session.workspaceId !== input.workspaceId)) continue;
      if (runtimeSurface(session.runtime ? runtimes[session.runtime] : undefined) !== 'chat') continue;
      buckets.push({ id: session.id, sessionId: session.id, name: session.name || session.id.slice(0, 8), kind: 'gui-session', hits: [] });
    }
  }
  if (input.all) {
    const order = new Map(input.sessions.map((session, index) => [session.id, index]));
    buckets.sort((a, b) => (a.kind === 'dispatch' ? -1 : order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (b.kind === 'dispatch' ? -1 : order.get(b.id) ?? Number.MAX_SAFE_INTEGER));
  }
  let failedSessions = 0, truncated = false, next = 0, collected = 0;
  const run = async (): Promise<void> => {
    while (input.active() && next < buckets.length && collected <= CHAT_SEARCH_MAX_HITS) {
      const bucket = buckets[next++];
      try {
        const api = bucket.kind === 'dispatch' ? window.api.chat : window.api.agentSession;
        const result = await api.search(bucket.sessionId, query, bucket.name, input.requestId);
        if (!input.active()) return;
        bucket.hits = result.hits;
        collected += result.hits.length;
        truncated ||= result.truncated;
      } catch { if (input.active()) failedSessions++; }
    }
  };
  // Bound simultaneous readers across many sessions; a hidden/closed query
  // cancels accepted jobs and never starts another queued session scan.
  await Promise.all([run(), run()]);
  return { hits: buckets.flatMap(bucket => bucket.hits).slice(0, CHAT_SEARCH_MAX_HITS), failedSessions, truncated: truncated || collected > CHAT_SEARCH_MAX_HITS, query, currentId: input.current?.id ?? '' };
}
