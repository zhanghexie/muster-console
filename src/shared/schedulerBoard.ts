import { RECENT_RESULT_MS, type BoardSummary } from './boardNext';
import type { OrchestratorHumanWait } from './orchestratorAskQuestion';
import type { SchedulerStatus } from './schedulerStatus';
import type { ChatMessage } from './types';

export function visibleSchedulerActivity(m: ChatMessage): boolean {
  return !m.host && !m.local && !!(m.content?.trim() || m.images?.length || m.userQuestion || m.error || m.aborted ||
    m.parts?.some(part => part.kind === 'text' && part.text.trim()));
}

/** The native host supplies a live wait (including explicit null). Web clients
 * can use the running turn's current question, never a historical pending card. */
export function schedulerBoardItem({ last, wait, status, busy, now }: {
  last?: ChatMessage;
  wait?: OrchestratorHumanWait | null;
  status?: SchedulerStatus;
  busy?: boolean;
  now: number;
}): BoardSummary {
  const updatedAt = Math.max(last?.createdAt ?? 0, last?.finishedAt ?? 0);
  const since = status?.ts ?? updatedAt;
  const question = last?.userQuestion;
  const pending = wait === undefined
    ? busy && !last?.finishedAt && question?.status === 'pending' ? question : undefined
    : wait;
  if (pending && (!pending.deadlineAt || pending.deadlineAt > now)) {
    const card = question?.questionId === pending.questionId ? question : undefined;
    return { group: 'needsYou', state: pending.approval || card?.approval ? 'approval' : 'question',
      since: wait?.since ?? updatedAt, ...(pending.deadlineAt ? { deadlineAt: pending.deadlineAt } : {}),
      ...(pending.localOnly || card?.localOnly ? { desktopOnly: true } : {}) };
  }
  if (status?.phase === 'needs_you') return { group: 'needsYou', state: 'action', since };
  if (busy) return { group: 'working', state: 'working', since: updatedAt || since };
  if (last?.error) return { group: 'attention', state: 'failed', since: updatedAt };
  if (last?.aborted) return { group: 'other', state: 'cancelled', since: updatedAt };
  if (last?.queued) return { group: 'working', state: 'queued', since: updatedAt };
  if (last?.role === 'assistant' && last.finishedAt && !last.outputNotice && question?.status !== 'pending' &&
      (last.content?.trim() || last.images?.length || last.parts?.some(part => part.kind === 'text' && part.text.trim())))
    return { group: now - last.finishedAt <= RECENT_RESULT_MS ? 'done' : 'other', state: 'reply', since: last.finishedAt };
  if (status?.phase === 'done' && since >= updatedAt)
    return { group: now - since <= RECENT_RESULT_MS ? 'done' : 'other', state: 'reported', since };
  return { group: 'other', state: 'idle', since: updatedAt };
}
