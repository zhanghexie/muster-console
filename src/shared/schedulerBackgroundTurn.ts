/**
 * 宿主发起后台回合的可见性说明（A3 `scheduler.turn-prefix.background-visibility`）。
 *
 * 这段说明只在**宿主发起的后台回合**成立（普通用户回合也不成立）。它早先由
 * `schedulerPublication.ts` 的 `before_agent_start` 写进
 * `event.systemPromptOptions.sections['scheduler-background']`：每开一次后台回合就
 * 改一次 system 字节，provider 的前缀缓存（stable 段+此前已缓存的历史）随之作废，
 * 后台巡检频繁时等于每回合全量重算。
 *
 * 现在改走调度既有回合前缀通道（`composeReadPathTurnText` 的 host 分支，与 C1 跨日
 * 提醒、B3 transcript 指针同一条路，见 docs/features/scheduler-prompt-injection.md）：
 * - 只拼进本回合的引擎文本，用户可见聊天/转写仍是原文（display 不受影响）；
 * - 宿主不记状态，下一个普通回合不重复注入；
 * - 压缩后不保留（登记 survivesCompact=false，靠回合重建）。
 * system prompt 因此在后台回合与普通回合之间保持逐字一致。
 */
export const SCHEDULER_BACKGROUND_TURN_TAG = '<system-reminder>';

export const SCHEDULER_BACKGROUND_TURN_NOTICE =
  `${SCHEDULER_BACKGROUND_TURN_TAG}This turn was started by the host. Your ordinary reply, reasoning and tool activity stay out of the user chat. ` +
  'Use scheduler_publish for a due reminder requested by the user, a promised result, or a material change that affects their next decision. ' +
  'For your own follow-up, check the current task and evidence and apply the user’s reporting condition. Keep routine coordination and unchanged self-checks silent. ' +
  'When a decision is needed, use host.ask with the relevant evidence and recommendation. Each publication appears immediately in the chat.' +
  SCHEDULER_BACKGROUND_TURN_TAG;

/** 给后台回合的引擎文本加说明（一行块 + 空行 + 原文，与 C1/B3 前缀同形） */
export function applySchedulerBackgroundTurnNotice(text: string): string {
  return `${SCHEDULER_BACKGROUND_TURN_NOTICE}\n\n${text}`;
}