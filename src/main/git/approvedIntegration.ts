import { pathKey } from '../pathKey';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { DeliveryCandidate } from '../../shared/workerDelivery';

export function deliveryRepositoryKey(root: string, sourceRef: string, ownership: string) {
  return createHash('sha256').update(JSON.stringify([pathKey(root), sourceRef, ownership])).digest('hex');
}

export function deliveryCandidateRefs(refs: readonly IntegrationRepositoryRefs[], ownership: string): DeliveryCandidate[] {
  return refs.map(repo => {
    if (!repo.source || !repo.target || repo.head !== repo.source || !repo.targetRef.startsWith('refs/heads/'))
      throw new Error('Cannot bind the delivery to this Git candidate.');
    return { repository: deliveryRepositoryKey(repo.root, repo.sourceRef, ownership),
      name: path.basename(repo.root), source: repo.sourceRef.replace(/^refs\/heads\//, ''),
      sourceCommit: repo.source, target: repo.targetRef.slice(11), targetCommit: repo.target };
  }).sort((a, b) => a.repository.localeCompare(b.repository));
}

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
