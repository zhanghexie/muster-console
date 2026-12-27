import type { AppContext } from '../context';
import { runOutsideAgentScope } from '../agent/agentScope';
import { agentMailIdForKey, deliverAgentMessage } from '../messages/deliver';
import { hasAgentMessageInStore, onAgentMessageAppended, pruneDeliveryMail, readAgentMessageBody, readAgentMessageEntry, readAgentMessageLedger } from '../metaAgent/messageStore';
import type { AgentMessageLedgerEntry } from '../../shared/agentMessage';
import type { ObservedReply } from '../../shared/sessionObservation';
import type { SessionMeta } from '../../shared/types';
import { currentWorkerDelivery, versionedDelivery, workerDeliveryAssignmentId, workflowWorkerDeliveryId, type WorkerDeliveryTurn } from '../../shared/workerDelivery';
import { DeliveryRounds } from './deliveryRounds';
import { DeliveryDecisions } from './deliveryDecisions';
import { measureBacklog, measureDelivery, measuringDelivery } from './deliveryDiagnostics';

interface WorkflowDelivery {
  workspaceId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  summary?: string;
}

function noticeKey(assignmentId: string): string {
  return `worker-completion:${assignmentId}`;
}

function noticeRecipient(workspaceId: string): string {
  return `orchestrator:${workspaceId}`;
}

function turnStatus(reply: ObservedReply): WorkerDeliveryTurn['status'] | undefined {
  if (reply.status === 'completed') return 'completed';
  if (reply.status === 'aborted') return 'cancelled';
  if (reply.status === 'error') return /timed out|timeout|超时/i.test(reply.error ?? '') ? 'timed-out' : 'failed';
  return undefined;
}

export class WorkerDeliveryService {
  private readonly notifications = new Map<string, Promise<void>>();
  private stopped = false;

  readonly rounds: DeliveryRounds;
  readonly decisions: DeliveryDecisions;

  constructor(private readonly ctx: AppContext) {
    this.rounds = new DeliveryRounds(ctx);
    this.decisions = new DeliveryDecisions(this.rounds);
  }

  private currentSession(sessionId: string): SessionMeta | undefined {
    const session = this.ctx.sessions.peek(sessionId);
    return session && !session.hidden && !session.archived && session.launchKind !== 'shell' ? session : undefined;
  }

  private recordMail(workspaceId: string, entry: AgentMessageLedgerEntry): void {
    if (entry.kind !== 'handoff' || entry.receipt !== 'stored' || entry.to !== noticeRecipient(workspaceId)) return;
    const session = this.currentSession(entry.from);
    const assignmentId = session && workerDeliveryAssignmentId(session);
    if (!session || versionedDelivery(session) || session.workspaceId !== workspaceId || !assignmentId || entry.ts < session.createdAt) return;
    this.ctx.sessions.updateWorkerDelivery(session.id, assignmentId, current =>
      current.mail && (current.mail.messageId === entry.id || current.mail.storedAt > entry.ts) ? current : {
        ...current,
        mail: { messageId: entry.id, mailboxWorkspaceId: workspaceId, storedAt: entry.ts }
      });
  }

  private storedNotice(workspaceId: string, assignmentId: string): boolean {
    return hasAgentMessageInStore(workspaceId, agentMailIdForKey('host', noticeRecipient(workspaceId), noticeKey(assignmentId)));
  }

  shouldFoldHandoff(session: SessionMeta | undefined, workspaceId: string, to: string): boolean {
    const assignmentId = session && workerDeliveryAssignmentId(session);
    if (!session || !assignmentId || session.workspaceId !== workspaceId || to !== noticeRecipient(workspaceId)) return false;
    const output = currentWorkerDelivery(session)?.workflowOutput;
    const noticeId = output ? workflowWorkerDeliveryId(output.runId, output.attemptId) : assignmentId;
    return this.storedNotice(workspaceId, noticeId);
  }

  private async sendNotice(workspaceId: string, assignmentId: string, sessionId: string, text: string,
    expectedSessionAssignmentId = assignmentId): Promise<void> {
    if (this.stopped) return;
    const inFlightKey = JSON.stringify([workspaceId, assignmentId]);
    const current = this.notifications.get(inFlightKey);
    if (current) return current;
    const job = runOutsideAgentScope(async () => {
      const session = this.currentSession(sessionId);
      if (!session || versionedDelivery(session) || workerDeliveryAssignmentId(session) !== expectedSessionAssignmentId ||
          currentWorkerDelivery(session)?.mail || this.storedNotice(workspaceId, assignmentId)) return;
      await deliverAgentMessage(this.ctx, {
        from: 'host',
        to: noticeRecipient(workspaceId),
        workspaceId,
        subject: 'Worker 交付回执',
        text,
        idempotencyKey: noticeKey(assignmentId)
      });
    });
    this.notifications.set(inFlightKey, job);
    try { await job; }
    finally { if (this.notifications.get(inFlightKey) === job) this.notifications.delete(inFlightKey); }
  }

