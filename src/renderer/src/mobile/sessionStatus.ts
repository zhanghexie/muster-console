/** Same conclusion as desktop. Shell entries retain their separate runtime semantics. */
import type { LiveStatusKind, SessionMeta } from '../../../shared/types';
import { boardStatusOfSession, boardZoneOf, type BoardStatus } from '../../../shared/boardStatus';
import { boardStateText, boardTone, nextBoardItem, type BoardGroup, type BoardSummary } from '../../../shared/boardNext';
import { t } from '../../../shared/i18n';
import type { ChatSurfaceSnapshot } from '../../../shared/chatSurface';
import type { ChatMessage } from '../../../shared/types';
import type { SchedulerStatus } from '../../../shared/schedulerStatus';
import { schedulerBoardItem, visibleSchedulerActivity } from '../../../shared/schedulerBoard';
import { BOARD_STATUS_PRESENTATION } from '../panels/boardPresentation';

export function mobileItem(s: SessionMeta, now = Date.now()): BoardSummary {
  if (s.launchKind !== 'shell') return nextBoardItem(s, now);
  const status = boardStatusOfSession(s, now);
  return { group: boardZoneOf(status), state: status === 'working' ? 'working' : 'terminal', since: s.lastUsedAt ?? s.createdAt };
}

export function sessionZone(s: SessionMeta, now = Date.now()): BoardGroup {
  return mobileItem(s, now).group;
}

/** 终端会话且未归档（手机列表口径：hidden 由主进程 list 已过滤） */
export function listableSession(s: SessionMeta): boolean {
  return s.type === 'terminal' && !s.archived;
}

/** liveStatus kind → 全局胶囊类（left.css .session-capsule*，桌面手机共用） */
export function capsuleKindClass(kind: LiveStatusKind): string {
  switch (kind) {
    case 'active':
      return 'session-capsule active';
    case 'waiting':
      return 'session-capsule waiting';
    case 'done':
      return 'session-capsule done';
    case 'error':
      return 'session-capsule error';
    default:
      return 'session-capsule info';
  }
}

/** liveStatus 缺失时的着色档：看板状态 → 胶囊 kind */
const FALLBACK_KIND: Record<BoardStatus, LiveStatusKind> = {
  working: 'active',
  idle: 'info',
  quiet: 'info',
  blocked: 'waiting',
  waiting: 'waiting',
  error: 'error',
  no_signal: 'info',
  done: 'done',
  exited: 'info',
  scheduled: 'info'
};

export interface SessionCapsuleInfo {
  kind: LiveStatusKind;
  label: string;
  exited: boolean;
}

/** Generated progress prose can never override the next decision. */
export function sessionCapsule(s: SessionMeta, item = mobileItem(s)): SessionCapsuleInfo {
  if (s.launchKind === 'shell') {
    const st = boardStatusOfSession(s);
    return { kind: FALLBACK_KIND[st], label: BOARD_STATUS_PRESENTATION[st].label, exited: st === 'exited' };
  }
  return boardCapsule(item);
}

function boardCapsule(item: BoardSummary): SessionCapsuleInfo {
  return { kind: boardTone(item), label: t(boardStateText[item.state]), exited: item.group === 'archived' };
}

export function dispatchItem(snapshot: Pick<ChatSurfaceSnapshot, 'messages' | 'busy'>, status?: SchedulerStatus, now = Date.now()) {
  let last: ChatMessage | undefined;
  for (let i = snapshot.messages.length - 1; i >= 0; i--) {
    const message = snapshot.messages[i] as ChatMessage;
    if (visibleSchedulerActivity(message)) { last = message; break; }
  }
  return { last, board: schedulerBoardItem({ last, status, busy: snapshot.busy, now }) };
}

export function dispatchCapsule(item: BoardSummary): SessionCapsuleInfo {
  return item.state === 'idle' ? { label: t('待命'), kind: 'info', exited: false } : boardCapsule(item);
}

export function miniCapsuleClass(cap: SessionCapsuleInfo): string {
  if (cap.exited) return 'arch';
  switch (cap.kind) {
    case 'active':
      return 'work';
    case 'waiting':
      return 'needs';
    case 'done':
      return 'done';
    case 'error':
      return 'error';
    default:
      return '';
  }
}
