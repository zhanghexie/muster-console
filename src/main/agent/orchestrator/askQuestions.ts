/**
 * 调度 askQuestion（工具等用户作答）的挂起/作答/取消与人等状态。
 * 第二张提问卡到达时先取消旧卡；等待态经 getHumanWait 供 X1-F02 单一等人谓词
 * isSchedulerWaitingOnHuman（schedulerStatusStore）读取（C2 内存账）。
 * （自 orchestrator.ts 拆分；`this.` 改经 OrchestratorHost 协作面，逻辑逐字保留。）
 */
import { randomUUID } from 'node:crypto';
import { isSchedulerBackgroundMessage } from '../../../shared/schedulerForeground';
import { t } from '../../../shared/i18n';
import { HUMAN_RESPONSE_TIMEOUT_MESSAGE } from '../../../shared/humanInteraction';
import { humanResponseDeadline, scheduleHumanResponseDeadline } from '../../agentSession/humanResponseDeadline';
import type { GuiUserQuestionRequest } from '../../agentSession/types';
import {
  attachAskQuestionCard,
  buildAskQuestionCard,
  findAskQuestionAnchor,
  settleAskQuestionCard,
  type OrchestratorAskOutcome,
  type OrchestratorHumanWait
} from '../../../shared/orchestratorAskQuestion';
import type { OrchestratorHost } from './internal';

/**
 * 调度 askQuestion：挂提问卡等用户作答。第二张到达时先取消旧卡。
 * 等待态经 getHumanWait 供 isSchedulerWaitingOnHuman（X1-F02 C2 账）读取；
 * 原 onOrchestratorHumanWait 事件钩子全仓无消费者，已随 X1-F02 删除。
 */
export function requestUserQuestion(
  o: OrchestratorHost,
  mapped: GuiUserQuestionRequest,
  workspaceId?: string,
  signal?: AbortSignal
): Promise<OrchestratorAskOutcome> {
  const wsId = workspaceId?.trim() || o.ctx.resolveBubbleWorkspaceId();
  const bucket = o.ensureBucket(wsId);
  const assistant = bucket.streamingAssistant ?? findAskQuestionAnchor(bucket.display);
  if (!assistant || signal?.aborted) {
    return Promise.resolve({ kind: 'aborted' });
  }
  abortPendingAsk(o, wsId);
  return new Promise<OrchestratorAskOutcome>((resolve) => {
    const questionId = randomUUID();
    const since = Date.now();
    const deadlineAt = humanResponseDeadline(mapped.timeoutMs, since);
    const card = buildAskQuestionCard(
      questionId,
      mapped,
      assistant.parts?.length ?? assistant.toolCalls?.length ?? 0
    );
    card.deadlineAt = deadlineAt;
    if (mapped.approval) card.approval = true;
    if (mapped.localOnly) card.localOnly = true;
    if (!assistant.userQuestion && !assistant.plan &&
        isSchedulerBackgroundMessage(assistant, bucket.display[bucket.display.lastIndexOf(assistant) - 1])) {
      // A previously hidden reply (including legacy mailbox replies) can now
      // occupy a foreground ordinal even though the display array is unchanged.
      bucket.questionVisibilityRevision = (bucket.questionVisibilityRevision ?? 0) + 1;
    }
    attachAskQuestionCard(assistant, card);
    const settle = (outcome: OrchestratorAskOutcome) => {
      if (o.pendingAsks.get(wsId)?.questionId === questionId) resolvePendingAsk(o, wsId, outcome);
    };
    const cancel = () => settle({ kind: signal?.reason === HUMAN_RESPONSE_TIMEOUT_MESSAGE ? 'timedOut' : 'aborted' });
    const stopTimer = scheduleHumanResponseDeadline(deadlineAt, () => settle({ kind: 'timedOut' }));
    signal?.addEventListener('abort', cancel, { once: true });
    o.pendingAsks.set(wsId, { questionId, since, deadlineAt, approval: mapped.approval, localOnly: mapped.localOnly, resolve,
      dispose() { stopTimer(); signal?.removeEventListener('abort', cancel); } });
    o.emit('agent:message', { ...assistant, workspaceId: wsId });
    o.persistBucket(wsId);
    o.ctx.ui.setBubble(t('等你回答'), 'confirm', wsId);
  });
}

/** 渲染层作答/取消（IPC chat:respondUserQuestion） */
export function respondUserQuestion(
  o: OrchestratorHost,
  workspaceId: string,
  questionId: string,
  action: 'answer' | 'abort',
  answers?: Array<{ id: string; selected: string[]; custom?: string }>,
  local = false
): boolean {
  const wsId = workspaceId?.trim() || o.workspaceId;
  const pending = o.pendingAsks.get(wsId);
  if (!pending || pending.questionId !== questionId || (pending.localOnly && !local)) return false;
  if (Date.now() >= pending.deadlineAt) {
    resolvePendingAsk(o, wsId, { kind: 'timedOut' });
    return false;
  }
  const outcome: OrchestratorAskOutcome =
    action === 'abort'
      ? { kind: 'aborted' }
      : {
          kind: 'answered',
          answers: (answers ?? []).map((a) => ({
            id: String(a.id),
            selected: Array.isArray(a.selected) ? a.selected.map(String) : [],
            ...(typeof a.custom === 'string' ? { custom: a.custom } : {})
          }))
        };
  return resolvePendingAsk(o, wsId, outcome);
}

/** 另一单 needs_you 通道可读的当前等待态；无挂起卡则 null */
export function getHumanWait(o: OrchestratorHost, workspaceId?: string): OrchestratorHumanWait | null {
  const wsId = workspaceId ?? o.workspaceId;
  const p = o.pendingAsks.get(wsId);
  if (!p) return null;
  return { workspaceId: wsId, reason: 'askQuestion', questionId: p.questionId, since: p.since,
    deadlineAt: p.deadlineAt, ...(p.approval ? { approval: true } : {}), ...(p.localOnly ? { localOnly: true } : {}) };
}

export function abortPendingAsk(o: OrchestratorHost, wsId: string, reason?: 'superseded'): void {
  resolvePendingAsk(o, wsId, { kind: 'aborted', ...(reason ? { reason } : {}) });
}

function resolvePendingAsk(o: OrchestratorHost, wsId: string, outcome: OrchestratorAskOutcome): boolean {
  const pending = o.pendingAsks.get(wsId);
  if (!pending) return false;
  if (Date.now() >= pending.deadlineAt) outcome = { kind: 'timedOut' };
  o.pendingAsks.delete(wsId);
  pending.dispose();
  const bucket = o.buckets.get(wsId);
  pending.resolve(outcome);
  const assistant = bucket?.display.find(message => message.userQuestion?.questionId === pending.questionId);
  if (assistant) {
    settleAskQuestionCard(assistant, pending.questionId, outcome);
    o.emit('agent:message', { ...assistant, workspaceId: wsId });
  }
  if (bucket?.busy && !bucket.streamingAssistant?.schedulerBackground) {
    o.ctx.ui.setBubble(t('处理中…'), 'thinking', wsId);
  } else {
    // 后台回合结束时不会再推送气泡，提问结算时就要撤下「等你回答」。
    o.ctx.ui.setBubble(t('待命'), 'idle', wsId);
  }
  o.persistBucket(wsId);
  return true;
}