  private notifyDeclaredDone(session: SessionMeta, turn: WorkerDeliveryTurn): void {
    if (session.meta?.workerCompletionNotice !== 'enabled' || session.phase?.value !== 'done' ||
        session.phase.source === 'user' || turn.finishedAt < session.phase.ts || turn.status !== 'completed' || !session.workspaceId) return;
    const assignmentId = workerDeliveryAssignmentId(session);
    if (!assignmentId || currentWorkerDelivery(session)?.mail) return;
    const text = `Worker「${session.name}」已标完成，待验收。派活 ${assignmentId}，会话 ${session.id}` +
      (turn.messageId ? `，回复 ${turn.messageId}` : '') +
      '。使用 host.sessions.observe 查看该会话的结果。';
    void this.sendNotice(session.workspaceId, assignmentId, session.id, text).catch(error =>
      console.error('[worker-delivery] could not save completion receipt', error));
  }

  private recordTurn(sessionId: string, turn: WorkerDeliveryTurn): void {
    if (this.stopped) return;
    const session = this.currentSession(sessionId);
    const assignmentId = session && workerDeliveryAssignmentId(session);
    if (!session || !assignmentId || turn.finishedAt < session.createdAt) return;
    if (versionedDelivery(session)) {
      if (turn.messageId) this.rounds.settle(sessionId, turn);
      return;
    }
    this.ctx.sessions.updateWorkerDelivery(sessionId, assignmentId, current =>
      current.turn && (current.turn.finishedAt > turn.finishedAt ||
        current.turn.finishedAt === turn.finishedAt && current.turn.status === turn.status && current.turn.messageId === turn.messageId)
        ? current : { ...current, turn });
    this.notifyDeclaredDone(session, turn);
  }

  observeGuiTurn(sessionId: string, latestReply: () => ObservedReply | null | undefined): void {
    const session = this.currentSession(sessionId);
    if (!session || !workerDeliveryAssignmentId(session)) return;
    const reply = latestReply();
    if (!reply || reply.finishedAt === null) return;
    const status = turnStatus(reply);
    if (status) this.recordTurn(sessionId, { status, finishedAt: reply.finishedAt, messageId: reply.messageId });
  }

  async publishWorkflow(delivery: WorkflowDelivery): Promise<void> {
    const { workspaceId, runId, nodeId, attemptId, sessionId, summary } = delivery;
    const session = this.currentSession(sessionId);
    const sessionAssignmentId = session && workerDeliveryAssignmentId(session);
    if (!session || !sessionAssignmentId || session.workspaceId !== workspaceId ||
        session.meta?.workflowRunId !== runId || session.meta?.workflowNodeId !== nodeId) return;
    const workflowOutput = { runId, nodeId, attemptId };
    this.ctx.sessions.updateWorkerDelivery(sessionId, sessionAssignmentId, current =>
      current.workflowOutput?.attemptId === attemptId ? current : { ...current, workflowOutput });
    await this.sendNotice(workspaceId, workflowWorkerDeliveryId(runId, attemptId), sessionId,
      `工作流节点「${nodeId}」已发布产物。运行 ${runId}，尝试 ${attemptId}，会话 ${sessionId}。` +
      (summary ? ` 摘要：${summary.slice(0, 500)}。` : '') + ' 使用 host.workflow.run 的 get 动作查看产物。', sessionAssignmentId);
  }

  attach(): () => Promise<void> {
    const subscriptions = [
      onAgentMessageAppended((workspaceId, entry) => this.recordMail(workspaceId, entry)),
      this.ctx.sessions.onSessionRemoved(session => {
        const ws = session.workspaceId;
        if (!ws || !session.meta?.workerCompletionNotice) return;
        // Serialize behind a possible draft write. A reused or retained session
        // must never lose its new operation to delayed cleanup of an older row.
        void this.rounds.run(session.id, () => pruneDeliveryMail(ws,
          id => id === session.id && !this.ctx.sessions.peek(id) && this.ctx.sessions.peekEnded(id)?.workspaceId === ws))
          .catch(error => console.error('[worker-delivery] removed session draft cleanup failed', session.id, error));
      }),
      this.ctx.sessions.onLifecycle((session, previous, next) => {
        if (this.ctx.sessions.isChatRuntime(session.runtime) || previous !== 'working' || next !== 'idle') return;
        if (versionedDelivery(session)) {
          this.rounds.track(session.id, 'cli-idle', async (row, d) => {
            if (!d.operation && (d.mail || d.request)) await this.rounds.refresh(row, d);
          });
          return;
        }
        if (session.phase?.value === 'done') this.recordTurn(session.id, { status: 'completed', finishedAt: Date.now() });
      }),
      this.ctx.sessions.onPhaseFlip((session, next) => {
        if (versionedDelivery(session)) {
          if (next === 'done' || next === 'needs_you') this.rounds.declare(session, next);
          return;
        }
        if (next !== 'done' || session.phase?.source === 'user' || this.ctx.sessions.isChatRuntime(session.runtime)) return;
        if (session.lifecycle === 'idle') this.recordTurn(session.id, { status: 'completed', finishedAt: Date.now() });
      })
    ];
    const recover = setImmediate(() => this.recover());
    return async () => {
      this.stopped = true;
      clearImmediate(recover);
      for (const off of subscriptions) off();
      await this.rounds.drain();
      await Promise.allSettled(this.notifications.values());
    };
  }

