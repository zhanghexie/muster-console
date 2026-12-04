import { pathKey } from '../pathKey';

export interface IntegrationRepositoryRefs {
  root: string;
  sourceRef: string;
  targetRef: string;
  source: string;
  target: string;
  head: string;
}

export interface ApprovedMergeRefs {
  sourceCommit: string;
  targetCommit: string;
}

/** Capabilities never construct or deserialize this host-only binding. */
export interface ApprovedIntegration {
  assertCurrent(): void;
  refsFor(worktree: string, branch: string, target: string): ApprovedMergeRefs;
}

export function bindApprovedIntegration({ repositories }: { repositories: readonly IntegrationRepositoryRefs[] }, assertCurrent: () => void): ApprovedIntegration {
  const byPath = new Map(repositories.map(repo => [pathKey(repo.root), repo]));
  if (byPath.size !== repositories.length) throw new Error('Ambiguous task repository identity');
  return {
    assertCurrent,
    refsFor(worktree, branch, target) {
      assertCurrent();
      const repo = byPath.get(pathKey(worktree));
      if (!repo?.source || !repo.target || repo.source !== repo.head ||
          repo.sourceRef !== `refs/heads/${branch}` || repo.targetRef !== `refs/heads/${target}`) {
        throw new Error('Integration repository or branch changed. Submit the merge again.');
      }
      return { sourceCommit: repo.source, targetCommit: repo.target };
    }
  };
}
