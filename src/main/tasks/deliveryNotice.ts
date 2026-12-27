import type { VersionedDelivery } from '../../shared/workerDelivery';

/** The old host envelope bound the reply in its body. Keep this prefix stable for
 * upgrades. A match must also pass the workspace, scope, requirement and round checks. */
export function completionNoticePrefix(id: string, d: VersionedDelivery): string {
  return `Worker ${id} 第 ${d.round} 轮已标完成，待核验，回复 ${d.execution?.replyId}。`;
}

/** Only for legacy sender=host messages. Never infer identity from Worker prose. */
export function legacyNoticeWorker(text: string): string | undefined {
  return /^Worker (\S{1,150}) 第 /.exec(text)?.[1];
}