  async recoverRounds(stage: 'mail' | 'evidence' | 'all' = 'all'): Promise<void> {
    const started = measuringDelivery() ? performance.now() : undefined;
    let failures = 0;
    const workers = this.ctx.sessions.list().filter(s => s.workspaceId && s.meta?.workerCompletionNotice);
    // Also cover a workspace whose last ordinary Worker was removed before the
    // removal hook could finish. A missing row alone is not proof of deletion.
    if (stage !== 'evidence') for (const ws of new Set(this.ctx.workspaces.list().map(workspace => workspace.id))) {
      if (this.stopped) return;
      try {
        await pruneDeliveryMail(ws, (id, op) => {
          const row = this.ctx.sessions.peek(id);
          if (!row) return this.ctx.sessions.peekEnded(id)?.workspaceId === ws;
          const d = versionedDelivery(row);
          return row.workspaceId === ws && !!row.meta?.workerCompletionNotice &&
            (row.archived === true || d?.review === 'stopped' || d?.review === 'passed' || d?.operation?.id !== op);
        });
      } catch (error) { failures++; console.error('[worker-delivery] draft cleanup failed', ws, error); }
    }
    let count = 0;
    for (const session of workers) {
      const d = versionedDelivery(session);
      if (!d) continue;
      if (session.archived || session.hidden || d.review === 'stopped' || d.review === 'passed') continue;
      const mailOp = d.operation?.kind === 'return' || d.operation?.kind === 'amend';
      if (stage === 'mail' && !mailOp || stage === 'evidence' && mailOp) continue;
      if (stage === 'evidence' && count % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      if (this.stopped) return;
      count++;
      try {
        await this.rounds.run(session.id, async () => {
          const row = this.rounds.row(session.id);
          await this.decisions.recover(row);
          if (stage !== 'mail') await this.rounds.reconcile(row);
        });
      } catch (error) { failures++; console.error('[worker-delivery] recovery failed', session.id, error); }
    }
    if (started !== undefined) {
      measureDelivery({ kind: 'recovery', stage, failures, inspected: count, ms: performance.now() - started });
      if (stage !== 'mail') measureBacklog(workers);
    }
  }

  private recover(): void {
    const pending = this.ctx.sessions.list().filter(session => !versionedDelivery(session) && session.meta?.workerCompletionNotice === 'enabled' &&
      session.phase?.value === 'done' && session.phase.source !== 'user' && !session.archived && !!session.workspaceId);
    for (const workspaceId of new Set(pending.map(session => session.workspaceId!))) {
      try {
        const ids = new Set(pending.filter(session => session.workspaceId === workspaceId).map(session => session.id));
        for (const entry of readAgentMessageLedger('', workspaceId).messages) {
          if (ids.has(entry.from)) this.recordMail(workspaceId, entry);
        }
        for (const id of ids) {
          const session = this.currentSession(id);
          if (!session) continue;
          const turn = currentWorkerDelivery(session)?.turn;
          if (turn) this.notifyDeclaredDone(session, turn);
          else if (this.ctx.sessions.isChatRuntime(session.runtime)) this.observeGuiTurn(id, () => this.ctx.agentSessions?.observe(id)?.lastReply);
        }
      } catch (error) { console.error('[worker-delivery] could not recover completion receipts', workspaceId, error); }
    }
  }
}

export async function publishWorkflowWorkerDelivery(ctx: AppContext, delivery: WorkflowDelivery): Promise<void> {
  await ctx.workerDelivery?.publishWorkflow(delivery);
}

export function readWorkerDeliveryReport(ctx: AppContext, sessionId: string, messageId: string): { subject?: string; text: string } {
  const session = ctx.sessions.get(sessionId);
  const saved = session && currentWorkerDelivery(session)?.mail;
  if (!session || !saved || saved.messageId !== messageId || session.workspaceId !== saved.mailboxWorkspaceId) {
    throw new Error('Worker delivery report is no longer associated with this session.');
  }
  const entry = readAgentMessageEntry(saved.mailboxWorkspaceId, messageId);
  if (!entry || entry.kind !== 'handoff' || entry.from !== sessionId || entry.to !== noticeRecipient(saved.mailboxWorkspaceId)) {
    throw new Error('Worker delivery report is unavailable.');
  }
  return { ...(entry.subject ? { subject: entry.subject } : {}), text: readAgentMessageBody('', saved.mailboxWorkspaceId, entry) };
}
