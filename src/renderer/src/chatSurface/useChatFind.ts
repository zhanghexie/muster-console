import { useChatFindRegistration } from './useChatFindRegistration';
import { useChatHistorySearch } from './useChatHistorySearch';
/**
 * 会话查找控制器：共享开合/查询/范围，当前会话即时匹配，全部会话防抖拉历史。
 * 活动命中以身份（sessionId+messageId+indexInMessage）跨表面共享；「全部会话」
 * 范围的列表与导航走规范序（调度面最前、GUI 会话按会话列表序），任意表面一致。
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ChatSearchGroup, ChatSearchHit, ChatSearchableMessage } from '../../../shared/chatSearch';
import {
  assembleChatSearchHitsWithMeta,
  chatSearchHitId,
  groupChatSearchHits,
  sameChatSearchHitId,
  searchChatMessagesWithMeta
} from '../../../shared/chatSearch';
import { jumpToSession } from '../sessionJump';
import type { SessionMeta } from '../../../shared/types';
import type { AgentRuntimeEntry } from '../../../shared/types';
import type { SessionQueryHandle } from '../store';
import {
  dispatchFindId,
  getChatFindShared,
  isDispatchFindId,
  openDispatchChat,
  patchChatFindShared,
  subscribeChatFindShared,
  workspaceIdFromDispatchFind,
  type ChatFindScope
} from './chatFindRegistry';

const EMPTY_HITS: ChatSearchHit[] = [];
const EMPTY_SESSIONS: SessionMeta[] = [];
const NOOP_UNSUBSCRIBE = (): void => {};
const NOOP_SUBSCRIBE = (): (() => void) => NOOP_UNSUBSCRIBE;

export function chatFindIdFor(
  surfaceKind: 'dispatch' | 'gui-session',
  sessionId: string
): string {
  return surfaceKind === 'dispatch' ? dispatchFindId(sessionId) : sessionId;
}

export function useChatFind(opts: {
  enabled: boolean;
  surfaceKind: 'dispatch' | 'gui-session';
  sessionId: string;
  sessionName: string;
  workspaceId?: string;
  messages: readonly ChatSearchableMessage[];
  historyIncomplete?: boolean;
  messageSlots?: ReadonlyArray<{ index: number; messageId: string }>;
  sessions?: SessionMeta[];
  sessionQuery?: SessionQueryHandle;
  runtimes: AgentRuntimeEntry[];
  surfaceEl: HTMLElement | null;
}): {
  open: boolean;
  isOwner: boolean;
  query: string;
  setQuery: (q: string) => void;
  scope: ChatFindScope;
  toggleScope: () => void;
  hits: ChatSearchHit[];
  groups: ChatSearchGroup[];
  /** 全部会话范围内拉取失败的会话数（F-01：失败不再与「无命中」不可区分） */
  failedSessions: number;
  /** 命中触达 CHAT_SEARCH_MAX_HITS 上限被截断（F-02） */
  truncated: boolean;
  activeIndex: number;
  activeHit: ChatSearchHit | null;
  go: (delta: 1 | -1) => void;
  close: () => void;
  jumpToHit: (hit: ChatSearchHit) => void;
  focusEpoch: number;
} {
  const findId = chatFindIdFor(opts.surfaceKind, opts.sessionId);
  const shared = useSyncExternalStore(subscribeChatFindShared, getChatFindShared);
  // 查找保留查询词供下次打开；保活但隐藏的会话、关闭态不消费该查询，
  // 否则每批流式消息都会重扫全文，全部会话范围还会逐实例重复拉历史。
  const searching = shared.open && opts.enabled;
  const needAllSessions = searching && shared.scope === 'all';
  const sessionQuery = opts.sessionQuery;
  const subscribedSessions = useSyncExternalStore(
    needAllSessions && sessionQuery ? sessionQuery.subscribe : NOOP_SUBSCRIBE,
    () => (needAllSessions && sessionQuery ? sessionQuery.getSessions() : EMPTY_SESSIONS)
  );
  const sessions = opts.sessions ?? subscribedSessions;
  const remote = useChatHistorySearch({ scope: shared.scope, query: shared.query, searching, findId,
    workspaceId: opts.workspaceId, historyIncomplete: opts.historyIncomplete, sessionId: opts.sessionId,
    sessionName: opts.sessionName, surfaceKind: opts.surfaceKind, sessions, runtimes: opts.runtimes });

  useChatFindRegistration(findId, opts.surfaceKind, opts.sessionId, opts.enabled, opts.surfaceEl);

  const currentResult = useMemo(
    () =>
      searching ? searchChatMessagesWithMeta(opts.messages, shared.query, {
        id: findId,
        name: opts.sessionName
      }) : { hits: EMPTY_HITS, truncated: false },
    [searching, opts.messages, shared.query, findId, opts.sessionName]
  );
  const currentHits = useMemo(() => {
    if (!opts.historyIncomplete || remote.query !== shared.query.trim() || remote.currentId !== findId) return currentResult.hits;
    const loaded = new Set(opts.messages.map(message => message.id));
    const positions = new Map(opts.messageSlots?.map(slot => [slot.messageId, slot.index]));
    return [...remote.hits.filter(hit => hit.sessionId === findId && !loaded.has(hit.messageId)),
      ...currentResult.hits.map(hit => ({ ...hit, messageIndex: positions.get(hit.messageId) }))]
      .sort((a, b) => (a.messageIndex ?? Number.MAX_SAFE_INTEGER) - (b.messageIndex ?? Number.MAX_SAFE_INTEGER) || a.indexInMessage - b.indexInMessage);
  }, [currentResult.hits, remote, shared.query, findId, opts.historyIncomplete, opts.messages, opts.messageSlots]);

  // 「全部会话」组合列表 = 规范序（调度面最前、GUI 会话按会话列表序），每个表面
  // 算出同一个全局序：导航/计数/列表分组在跨会话跳转后仍然对得上。
  const { hits, truncated } = useMemo(() => {
    if (!searching) return { hits: currentHits, truncated: currentResult.truncated };
    if (shared.scope !== 'all') return { hits: currentHits, truncated: currentResult.truncated || (remote.currentId === findId && remote.truncated) };
    const hitsBySession = new Map<string, ChatSearchHit[]>();
    hitsBySession.set(findId, currentHits);
    for (const h of remote.hits) {
      if (h.sessionId === findId) continue;
      const bucket = hitsBySession.get(h.sessionId);
      if (bucket) bucket.push(h);
      else hitsBySession.set(h.sessionId, [h]);
    }
    const order: string[] = [];
    for (const key of hitsBySession.keys()) {
      if (isDispatchFindId(key)) order.push(key);
    }
    for (const s of sessions) {
      if (hitsBySession.has(s.id)) order.push(s.id);
    }
    const assembled = assembleChatSearchHitsWithMeta(hitsBySession, order);
    return {
      hits: assembled.hits,
      truncated: assembled.truncated || currentResult.truncated || remote.truncated
    };
  }, [searching, shared.scope, currentHits, currentResult, remote, findId, sessions]);

  const groups = useMemo(() => groupChatSearchHits(hits), [hits]);

  // 活动命中按身份反查本表面列表；身份为空（刚改查询/换范围）或已失效时回落到
  // 本会话第一条——保持「新查询从本会话开头看起」的既有手感。
  const activeId = shared.activeHitId;
  const rawActiveIdx = activeId ? hits.findIndex((h) => sameChatSearchHitId(h, activeId)) : -1;
  const ownFirstIdx = hits.findIndex((h) => h.sessionId === findId);
  const safeIndex =
    rawActiveIdx >= 0 ? rawActiveIdx : hits.length === 0 ? 0 : Math.max(0, ownFirstIdx);
  const activeHit = hits[safeIndex] ?? null;

  const setQuery = useCallback((q: string) => {
    patchChatFindShared({ query: q, activeHitId: null });
  }, []);

  const toggleScope = useCallback(() => {
    const next: ChatFindScope = getChatFindShared().scope === 'all' ? 'current' : 'all';
    patchChatFindShared({ scope: next, activeHitId: null });
  }, []);

  const close = useCallback(() => {
    patchChatFindShared({ open: false, ownerId: null });
  }, []);

  const jumpToHit = useCallback(
    (hit: ChatSearchHit) => {
      patchChatFindShared({
        open: true,
        ownerId: hit.sessionId,
        activeHitId: chatSearchHitId(hit)
      });
      if (hit.sessionId === findId) return;
      if (isDispatchFindId(hit.sessionId)) {
        openDispatchChat(workspaceIdFromDispatchFind(hit.sessionId));
        return;
      }
      void jumpToSession({ sessionId: hit.sessionId, workspaceId: opts.workspaceId });
    },
    [findId, opts.workspaceId]
  );

  const go = useCallback(
    (delta: 1 | -1) => {
      if (hits.length === 0) return;
      const next = (safeIndex + delta + hits.length) % hits.length;
      const hit = hits[next]!;
      patchChatFindShared({
        activeHitId: chatSearchHitId(hit),
        ownerId: hit.sessionId,
        open: true
      });
      if (hit.sessionId !== findId) {
        if (isDispatchFindId(hit.sessionId)) {
          openDispatchChat(workspaceIdFromDispatchFind(hit.sessionId));
        } else {
          void jumpToSession({ sessionId: hit.sessionId, workspaceId: opts.workspaceId });
        }
      }
    },
    [hits, safeIndex, findId, opts.workspaceId]
  );

  return {
    open: shared.open,
    isOwner: shared.open && shared.ownerId === findId,
    query: shared.query,
    setQuery,
    scope: shared.scope,
    toggleScope,
    hits,
    groups,
    failedSessions: searching ? remote.failedSessions : 0,
    truncated,
    activeIndex: safeIndex,
    activeHit,
    go,
    close,
    jumpToHit,
    focusEpoch: shared.focusEpoch
  };
}
