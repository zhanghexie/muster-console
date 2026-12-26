import type { SessionMeta } from '../../../shared/types';
import { HOST_NOTIFICATION_TRIGGER } from '../../../shared/hostNotification';
import { SCHEDULER_BACKGROUND_TURN_NOTICE } from '../../../shared/schedulerBackgroundTurn';
import { requiresHumanReview, unresolvedRequiredChecks, versionedDelivery } from '../../../shared/workerDelivery';
import { hasRedGate } from '../../../shared/dimensionGates';
import type { listDelegateProblems } from '../../tasks/delegateProblems';

export type QueueProblem = ReturnType<typeof listDelegateProblems>[number];
export interface DeliveryScope { workspaceId: string; branch: string; remoteScope?: string }
function matches(scope: DeliveryScope, origin: { schedulerSessionId?: string; remote?: boolean; remoteScope?: string }): boolean {
  return !!scope.branch && scope.branch === origin.schedulerSessionId && !!origin.remote === !!scope.remoteScope &&
    origin.remoteScope === scope.remoteScope && (!scope.remoteScope || /^[a-f0-9]{64}$/.test(scope.remoteScope));
}
export interface DeliveryLine {
  key: string;
  fingerprint: string;
  priority: 1 | 2 | 3 | 4;
  text: string;
  /** A close-out can only be shown for a previously confirmed, open item. */
  closed?: true;
  mailId?: string;
}

// Only host-generated identifiers and finite classifications enter the prefix.
// Do not render names, question bodies, review notes, errors or paths here.
const safeId = /^[a-zA-Z0-9_.:-]{1,100}$/;
export function workerDeliveryLine(scope: DeliveryScope, row: SessionMeta,
  human?: { questionId?: string; approvalId?: string }): DeliveryLine | undefined {
  const delivery = versionedDelivery(row);
  if (!delivery || !scope.branch || row.workspaceId !== scope.workspaceId || row.hidden || row.retainedWorktreeOnly ||
      row.expertFriend || row.parentSessionId || !safeId.test(row.id) || !matches(scope, delivery.origin)) return;
  const { round, revision, review, operation } = delivery;
  if (!Number.isSafeInteger(round) || !Number.isSafeInteger(revision) || round < 1 || revision < 1) return;
  const stopped = row.archived || review === 'stopped' || review === 'passed';
  const key = 'session:' + row.id;
  const label = 'sessionId=' + row.id + ' R' + round + '/V' + revision;
  const routeBlocked = row.workerRouting?.phase === 'blocked';
  const failCount = delivery.checks?.filter(item => item.required && item.status === 'fail').length ?? 0;
  const missingCount = unresolvedRequiredChecks(delivery).filter(item => item.status === 'unchecked').length;
  const changed = (review === 'working' && delivery.lastOperation?.kind === 'amend' &&
    delivery.lastOperation.messageId === delivery.origin.inputId) || (!!delivery.evidenceRequirementsRef &&
    delivery.evidenceRequirementsRef !== delivery.requirementsRef);
  const invalidated = review === 'pending' && !!row.acceptanceLog?.some(item =>
    item.round === round && item.decision === 'verified');
  const gate = hasRedGate(row.dimensionGates);
  const approval = human?.approvalId ?? (row.activity?.kind === 'blocked' && !human?.questionId && row.activity.event !== 'gui-user-question');
  const question = human?.questionId ?? (row.activity?.kind === 'waiting_input' || row.activity?.event === 'gui-user-question');
  const route = routeBlocked && row.workerRouting?.attempts?.at(-1);
  const fingerprint = JSON.stringify([round, revision, review, delivery.deliveryRef, delivery.requirementsRef,
    stopped, delivery.goal, delivery.noticeIssue, operation?.kind, operation?.stage, operation?.id, gate, failCount, missingCount, changed,
    question, approval, route && route.attempt, delivery.linked, invalidated]);
  const note = (priority: DeliveryLine['priority'], status: string): DeliveryLine =>
    ({ key, fingerprint, priority, text: label + ' ' + status });
  if (stopped) return { ...note(4, review === 'passed' ? 'accepted' : 'closed'), closed: true };
  if (operation?.stage === 'unknown' || routeBlocked) return note(1, 'blocked, verify outcome before any retry');
  if (question || approval) return note(1, approval ? 'waiting for human approval' : 'waiting for a human answer');
  if (operation) return; // A reservation can still roll back. Wait for the outcome.
  if (changed) return note(1, 'requirements changed, recheck before acting');
  if (review === 'deferred') return;
  if (gate) return note(2, 'blocked by dimension gate');
  if (review === 'verified') {
    if (failCount || missingCount) return note(2, 'required checks unresolved, review again');
    if (requiresHumanReview(delivery)) return note(3, 'verified, awaiting human acceptance');
    if (delivery.goal === 'integrate') return note(2, 'verified, awaiting integration');
    return { ...note(4, 'verified'), closed: true };
  }
  if (review !== 'pending') return { ...note(4, 'working, prior review no longer current'), closed: true };
  if (!delivery.mail && !delivery.request && !delivery.rechecked && delivery.noticeIssue &&
      row.meta?.workerCompletionNotice === 'enabled') return note(1, delivery.noticeIssue === 'mismatch'
    ? 'delivery receipt mismatch, check handoff' : 'delivery receipt unconfirmed, check handoff');
  if (failCount) return note(2, 'required checks failed=' + failCount);
  if (invalidated) return note(2, 'prior verification no longer current, review again');
  const mailId = delivery.request?.messageId ?? delivery.mail?.messageId;
  if (row.meta?.workerCompletionNotice === 'silent' && !mailId) return;
  if (missingCount) return note(2, 'required checks unverified=' + missingCount);
  if (mailId && delivery.execution && !delivery.turn && !delivery.linked) return note(3, 'confirm link to current execution');
  return { ...note(round > 1 ? 2 : 3, round > 1 ? 'new delivery awaiting review' : 'awaiting review'),
    mailId: mailId ?? delivery.noticeId };
}

