/** Safe cross-device summary. The host owns the decision, each surface owns its locale and actions. */
export const boardGroupText = {
  needsYou: '等你处理', working: '进行中', done: '最近结果', other: '其他会话', archived: '归档', attention: '需核对'
} as const;

export const boardStateText = {
  action: '等待处理', approval: '待授权', question: '待答复', terminal: '终端待确认', review: '待验收', decide: '需决定如何处理',
  recover: '需要恢复', queued: '排队中', assigned: '等接手', starting: '启动中', working: '执行中', quiet: '等待输出',
  correcting: '正在更新要求', returned: '已发回，等接手', repairing: '补做中', checking: '检查中',
  waiting: '待核验', stored: '待调度处理', verifying: '核验中', blocked: '检查未通过',
  integrate: '待合入', merging: '合入中', verified: '调度已核验', accepted: '已验收', merged: '已合入',
  reply: '已回复', reported: '已报完成，未核验', marked: '手动标记', held: '已搁置',
  idle: '空闲', stopped: '已停止跟踪', cancelled: '已取消', archived: '已归档',
  interrupted: '跟进中断', partial: '合入待核对', uncertain: '状态待核对', failed: '执行失败',
  noSignal: '暂无信号', scheduled: '定时任务'
} as const;

export type BoardGroup = keyof typeof boardGroupText;
export type BoardState = keyof typeof boardStateText;
/** Receipts before a visible session exists. No queue keys, task bodies or hidden Worker data. */
export interface BoardQueue {
  workspaceId: string;
  queued: number;
  starting: number;
  since: number;
}

export interface BoardSummary {
  group: BoardGroup;
  state: BoardState;
  since: number;
  deadlineAt?: number;
  pending?: number;
  desktopOnly?: true;
  failed?: number;
  missing?: number;
  merged?: number;
  total?: number;
  /** Includes a result that can still be found in the archive. */
  archived?: true;
}

/** New clients must never treat a legacy phase as a verified delivery receipt. */
export function mobileBoardItem(conversation: Pick<import('./index').MobileConversation,
  'phase' | 'board' | 'updatedAt' | 'archived'>): BoardSummary {
  const { board, phase, updatedAt: since, archived } = conversation;
  if (board && Object.hasOwn(boardStateText, board.state) && Object.hasOwn(boardGroupText, board.group)) return board;
  if (archived) return { group: 'archived', state: 'archived', since, archived: true };
  switch (phase) {
    case 'needs_you': return { group: 'needsYou', state: 'action', since };
    case 'done': return { group: 'done', state: 'reported', since };
    case 'working': return { group: 'working', state: 'working', since };
    case 'error': return { group: 'attention', state: 'failed', since };
    default: return { group: 'other', state: 'idle', since };
  }
}

export function boardTone(item: BoardSummary): 'active' | 'waiting' | 'done' | 'error' | 'info' {
  if (item.group === 'attention' || item.state === 'recover' || item.state === 'decide' || item.state === 'blocked') return 'error';
  if (item.group === 'needsYou') return 'waiting';
  if (item.state === 'accepted' || item.state === 'merged') return 'done';
  return ['working', 'repairing', 'verifying', 'checking', 'merging', 'correcting', 'starting'].includes(item.state) ? 'active' : 'info';
}

/** Stable order across devices. Progress text and read markers are deliberately not inputs. */
export function compareBoardItems(a: BoardSummary, b: BoardSummary): number {
  if (a.group === 'needsYou' && b.group === 'needsYou') {
    const urgency = (x: BoardSummary) => x.state === 'review' ? 2 : x.state === 'decide' ? 1 : 0;
    return (a.deadlineAt ?? Infinity) - (b.deadlineAt ?? Infinity) || urgency(a) - urgency(b) || a.since - b.since;
  }
  return b.since - a.since;
}
