/** One durable mailbox. Only GUI initial assignments use the native turn prefix. */
import path from 'node:path';
import { t } from '../../shared/i18n';
import { semanticOperationsFor, type SemanticOperations } from '../runtimeKernel/semanticOperations';
import { createHash, randomUUID } from 'node:crypto';
import type { RemoteSchedulerBinding } from '../../shared/turnGate';
import type { AppContext } from '../context';
import { runOutsideAgentScope } from '../agent/agentScope';
import { agentMessagesFilePath, listAgentMessageWorkspaceIds, mailboxEntries, markAgentMessagesReadInStore, readAgentMessageBody,
  recordAgentMessageWakeFailureInStore, updateAgentMessageWakeInStore } from '../metaAgent/messageStore';
import { deliverMailboxNotice } from './communication';
import type { RuntimeDeliveryResult } from '../../shared/runtimeCommunication';
import { isHostNotification } from '../../shared/hostNotification';
import { hostNotificationDelivery } from './hostNotifications';
import { canInterruptSession } from './interruptAuthorization';
import { getSubscriptionPolicyStore } from '../orchestrator/subscriptionPolicyStore';
import { effectivePolicyTiming } from '../../shared/subscriptionPolicy';
import { controlRootFor } from '../workspacePaths';
import { isSchedulerWaitingOnHuman } from '../schedulerStatusStore';
import { deliverSession } from '../agentSession/delivery';
import { formatResumeBrief } from '../../shared/interruptSnapshot';
import { isPendingInitialAssignment, type AgentMessageLedgerEntry } from '../../shared/agentMessage';
import { versionedDelivery } from '../../shared/workerDelivery';
import { completionNoticePrefix, legacyNoticeWorker } from '../tasks/deliveryNotice';

type WakeSender = (...args: Parameters<typeof deliverMailboxNotice>) => Promise<boolean | RuntimeDeliveryResult>;
const services = new WeakMap<AppContext, MailboxWakes>();
const closedContexts = new WeakSet<AppContext>();
const WAKE_RETRY_DELAYS = [500, 1500, 4000, 30000] as const;
const MAX_WAKE_FAILURES = WAKE_RETRY_DELAYS.length + 1;
export type MailboxWakeOwner = (() => void) & { drain(): Promise<void> };

export class MailboxWakes {
  private holds = new Map<string, number>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private delayed = new Set<string>();
  private running = new Map<string, Promise<void>>();
  private rerun = new Set<string>();
  private expedite = new Set<string>();
  private disposed = false;
  private readonly admission = new AbortController();
  private retries = new Map<string, number>();
  private retryDelay = new Map<string, number>();
  private assignmentKicks = new Set<string>();
  constructor(private ctx: AppContext, private send: WakeSender = deliverMailboxNotice,
    private retryDelays: readonly number[] = WAKE_RETRY_DELAYS) {}

