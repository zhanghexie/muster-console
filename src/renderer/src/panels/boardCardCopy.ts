import { t } from '../../../shared/i18n';
import { currentBoardRequests, type BoardSummary } from '../../../shared/boardNext';
import { currentWorkerDelivery, unresolvedRequiredChecks } from '../../../shared/workerDelivery';
import type { SessionMeta } from '../../../shared/types';
import { checkReason } from '../components/boardAcceptance';

/** One concrete reason. Neither an old reply nor a generated label may cover a current blocker. */
export function cardExplanation(s: SessionMeta, next: BoardSummary, now: number): string | undefined {
  const d = currentWorkerDelivery(s);
  const { state, total, merged = 0 } = next;
  if (state === 'question' || state === 'approval') {
    return currentBoardRequests(s, now)[0]?.prompt || (state === 'approval'
      ? t('打开原请求，核对操作范围后再决定。') : t('请在会话中回答当前问题。'));
  }
  if (state === 'terminal') return t('请查看终端当前的输入提示。');
  if (state === 'recover') return t('打开会话，检查中断原因和恢复选项。');
  if (state === 'partial' || state === 'merged') return total
    ? t('{{merged}}/{{total}} 个仓库已完成合入', { merged, total }) : t('请核对每个仓库的合入记录。');
  if (state === 'interrupted') return t('通知与本版交付不匹配，请核对跟进记录。');
  if (state === 'uncertain') return t('暂时无法确认本版交付，请核对原始记录。');
  if (state === 'noSignal') return t('暂时收不到运行信号，请检查连接。');
  if (next.failed || next.missing) {
    const c = d && unresolvedRequiredChecks(d).find(check => next.failed ? check.status === 'fail' : !check.manual);
    const reason = checkReason(c?.reason);
    return [next.failed ? t('{{n}} 项必需检查未通过', { n: next.failed })
      : t('{{n}} 项必需检查缺少依据', { n: next.missing }), reason === c?.reason ? undefined : reason].filter(Boolean).join(' · ');
  }
  if (state === 'failed' && d?.turn?.status === 'timed-out') return t('回合收尾超时');
  if (state === 'held') return t('可在这里继续查看交付。');
  if (state === 'returned') return t('已发出修改意见，等待新的执行记录。');
  if (state === 'decide') return t('还没有可核实的本轮交付。');
  if (state === 'waiting' && d?.rechecked) return t('复核原产物，等待本版结论。');
  if (state === 'reply') return s.boardReplyPreview;
  if (state === 'working' || state === 'repairing' || state === 'quiet') return s.liveStatus?.summary || (!d && !s.boardReply ? s.boardReplyPreview : undefined);
  if (state === 'assigned' || state === 'starting' || state === 'correcting' || state === 'queued') return;
  if (state === 'reported') return t('只有完成声明，尚无核验记录。');
  if (state === 'marked') return t('此完成标记由你添加。');
  if (state === 'review' && d?.review === 'verified') return t('调度已核验，等待你验收。');
  return s.boardReplyPreview || s.liveStatus?.summary;
}

export function cardAction(next: BoardSummary, reviewable: boolean): string {
  switch (next.state) {
    case 'approval': return t('查看授权');
    case 'question': return t('回答问题');
    case 'terminal': return t('查看终端');
    case 'recover': return t('查看恢复选项');
    case 'decide': if (reviewable) return t('打回重做'); break;
    case 'review': case 'held': if (reviewable) return t('查看交付'); break;
    case 'reply': return t('查看回复');
    case 'blocked': return t('查看原因');
  }
  if (next.group === 'attention') return t('查看原因');
  if (next.group === 'done') return t('查看结果');
  if (next.group === 'working') return t('查看进度');
  return t('查看会话');
}
