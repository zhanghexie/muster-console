import type { SafetyGitEvidence } from '../../shared/safety';

/** Only clear, current failure reports act as adverse evidence. Pass claims confer no authority. */
function reportedVerificationFailure(delivery: string): boolean {
  return delivery.split(/\r?\n/).some(line => {
    if (/\b(?:previous(?:ly)?|earlier|fixed|resolved|now pass(?:es|ed)?)\b|此前|之前|修复后|已修复|现已通过/i.test(line)) return false;
    const report = line.trim().replace(/^(?:[-*+] |\d+\. )/, '').replace(/[`*]/g, '');
    return /^(?:npm (?:run )?(?:test|typecheck|build)|(?:[1-9]\d*\s+)?tests?|type[- ]?check|build|测试|类型检查|构建)\s*[:：]?\s*(?:(?:has\s+|均|已)?(?:failed\b|failure\b|失败)|(?:exited with (?:exit )?code|exit code|退出码)\s*[:：]?\s*[1-9]\d*\b)/i.test(report);
  });
}

/** Host-only classification. Auxiliary facts never overturn a model concern. */
export function assessIntegrationEvidence(evidence: SafetyGitEvidence | undefined) {
  const critical: string[] = [], informational: string[] = [];
  if (!evidence || evidence.operation !== 'integrate') return { critical, informational };
  const tasks = evidence.repositories.filter(repo => repo.role === 'task' && !repo.roleUnknown);
  if (!tasks.length) critical.push('任务仓库及源/目标提交无法确认');
  if (evidence.incomplete) critical.push('任务 diff 捕获不完整');
  if (reportedVerificationFailure(evidence.delivery ?? '')) critical.push('本次交付报告明确说明测试、类型检查或构建失败');
  for (const repo of evidence.repositories) {
    if (!tasks.includes(repo)) {
      informational.push(`${repo.id}: ${repo.roleUnknown ? 'roleUnknown，归属未确认' : repo.role ?? 'shared'}工作区材料仅供参考${repo.unavailable ? '，仓库不可用' : ''}`);
      continue;
    }
    if (repo.unavailable) critical.push(`${repo.id}: 任务仓库不可用`);
    if (!repo.source || !repo.target) critical.push(`${repo.id}: 源/目标提交不明`);
    if (repo.head && repo.head !== repo.source) critical.push(`${repo.id}: 任务树 HEAD 与候选提交不一致`);
    const diff = repo.content.diff && evidence.contents[repo.content.diff];
    if (typeof diff !== 'string') critical.push(`${repo.id}: 任务 diff 不可读取`);
    else if (/^(?:Binary files .* differ\r?$|GIT binary patch\r?$)/m.test(diff)) critical.push(`${repo.id}: 任务 diff 含无法通过当前证据审查的二进制变更`);
  }
  return { critical, informational };
}
