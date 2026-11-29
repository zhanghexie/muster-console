import { pathKey } from '../pathKey';
import type { SafetyGitEvidence } from '../../shared/safety';

export interface ApprovedMergeRefs {
  sourceCommit: string;
  targetCommit: string;
}

/** Capabilities never construct or deserialize this host-only binding. */
export interface ApprovedIntegration {
  assertCurrent(): void;
  refsFor(worktree: string, branch: string, target: string): ApprovedMergeRefs;
}

export function bindApprovedIntegration(evidence: SafetyGitEvidence, assertCurrent: () => void): ApprovedIntegration {
  const tasks = evidence.repositories.filter(repo => repo.role === 'task' && !repo.roleUnknown);
  const byPath = new Map(tasks.map(repo => [pathKey(repo.root), repo]));
  if (byPath.size !== tasks.length) throw new Error('Ambiguous task repository identity in integration review');
  return {
    assertCurrent,
    refsFor(worktree, branch, target) {
      assertCurrent();
      const repo = byPath.get(pathKey(worktree));
      if (!repo?.source || !repo.target || repo.source !== repo.head ||
          repo.sourceRef !== `refs/heads/${branch}` || repo.targetRef !== `refs/heads/${target}`) {
        throw new Error('Integration repository or branch differs from the reviewed candidate. Submit for a new review.');
      }
      return { sourceCommit: repo.source, targetCommit: repo.target };
    }
  };
}