  request(recipient: string, workspaceId: string, subscriptionEvent = false): void {
    if (this.disposed) return;
    const key = JSON.stringify([recipient, workspaceId]);
    if (this.holds.has(key)) return;
    if (this.running.has(key)) {
      if (!subscriptionEvent) { this.retryDelay.delete(key); this.expedite.add(key); }
      this.rerun.add(key); return;
    }
    if (this.timers.has(key)) {
      if (subscriptionEvent || !this.delayed.has(key)) return;
      clearTimeout(this.timers.get(key));
      this.timers.delete(key); this.delayed.delete(key); this.retryDelay.delete(key);
    }
    const delay = this.retryDelay.get(key) ?? 120;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.delayed.delete(key);
      void this.flush(recipient, workspaceId);
    }, delay);
    if (delay > 120) this.delayed.add(key);
    this.retryDelay.delete(key);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  flush(recipient: string, workspaceId: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const key = JSON.stringify([recipient, workspaceId]);
    if (this.holds.has(key)) return Promise.resolve();
    const active = this.running.get(key);
    if (active) return active;
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer);
    this.timers.delete(key);
    this.delayed.delete(key);
    const job = runOutsideAgentScope(() => this.deliver(recipient, workspaceId)).catch(error => {
      console.warn('[mailbox] 收信提醒失败，信件已保留', recipient, error);
    }).finally(() => {
      this.running.delete(key);
      if (this.rerun.delete(key)) {
        if (this.expedite.delete(key)) this.retryDelay.delete(key);
        this.request(recipient, workspaceId);
      } else this.expedite.delete(key);
    });
    this.running.set(key, job);
    return job;
  }

  private retry(key: string, maxDelay = Infinity): void {
    const attempt = Math.min(this.retries.get(key) ?? 0, this.retryDelays.length - 1);
    this.retries.set(key, attempt + 1);
    this.retryDelay.set(key, Math.min(this.retryDelays[attempt] ?? 30000, maxDelay));
    this.rerun.add(key);
  }

  /** Only a live assignment owned by the receiving scheduler can bind a wake.
   * An arbitrary sender, a workspace hint or a scope on its own cannot. */
  private schedulerBinding(recipient: string, message: AgentMessageLedgerEntry): RemoteSchedulerBinding | false | undefined {
    const scope = message.meta?.deliveryScope;
    if (!recipient.startsWith('orchestrator:') || !scope || scope === 'local') return;
    // Only a versioned completion notice can speak on behalf of a Worker.
    if (message.from === 'host' && !message.meta?.deliveryRound) return false;
    const workerId = message.from === 'host' ? message.meta?.deliveryWorkerId ?? legacyNoticeWorker(message.text) : message.from;
    const row = workerId && (this.ctx.sessions.peek?.(workerId) ?? this.ctx.sessions.get(workerId));
    const delivery = row && versionedDelivery(row);
    if (!row || row.archived || !row.workspaceId || recipient !== 'orchestrator:' + row.workspaceId ||
        !delivery || !delivery.origin.remote || scope !== delivery.origin.remoteScope || !delivery.origin.schedulerSessionId) return false;
    const branch = this.ctx.orchestrator?.buckets?.get(row.workspaceId)?.schedulerSession?.sessionId;
    if (branch && branch !== delivery.origin.schedulerSessionId) return false;
    return { remoteScope: scope, schedulerSessionId: delivery.origin.schedulerSessionId };
  }

  /** Re-evaluate at native admission too. A stored but superseded letter remains readable. */
  private currentDeliveryMail(recipient: string, message: AgentMessageLedgerEntry): boolean {
    const scope = message.meta?.deliveryScope;
    if (scope && scope !== 'local' && (!this.ctx.isRemoteDeliveryAuthorized?.(scope) ||
        this.schedulerBinding(recipient, message) === false)) return false;
    if (!message.meta?.deliveryRound) return true;
    if (recipient.startsWith('orchestrator:')) {
      const automated = message.from === 'host';
      const legacy = automated && !message.meta.deliveryWorkerId;
      const id = legacy ? legacyNoticeWorker(message.text) : automated ? message.meta.deliveryWorkerId : message.from;
      if (!id) return false;
      const row = this.ctx.sessions.peek?.(id) ?? this.ctx.sessions.get(id);
      const d = versionedDelivery(row);
      if (!row || row.archived || recipient !== 'orchestrator:' + row.workspaceId || !d ||
          d.review === 'stopped' || d.review === 'passed' || d.round !== message.meta.deliveryRound ||
          d.requirementsRef !== message.meta.deliveryRequirementsRef || scope !== (d.origin.remoteScope ?? 'local')) return false;
      if (automated && (d.review !== 'pending' || !d.execution || d.noticeIssue === 'mismatch' ||
          d.noticeId && d.noticeId !== message.id)) return false;
      return legacy ? message.text.startsWith(completionNoticePrefix(row.id, d))
        : d.execution?.turnId === message.meta.deliveryExecutionId;
    }
    const delivery = versionedDelivery(this.ctx.sessions.peek?.(recipient) ?? this.ctx.sessions.get(recipient));
    return !!delivery && !delivery.operation && !delivery.rechecked && delivery.review !== 'stopped' && delivery.review !== 'passed' &&
      delivery.origin.inputId === message.id && delivery.round === message.meta.deliveryRound &&
      delivery.requirementsRef === message.meta.deliveryRequirementsRef &&
      scope === (delivery.origin.remoteScope ?? 'local') && (!delivery.origin.remote || !!delivery.origin.remoteScope);
  }

  private async deliver(recipient: string, workspaceId: string): Promise<void> {
    const root = this.ctx.workspaces.list().find(w => w.id === workspaceId)?.path;
    if (!root || !mailboxEntries(workspaceId, { recipient, pending: true }).some(m =>
      (m.to === recipient || m.to === 'scheduler' && recipient === `orchestrator:${workspaceId}`) &&
      !m.read && !m.notifiedAt && !m.initialAssignmentReceipt)) return;
    let journal: SemanticOperations;
    try { journal = semanticOperationsFor(this.ctx, recipient,
      path.dirname(path.dirname(agentMessagesFilePath(workspaceId))), this.ctx.sessionLogs); }
    catch (error) {
      const ids = mailboxEntries(workspaceId, { recipient, pending: true }).filter(message =>
        (message.to === recipient || message.to === 'scheduler' && recipient === `orchestrator:${workspaceId}`) && !message.read && !message.notifiedAt).map(message => message.id);
      await updateAgentMessageWakeInStore(root, workspaceId, ids, { error: `唤醒状态记录不可用，未提交：${String(error)}` });
      this.ctx.sessions.broadcastMessagesChanged();
      throw error;
    }
    return journal.serial('mailbox-wake', () => this.deliverInner(recipient, workspaceId, journal));
  }

  private async deliverInner(recipient: string, workspaceId: string, journal: SemanticOperations): Promise<void> {
    const root = this.ctx.workspaces.list().find(w => w.id === workspaceId)?.path;
    if (!root) return; // Closed workspaces retain mail without reviving sessions.
    // Plain shell terminals host no model; their letters can never be woken here.
    // Record the definite non-delivery instead of stranding them silently.
    const shellTarget = recipient.startsWith('orchestrator:') ? undefined : this.ctx.sessions.get(recipient);
    if (shellTarget?.expertFriend?.state === 'paused') return;
    if (shellTarget && !shellTarget.archived && shellTarget.launchKind === 'shell') {
      const stranded = mailboxEntries(workspaceId, { recipient, pending: true }).filter(m =>
        (m.to === recipient || m.to === 'scheduler' && recipient === `orchestrator:${workspaceId}`) &&
        m.receipt === 'stored' && !m.read && !m.notifiedAt && !m.wakeError);
      if (stranded.length) {
        await updateAgentMessageWakeInStore(root, workspaceId, stranded.map(m => m.id), { error: '普通 shell 终端不接收唤醒' });
        this.ctx.sessions.broadcastMessagesChanged();
      }
      return;
    }
    const eligible = () => {
      if (this.disposed || this.holds.has(JSON.stringify([recipient, workspaceId])) || !this.ctx.workspaces.list().some(w => w.id === workspaceId)) return false;
      if (recipient.startsWith('orchestrator:')) return true;
      const s = this.ctx.sessions.get(recipient);
      return !!s && !s.archived && s.launchKind !== 'shell' &&
        (!s.expertFriend || s.expertFriend.state === 'active');
    };
    if (!eligible()) {
      // X2-F01: 投递后才归档/删除的目标永远不会被唤醒，信件若静默停格则寄件方
      // 回执永远停在「已存待唤醒」。复用 shell 分支的 stranded 写账模式记一笔
      // 确定性 wakeError（transient 的 disposed/hold 状态不写，等真正的边沿再判）。
      if (!recipient.startsWith('orchestrator:') && !this.disposed && !this.holds.has(JSON.stringify([recipient, workspaceId]))) {
        const s = this.ctx.sessions.get(recipient);
        const reason = s ? (s.archived || s.expertFriend?.state === 'archived' ? '会话已归档，不再唤醒' : undefined) : '会话已删除，不再唤醒';
        if (reason) {
          const stranded = mailboxEntries(workspaceId, { recipient, pending: true }).filter(m =>
            m.to === recipient && m.receipt === 'stored' && !m.read && !m.notifiedAt && !m.wakeError);
          if (stranded.length) {
            await updateAgentMessageWakeInStore(root, workspaceId, stranded.map(m => m.id), { error: reason });
            this.ctx.sessions.broadcastMessagesChanged();
          }
        }
      }
      return;
    }
    // A stop acknowledgement may arrive after the caller's bounded wait expired.
    // Recover the saved letter on the real idle edge, without sending a second stop.
    const target = this.ctx.sessions.get(recipient);
    if (target && (this.ctx.sessions.isChatRuntime(target.runtime)
      ? !!this.ctx.agentSessions && !this.ctx.agentSessions.isBusy(recipient) : target.lifecycle === 'idle' || target.lifecycle === 'exited')) {
      const stopped = mailboxEntries(workspaceId, { recipient, pending: true }).filter(m => m.to === recipient &&
        m.interruption === 'requested' && !m.read && !m.notifiedAt && canInterruptSession(this.ctx, m.from, recipient));
      if (stopped.length) await updateAgentMessageWakeInStore(root, workspaceId, stopped.map(m => m.id), { interruption: 'stopped' });
    }
    // Recover an accepted dispatch before selecting a new batch. If writing
    // mailbox receipts failed, newly arrived letters must not re-send old ones.
    const accepted = new Map([...journal.acceptedCauses('mailbox.wake'), ...journal.acceptedCauses('mailbox.interject')]);
    const uncertain = new Set([...journal.uncertainCauses('mailbox.wake'), ...journal.uncertainCauses('mailbox.interject')]);
    for (const message of mailboxEntries(workspaceId, { recipient, pending: true })) {
      if (message.to !== recipient && !(message.to === 'scheduler' && recipient === `orchestrator:${workspaceId}`) ||
          message.read || message.notifiedAt || message.initialAssignmentReceipt) continue;
      const receipt = accepted.get(message.id);
      if (receipt) {
        const result = receipt.result as RuntimeDeliveryResult | boolean;
        await updateAgentMessageWakeInStore(root, workspaceId, [message.id], { notifiedAt: receipt.at,
          ...(message.interruption === 'delivering' ? { interruption: 'accepted' as const } : {}),
          ...(result && typeof result === 'object' && result.status === 'accepted' ? { deliveryMethod: result.method } : {}) });
        this.ctx.sessions.broadcastMessagesChanged();
      } else if (uncertain.has(message.id) && !message.wakeUncertain) {
        await updateAgentMessageWakeInStore(root, workspaceId, [message.id], { uncertain: true,
          error: '上次投递结果未知，未自动重发；请检查原生会话历史和邮箱回执' });
        this.ctx.sessions.broadcastMessagesChanged();
      }
    }
    const pending = () => mailboxEntries(workspaceId, { recipient, pending: true }).filter(m =>
      (m.to === recipient || m.to === 'scheduler' && recipient === `orchestrator:${workspaceId}`) &&
      m.receipt === 'stored' && !m.read && !m.notifiedAt && !m.wakeUncertain && !m.initialAssignmentReceipt &&
      (!m.meta?.interrupt || m.interruption === 'stopped' || m.interruption === 'pending') && this.currentDeliveryMail(recipient, m));
    const gui = !!target && this.ctx.sessions.isChatRuntime(target.runtime);
    const assignment = gui ? pending().find(isPendingInitialAssignment) : undefined;
    if (assignment && !this.assignmentKicks.has(assignment.id)) {
      // A normal idle turn provides the transport. The native send boundary
      // reserves and prefixes the body. Admission itself is not a receipt.
      const needed = () => eligible() && pending().some(message => message.id === assignment.id);
      try {
        const result = await this.send(this.ctx, recipient, workspaceId, '开始处理宿主分配的任务。',
          `assignment-start-${randomUUID()}`, needed, { signal: this.admission.signal });
        if (result === true || typeof result === 'object' && result.status === 'accepted') {
          this.assignmentKicks.add(assignment.id);
          return;
        }
      } catch (error) {
        this.assignmentKicks.add(assignment.id);
        await updateAgentMessageWakeInStore(root, workspaceId, [assignment.id], {
          error: error instanceof Error ? error.message : String(error)
        });
        this.ctx.sessions.broadcastMessagesChanged();
        throw error;
      }
    }
    // A known pre-submission failure can be recovered by the router or by
    // explicitly retrying the turn; it must not spin up new kickoff turns.
    const delivery = versionedDelivery(target);
    const candidates = pending().filter(message => !gui || !message.meta?.initialAssignment);
    const ordinary: AgentMessageLedgerEntry[] = [];
    const priority: AgentMessageLedgerEntry[] = [];
    const unauthorized: AgentMessageLedgerEntry[] = [];
    for (const message of candidates) {
      if (!message.meta?.interrupt || message.interruption !== 'pending' || message.wakeAtIdle) ordinary.push(message);
      else if (canInterruptSession(this.ctx, message.from, recipient)) priority.push(message);
      else unauthorized.push(message);
    }
    const reason = '打断权限或目标已变化，打断类通知未重试';
    const rejected = unauthorized.filter(m => m.wakeError !== reason);
    if (rejected.length) {
      await updateAgentMessageWakeInStore(root, workspaceId, rejected.map(m => m.id), { error: reason });
      this.ctx.sessions.broadcastMessagesChanged();
    }
    const scope = { recipient, workspaceId, root, journal, eligible, pending };
    // A rejected interrupt must not block an independent ordinary wake.
    try {
      if (priority.length) await this.dispatchBatch(scope, priority, true);
    } finally {
      if (ordinary.length && eligible()) {
        const assignment = delivery && ordinary.find(mail => mail.id === delivery.origin.inputId);
        // A task wake must have one unambiguous cause. Other mail keeps its normal delivery policy.
        await this.dispatchBatch(scope, assignment ? [assignment] : ordinary, false);
      }
    }
  }

  private async dispatchBatch(scope: {
    recipient: string; workspaceId: string; root: string; journal: SemanticOperations;
    eligible(): boolean; pending(): AgentMessageLedgerEntry[];
  }, batch: AgentMessageLedgerEntry[], interrupt: boolean): Promise<void> {
    const { recipient, workspaceId, root, journal, eligible, pending } = scope;
    const target = this.ctx.sessions.get(recipient);
    const first = batch.find(message => !message.meta?.digest);
    if (!first) return;
    // A device Worker cannot read the coordinator's inbox. Keep a precise one-to-one
    // mapping from an addressed letter to a turn and its native acknowledgement.
    const device = target?.deviceExecution;
    if (device) batch = [first];
    // One wake has exactly one origin. The normal post-admission rescan handles
    // other devices and local mail separately without duplicating receipts.
    const binding = this.schedulerBinding(recipient, first);
    if (binding === false) return;
    if (recipient.startsWith('orchestrator:')) {
      batch = batch.filter(message => {
        const other = this.schedulerBinding(recipient, message);
        return other !== false && other?.remoteScope === binding?.remoteScope &&
          other?.schedulerSessionId === binding?.schedulerSessionId;
      });
    }
    if (recipient.startsWith('orchestrator:') && batch.every(message => message.meta?.subscriptionEvent)) {
      const workspace = this.ctx.workspaces.list().find(w => w.id === workspaceId)!;
      const timing = effectivePolicyTiming(getSubscriptionPolicyStore().load(controlRootFor(workspace)).policy);
      const times = batch.filter(message => !message.meta?.digest).map(message => message.ts);
      const delay = Math.min(Math.max(...times) + timing.mergeWindowMs, Math.min(...times) + timing.maxWaitMs) - Date.now();
      if (delay > 0) {
        const key = JSON.stringify([recipient, workspaceId]);
        this.retryDelay.set(key, delay);
        this.rerun.add(key);
        return;
      }
    }
    // Only scheduler subscription events can interject, after their merge window.
    // A definite rejection is recorded per letter and falls back to idle delivery.
    const eventBatch = batch.filter(m => m.meta?.subscriptionEvent && !m.meta?.digest && isHostNotification(m) && !m.wakeAtIdle);
    const orch = this.ctx.orchestrator;
    const eventTimes = eventBatch.map(m => m.ts);
    let eventDue = false, eventDelay = Infinity;
    if (recipient.startsWith('orchestrator:') && eventTimes.length) {
      const workspace = this.ctx.workspaces.list().find(w => w.id === workspaceId)!;
      const timing = effectivePolicyTiming(getSubscriptionPolicyStore().load(controlRootFor(workspace)).policy);
      eventDelay = Math.min(Math.max(...eventTimes) + timing.mergeWindowMs, Math.min(...eventTimes) + timing.maxWaitMs) - Date.now();
      eventDue = eventDelay <= 0;
    }
    if (recipient.startsWith('orchestrator:') && eventDue &&
        orch?.isBusy(workspaceId) && !isSchedulerWaitingOnHuman(this.ctx, workspaceId)) {
      const eventIds = eventBatch.map(m => m.id);
      const delivery = hostNotificationDelivery(this.ctx, workspaceId, eventIds, true, 'steered');
      const prepared = await delivery.prepare();
      if (!prepared) return;
      const preparedIds = prepared.ids;
      // Reserve exactly the prepared batch before native submission. A crash
      // after this point leaves an uncertain receipt rather than replaying it.
      await updateAgentMessageWakeInStore(root, workspaceId, preparedIds, { uncertain: true });
      const reservedDelivery = { ...delivery, prepare: () => prepared, signal: this.admission.signal };
      try {
        const deliveryId = `subscription:${[...preparedIds].sort().join(',')}`;
        const outcome = await journal.run('mailbox.interject', deliveryId, preparedIds, () => deliverSession({
          capabilities: { interject: true, snapshot: false },
          isBusy: () => orch.isBusy(workspaceId),
          wake: async () => ({ status: 'deferred', reason: '等待常规空闲投递' }),
          interject: async () => {
            try { return await orch.interjectHostNotification(workspaceId, reservedDelivery)
              ? { status: 'confirmed' } : { status: 'unsupported', reason: '原生插话不可用' }; }
            catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { deliveryUncertain: true }); }
          },
          queue: async () => {} // The mailbox already persists this batch.
        }, prepared.content, { priority: 'preempt', deliveryId }), result => result.status === 'confirmed');
        if (outcome.status === 'confirmed') {
          const remaining = mailboxEntries(workspaceId, { recipient, pending: true }).filter(m => eventIds.includes(m.id) && !m.read && !m.notifiedAt).map(m => m.id);
          if (remaining.length) await updateAgentMessageWakeInStore(root, workspaceId, remaining, { uncertain: false });
          console.info('[mailbox] event subscription delivery: interject', workspaceId, eventIds.length);
          if (pending().length) this.request(recipient, workspaceId);
          return;
        }
        await updateAgentMessageWakeInStore(root, workspaceId, preparedIds, {
          uncertain: false, atIdle: true, deferred: '等待调度空闲后投递'
        });
        console.warn('[mailbox] event subscription interject unavailable; waiting for idle', workspaceId);
        const key = JSON.stringify([recipient, workspaceId]);
        this.retryDelay.set(key, this.retryDelays[0] ?? 30000);
        this.rerun.add(key);
        return;
      } catch (error) {
        if ((error as { deliveryUncertain?: boolean })?.deliveryUncertain !== true) {
          await updateAgentMessageWakeInStore(root, workspaceId, preparedIds, { uncertain: false, atIdle: true,
            error: error instanceof Error ? error.message : String(error) });
          const key = JSON.stringify([recipient, workspaceId]);
          this.retryDelay.set(key, this.retryDelays[0] ?? 30000); this.rerun.add(key);
        }
        console.error('[mailbox] event subscription interject failed; uncertain input is not replayed', workspaceId, error);
        throw error;
      }
    }
    const hostMessages = recipient.startsWith('orchestrator:') ? batch.filter(isHostNotification) : [];
    const letters = batch.filter(m => !hostMessages.includes(m));
    const notification = hostMessages.length ? hostNotificationDelivery(this.ctx, workspaceId, hostMessages.map(m => m.id), !letters.length) : undefined;
    // Retire cancelled/processed events without opening an empty model turn.
    if (!letters.length && notification && !await notification.prepare()) return;
    const ids = batch.map(m => m.id).sort(), reserved = new Set(ids);
    const id = `mailbox-wake-${createHash('sha256').update(ids.join('\0')).digest('hex')}`;
    const interruptSnapshot = target?.interruptSnapshot;
    const workBrief = interruptSnapshot && letters.some(m => m.interruption === 'stopped')
      ? `\n\n${formatResumeBrief({ sessionName: target.name, snapshot: interruptSnapshot })}` : '';
    const text = letters.length ? `【宿主收信提醒】邮箱收到 ${letters.length} 封新信。请用 host.mail.read 批量读取未读正文。hasMore=true 时按 nextCursor 续收，hasMore=false 或 reason=empty 时结束本次读取。${letters.some(m => m.meta?.interrupt) ? `收到打断类消息，请优先读取信件：${letters.filter(m => m.meta?.interrupt).map(m => m.id).join(', ')}。` : ''}提醒不代表信件已读或任务完成；无需回复本提醒。${workBrief}` : '';
    if (notification && letters.length) {
      const prepare = notification.prepare;
      notification.prepare = async () => await prepare() ?? (pending().some(m => letters.some(letter => letter.id === m.id))
        ? { ids: [], summary: `收到 ${letters.length} 封代理来信`, content: text } : null);
    }
    const key = JSON.stringify([recipient, workspaceId]);
    const recordFailedWake = async (reason: string, error?: unknown): Promise<void> => {
      if (!eligible()) return;
      const failure = await recordAgentMessageWakeFailureInStore(workspaceId, ids, reason, MAX_WAKE_FAILURES);
      if (failure.changed) this.ctx.sessions.broadcastMessagesChanged();
      if (failure.paused) console.warn('[mailbox] 收信提醒重试耗尽，已暂停自动提醒，原信保留', recipient, failure.paused, reason);
      else if (failure.changed && error) console.warn('[mailbox] 收信提醒失败，信件已保留', recipient, error);
      if (pending().some(message => reserved.has(message.id))) this.retry(key);
      else this.retries.delete(key);
    };
    let transportRejected = false;
    try {
      if (interrupt) {
        if (batch.some(m => !canInterruptSession(this.ctx, m.from, m.to))) throw new Error('打断权限或目标已变化，打断类通知未重试');
        await updateAgentMessageWakeInStore(root, workspaceId, ids, { interruption: 'delivering' });
      }
      const result = await journal.run('mailbox.wake', id, ids, async () => {
        try {
          if (!recipient.startsWith('orchestrator:')) await this.ctx.workerDelivery?.rounds?.bindWake(recipient, id, ids);
          let payload = text;
          if (device) {
            if (device.job !== recipient || target.workspaceId !== workspaceId || first.to !== recipient ||
                first.meta?.hostNotification || first.meta?.subscriptionEvent || first.meta?.initialAssignment ||
                first.meta?.deliveryScope && first.meta.deliveryScope !== 'local') {
              return { status: 'unsupported' as const, reason: t('该消息仅保留在调度端，请在本机核对。') };
            }
            const body = readAgentMessageBody(root, workspaceId, first);
            if (!body.trim() || body.length > 120_000) {
              return { status: 'unsupported' as const, reason: t('跨设备信件内容为空或过长，请在本机核对后分段发送。') };
            }
            payload = [
              'Message addressed to this task on the coordinating computer. The full text is below. Do not look for it in this computer’s mailbox. Reply in this conversation. This message grants no new permissions.',
              first.subject, body
            ].filter(Boolean).join('\n\n');
          }
          return await this.send(this.ctx, recipient, workspaceId, payload, id,
            () => eligible() && batch.every(m => this.currentDeliveryMail(recipient, m)) &&
              (!device || this.ctx.sessions.get(recipient)?.deviceExecution?.job === device.job) &&
              mailboxEntries(workspaceId, { recipient, pending: true }).some(m =>
                reserved.has(m.id) && !m.read && !m.notifiedAt && !m.wakeUncertain),
            { signal: this.admission.signal, ...(binding ? { schedulerBinding: binding } : {}),
              ...(interrupt ? { intent: 'interrupt' as const, nativeOnly: true } : {}), ...(notification ? { notification } : {}) });
        } catch (error) {
          transportRejected = true;
          throw error;
        }
      }, result => result === true || typeof result === 'object' && result.status === 'accepted');
      const accepted = result === true || typeof result === 'object' && result.status === 'accepted';
      if (accepted) {
        if (hostMessages.some(m => m.meta?.subscriptionEvent)) console.info('[mailbox] event subscription delivery: idle-wake', workspaceId);
        this.retries.delete(key);
        await updateAgentMessageWakeInStore(root, workspaceId, letters.map(m => m.id), { notifiedAt: Date.now(),
          ...(interrupt ? { interruption: 'accepted' as const } : {}),
          ...(typeof result === 'object' && result.status === 'accepted' ? { deliveryMethod: result.method } : {}) });
        if (device) await markAgentMessagesReadInStore(root, workspaceId, [first.id]);

        this.ctx.sessions.broadcastMessagesChanged();
        // New arrivals while admission waited get their own later batch.
        if (pending().length) this.request(recipient, workspaceId);
      } else {
        if (interrupt) {
          // A delayed unsupported receipt cannot authorize stopping a newer turn.
          const atIdle = typeof result === 'object' && result.status === 'unsupported';
          await updateAgentMessageWakeInStore(root, workspaceId, ids, {
            interruption: 'pending', ...(atIdle ? { atIdle: true as const, deferred: '等待空闲后提醒' } : {})
          });
          if (atIdle) {
            this.ctx.sessions.broadcastMessagesChanged();
            this.request(recipient, workspaceId);
            return;
          }
        }
        const unread = pending().filter(m => reserved.has(m.id));
        if (!unread.length) return;
        const failure = typeof result === 'object' && result.status === 'unsupported';
        const reason = typeof result === 'object' && result.status !== 'accepted' ? result.reason : '当前接入暂未受理';
        if (failure && !interrupt) return await recordFailedWake(reason);
        const reportIds = unread.filter(m => (failure ? m.wakeError : m.wakeDeferred) !== reason).map(m => m.id);
        if (reportIds.length) {
          await updateAgentMessageWakeInStore(root, workspaceId, reportIds, failure ? { error: reason } : { deferred: reason });
          this.ctx.sessions.broadcastMessagesChanged();
        }
        // Waiting for idle or a native handshake does not use a letter's failure budget.
        this.retry(key, eventDelay > 0 ? eventDelay : Infinity);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const uncertain = (error as { deliveryUncertain?: boolean })?.deliveryUncertain === true;
      // Native notifications have their own consumption receipts. Journal and
      // mailbox write failures do not prove the transport rejected the notice.
      if (transportRejected && !uncertain && !notification && !interrupt) {
        await recordFailedWake(reason, error);
        return;
      }
      // The same failing reason must not rewrite the ledger on every retry attempt.
      if (batch.some(m => (uncertain ? !m.wakeUncertain : m.wakeError !== reason))) {
        await updateAgentMessageWakeInStore(root, workspaceId, ids, { error: reason, ...(uncertain ? { uncertain: true as const } : {}) });
        this.ctx.sessions.broadcastMessagesChanged();
      }
      if (!uncertain && pending().some(message => reserved.has(message.id))) {
        this.retry(key);
      }
      throw error;
    }
  }

  scan(recipient?: string): void {
    for (const key of this.retries.keys()) if (!recipient || JSON.parse(key)[0] === recipient) this.retries.delete(key);
    for (const workspaceId of listAgentMessageWorkspaceIds()) {
      const root = this.ctx.workspaces.list().find(w => w.id === workspaceId)?.path;
      if (!root) continue;
      try {
        const targets = new Set(mailboxEntries(workspaceId, { recipient, pending: true })
          .filter(m => m.receipt === 'stored' && !m.read && !m.notifiedAt && !m.initialAssignmentReceipt).map(m => m.to === 'scheduler' ? `orchestrator:${workspaceId}` : m.to));
        for (const target of targets) if (!recipient || target === recipient) this.request(target, workspaceId);
      } catch (error) { console.warn('[mailbox] 无法扫描邮箱，原文件保留', workspaceId, error); }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.admission.abort();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.assignmentKicks.clear();
    this.timers.clear(); this.delayed.clear(); this.rerun.clear(); this.expedite.clear(); this.retries.clear(); this.retryDelay.clear();
  }

  async drain(): Promise<void> {
    // Admission is stopped before dependants close. Wait only after their
    // scheduler/GUI cancellation has released native receipt/gate waiters.
    await Promise.all([...this.running.values()]);
  }

  hold(recipient: string, workspaceId: string): () => void {
    const key = JSON.stringify([recipient, workspaceId]);
    this.holds.set(key, (this.holds.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.holds.get(key) ?? 1) - 1;
      if (left) this.holds.set(key, left); else { this.holds.delete(key); this.request(recipient, workspaceId); }
    };
  }
}