export function queueDeliveryLine(scope: DeliveryScope, problem: QueueProblem): DeliveryLine | undefined {
  if (problem.owner !== 'scheduler' || !matches(scope, problem) || !safeId.test(problem.queueId) ||
      !['blocked', 'failed'].includes(problem.state)) return;
  return {
    key: 'queue:' + problem.queueId,
    fingerprint: JSON.stringify([problem.queueRevision, problem.state, problem.sessionId]),
    priority: problem.state === 'blocked' ? 1 : 3,
    text: 'queueId=' + problem.queueId + ' ' + problem.state + ', check before retrying'
  };
}

const LINE_LIMIT = 8;
const CACHE_LIMIT = 256;
export const DELIVERY_DELTA_CHAR_LIMIT = 1600;
const points = (s: string) => Array.from(s).length;
const prefix = '[muster:delivery-delta] Current changes. Verify details with host.sessions.observe.';
const end = '[/muster:delivery-delta]';

/** On a shared Pi session, desktop hints can occur in earlier foreground,
 * background and notification prompts. Match only the generated envelope. */
export function withoutDesktopDelta(text: string): string {
  const trigger = HOST_NOTIFICATION_TRIGGER + '\n';
  const notice = SCHEDULER_BACKGROUND_TURN_NOTICE + '\n\n';
  let at = text.startsWith(trigger) ? trigger.length : 0;
  if (text.startsWith(notice, at)) at += notice.length;
  if (!text.startsWith(prefix + '\n', at)) return text;
  const close = end + '\n\n';
  const stop = text.indexOf(close, at);
  if (stop < 0 || stop - at > DELIVERY_DELTA_CHAR_LIMIT) return text;
  return text.slice(0, at) + text.slice(stop + close.length);
}

export interface DeliveryDigest { text: string; entries: DeliveryLine[]; omitted: number }
export class DeliveryBaseline {
  // Shared limit for confirmed fingerprints and unconfirmed waiting positions.
  private items = new Map<string, { known?: string; waiting?: number }>();
  // The queue can exceed the fingerprint cache. These four cursors affect
  // display order only and never grant confirmation or hide an item.
  private overflowAfter: Partial<Record<DeliveryLine['priority'], string>> = {};
  private order = 0;
  after?: string;

  waitingWorkers(): string[] {
    return [...this.items].filter(([key, item]) => key.startsWith('session:') && item.waiting)
      .sort((a, b) => a[1].waiting! - b[1].waiting!).map(([key]) => key.slice('session:'.length));
  }

