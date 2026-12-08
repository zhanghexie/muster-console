/**
 * Worker 请调度合入隔离 worktree 的协调文案（纯函数，无 process）。
 * 调度在交付就绪后以 approval=auto 申请，是否逐单确认由宿主工作区策略决定。
 */
export interface IntegrateWorktreeGroup {
  groupId: string;
  rootId: string;
  path: string;
  sourcePath: string;
  branch: string;
  repos: Array<{ relativePath: string; path: string; branch: string }>;
}

export function buildIntegrateRequestMessage(opts: {
  sessionId: string;
  sessionName: string;
  branch: string;
  note?: string;
  worktreeGroups?: IntegrateWorktreeGroup[];
}): string {
  const lines = [
    '【请合入隔离 worktree】',
    `会话 ${opts.sessionName.trim() || opts.sessionId}（${opts.sessionId}）已提交候选变更。`,
    `分支 ${opts.branch.trim()}。`,
    '交付就绪后，先取得受派审查方的技术结论并确认用户可见效果，再调用 sessions_integrate（sessionId 如上，approval=auto），由宿主按工作区策略执行审批与合入门禁，策略关闭时逐单确认。' +
      (opts.worktreeGroups && opts.worktreeGroups.length > 1
        ? '宿主会按记录的全部仓组逐仓合入；失败保留前序成果，成功后可归档清理全部任务树。'
        : '宿主会从主仓 merge、停会话、删 worktree。')
  ];
  for (const group of opts.worktreeGroups ?? []) {
    lines.push(`仓组 ${group.groupId} / 来源 ${group.rootId}：${group.sourcePath} → ${group.path}；分支 ${group.branch}。`);
    for (const repo of group.repos.filter(repo => repo.relativePath)) {
      lines.push(`  嵌套仓 ${repo.relativePath}：${repo.path}；分支 ${repo.branch}。`);
    }
  }
  const note = opts.note?.trim();
  if (note) lines.push(`备注：${note}`);
  return lines.join('\n');
}
