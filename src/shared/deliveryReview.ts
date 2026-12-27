import type { DeliveryCandidate, DeliveryCheck, DeliveryJudgment } from './workerDelivery';

/** The desktop confirms exactly the delivery and repository snapshot it read.
 * The main process owns both references and revalidates them at submission. */
export interface DeliveryPreviewRequest {
  sessionId: string;
  deliveryRef: string;
}

export type DeliveryPreviewResult = {
  ok: true;
  deliveryRef: string;
  round: number;
  previewRef?: string;
  block?: string;
  canPass?: boolean;
  candidate?: DeliveryCandidate[];
  checks: DeliveryCheck[];
  judgments?: DeliveryJudgment[];
  criteria?: { id: string; description: string; kind: string; required: boolean }[];
  evidence: string[];
} | { ok: false; error: string };

export interface SessionReviewRequest {
  sessionId: string;
  decision: 'passed' | 'rejected' | 'deferred' | 'processed';
  note?: string;
  /** Only bypass the existing dimension gate. Other required checks still apply. */
  skipDimensionGate?: boolean;
  deliveryRef?: string;
  previewRef?: string;
  judgments?: DeliveryJudgment[];
}

/** Keep both commits visible even when several worktrees have the same name. */
export function deliveryCandidateLine(candidate: DeliveryCandidate): string {
  const id = candidate.repository.slice(0, 12);
  const repo = candidate.name ? candidate.name + ' · ' + id : id;
  const source = candidate.source ? candidate.source + '@' : '';
  return repo + '\n' + source + candidate.sourceCommit + ' → ' + candidate.target + '@' + candidate.targetCommit;
}