  /** A driver with no proof of continuity can still fairly rotate a bounded overview. */
  forgetContext(attempted?: DeliveryDigest): void {
    for (const [key, item] of this.items) {
      if (!item.waiting) this.items.delete(key);
      else item.known = undefined;
    }
    for (const line of attempted?.entries ?? []) {
      const item = this.items.get(line.key);
      if (item) item.waiting = ++this.order;
    }
  }

  prepare(lines: readonly DeliveryLine[], maxChars = DELIVERY_DELTA_CHAR_LIMIT,
    included: ReadonlySet<string> = new Set()): DeliveryDigest {
    const eligible: DeliveryLine[] = [];
    for (const line of lines) {
      const prior = this.items.get(line.key);
      if (line.closed && !prior?.known) {
        this.items.delete(line.key);
        continue;
      }
      if (prior?.known === line.fingerprint) {
        prior.waiting = undefined;
        this.items.delete(line.key);
        this.items.set(line.key, prior);
        continue;
      }
      if (line.mailId && included.has(line.mailId)) continue;
      if (!prior?.waiting) this.items.set(line.key, { known: prior?.known, waiting: ++this.order });
      eligible.push(line);
    }
    // Do not infer removal from absence. A page can be partial or unavailable.
    // Once the cache is full, evicted IDs have lost their age. Rotate by
    // stable ID within each priority to avoid restarting at the same tail.
    const age = (line: DeliveryLine) => this.items.get(line.key)!.waiting!;
    const overflow = this.items.size > CACHE_LIMIT;
    const rank = overflow ? (line: DeliveryLine) => Number(line.key <= (this.overflowAfter[line.priority] ?? '')) : age;
    eligible.sort((a, b) => a.priority - b.priority || rank(a) - rank(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    let promoted: DeliveryLine | undefined;
    if (eligible.length > LINE_LIMIT && eligible[LINE_LIMIT - 1]!.priority > 1) {
      let oldest = LINE_LIMIT - 1;
      for (let i = LINE_LIMIT; i < eligible.length; ++i) {
        if (age(eligible[i]!) < age(eligible[oldest]!)) oldest = i;
      }
      if (oldest !== LINE_LIMIT - 1) {
        promoted = eligible.splice(oldest, 1)[0]!;
        eligible.splice(LINE_LIMIT - 1, 0, promoted);
      }
    }
    if (this.items.size > CACHE_LIMIT) {
      for (const [key, item] of this.items) {
        if (this.items.size <= CACHE_LIMIT) break;
        if (!item.waiting) this.items.delete(key);
      }
      // Keep the oldest waiting positions, including any waiting on another page.
      const keys = [...this.items.keys()];
      while (this.items.size > CACHE_LIMIT) this.items.delete(keys.pop()!);
    }
    const empty = { text: '', entries: [], omitted: eligible.length };
    if (!eligible.length || maxChars <= 0) return empty;
    const entries = eligible.slice(0, LINE_LIMIT);
    for (;;) {
      const omitted = eligible.length - entries.length;
      const text = [prefix, ...entries.map(line => line.text), ...(omitted ? ['Additional changes=' + omitted] : []), end].join('\n');
      if (points(text) <= Math.min(maxChars, DELIVERY_DELTA_CHAR_LIMIT)) {
        // Resume the bounded worker page after what fit, never after a promoted
        // out-of-order item. Advancing past the entire sampled page loses its tail.
        if (overflow) for (const line of entries) {
          if (line === promoted) continue;
          this.overflowAfter[line.priority] = line.key;
          if (line.key.startsWith('session:')) this.after = line.key.slice('session:'.length);
        }
        return { text, entries, omitted };
      }
      if (!entries.pop()) return empty;
    }
  }

  confirm(batch: DeliveryDigest, current: ReadonlyMap<string, DeliveryLine>): number {
    let confirmed = 0;
    for (const item of batch.entries) {
      if (current.get(item.key)?.fingerprint !== item.fingerprint) continue;
      confirmed++;
      this.items.delete(item.key);
      if (!item.closed) this.items.set(item.key, { known: item.fingerprint });
    }
    while (this.items.size > CACHE_LIMIT) this.items.delete(this.items.keys().next().value!);
    return confirmed;
  }
}