function service(ctx: AppContext): MailboxWakes {
  let value = services.get(ctx);
  if (!value) { value = new MailboxWakes(ctx); services.set(ctx, value); }
  return value;
}
export function requestMailboxWake(ctx: AppContext, recipient: string, workspaceId: string, subscriptionEvent = false): void {
  if (!closedContexts.has(ctx)) service(ctx).request(recipient, workspaceId, subscriptionEvent);
}
export function holdMailboxWake(ctx: AppContext, recipient: string, workspaceId: string): () => void {
  return closedContexts.has(ctx) ? () => {} : service(ctx).hold(recipient, workspaceId);
}
export function flushMailboxWake(ctx: AppContext, recipient: string, workspaceId: string): Promise<void> {
  return closedContexts.has(ctx) ? Promise.resolve() : service(ctx).flush(recipient, workspaceId);
}
export function attachMailboxWakes(ctx: AppContext): MailboxWakeOwner {
  closedContexts.delete(ctx);
  const wakes = service(ctx);
  const off = ctx.sessions.onLifecycle((s, _prev, next) => {
    if (next === 'idle') wakes.scan(s.id);
  });
  const offScheduler = ctx.orchestrator?.onEvent((channel, payload) => {
    if (channel === 'agent:done') {
      const ws = (payload as { workspaceId?: string })?.workspaceId;
      if (ws) { wakes.scan(`orchestrator:${ws}`); }
    }
  });
  wakes.scan();
  const stop = (): void => { closedContexts.add(ctx); off(); offScheduler?.(); wakes.dispose(); services.delete(ctx); };
  return Object.assign(stop, { drain: () => wakes.drain() });
}
