import { WatcherLifetime } from '../watcherLifetime';
import { measureDelivery, measuringDelivery } from '../tasks/deliveryDiagnostics';
import { agentMailIdForKey, deliverAgentMessage } from '../messages/deliver';
import { readAgentMessageBody, readAgentMessageEntry } from '../metaAgent/messageStore';
import { runOutsideAgentScope } from '../agent/agentScope';
import { getWorkflowRuntime } from '../workflow/runtimeRef';
import { boardStatusOfSession } from '../../shared/boardStatus';
import { notifyTriggerOf } from '../../shared/notifyDecision';
import { isSessionStallEligible } from '../../shared/sessionActivity';
import { AlertOutbox, eventBatchKey, pendingAlertKey, type Alert, type AlertBatch, type FiredGuard } from './alertOutbox';
/**
 * 调度事件泵（R1）：入队 + 合并窗口 flush；空闲才 inject（orchestrator.send 同管道）。
 * 守卫 tick（R3）复用同一队列。无 electron 类型依赖，便于离线测。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NotifyFlipEvent } from '../notify/bus';
import {
  clipOrchDetail,
  decideOrchFlush,
  enqueueOrchEvent,
  formatReflogLine,
  isGitReflogRel,
  nextOrchFlushDelay,
  orchEventKey,
  ORCH_DIGEST_MAX,
  ORCH_WAKE_DEFAULTS,


  type OrchEvent,
  type OrchEventKind,
} from '../../shared/notifyQueue';
import {
  decidePolicyAction,
  isPolicyFloorEvent,
  effectivePolicyGuards,
  effectivePolicyTiming,
  type PolicyDecision,
  type PolicyEventView,
  type SubscriptionPolicy
} from '../../shared/subscriptionPolicy';
import {
  evaluateOrchGuards,
  guardKeysToClearOnActivity,
  guardKeysToClearOnPhase,
  guardKeyScope,
  isOrchestratedWorker,
  mergeLastActivityOnLoad,
  ORCH_GUARD_DEFAULTS,
  pruneGuardPersistState,
  slotFreeKey,
  type GuardWorkerSnapshot
} from '../../shared/orchestratorGuards';
import { OrchestratorGuardStateStore } from './guardStateStore';
import { activeWorkerCount, listDelegateQueue, readMaxConcurrentWorkers } from '../tasks/delegateQueue';
import { sourceRootsFor } from '../../shared/workspaceRoots';
import { readGitDirectories } from '../git/repoIdentity';
import { pathKey } from '../pathKey';
import { sourcePathKey } from '../workspacePaths';
import { hasSchedulerPendingQuestion } from '../schedulerStatusStore';
import { tailSummary } from '../../shared/chatTail';
import type { AppContext } from '../context';
import type { SessionMeta } from '../../shared/types';
import { lastActivityAt, sessionActivityParts } from '../../shared/pipelineStatus';
import { t } from '../../shared/i18n';

export type OrchPumpDeps = {
  ctx: AppContext;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void;
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (id: ReturnType<typeof setInterval>) => void;
  enabled?: () => boolean;
  guardsEnabled?: () => boolean;
  mergeWindowMs?: number;
  maxWaitMs?: number;
  /** userData for the event-log outbox and guard activity. Missing only in memory fixtures. */
  guardStateDir?: string;
  /**
   * R-12 态势快照刷新缝：任务翻转 / 相位翻转 / flush 后回调（index 装配 →
   * situationWriter 的 30s 节流重写 SITUATION.md）。回调抛错被吞（fail-open）。
   */
  onSituationChange?: (workspaceId: string) => void;
  /**
   * C1 订阅策略：按工作区取生效策略（index 装配 → SubscriptionPolicyStore）。
   * 缺省或抛错=空策略，即全部内置默认规则（与改造前的硬编码行为一致）。
   * mergeWindowMs/maxWaitMs 显式传入时优先于策略（测试用）。
   */
  policyFor?: (workspaceId: string) => SubscriptionPolicy | null | undefined;
  /** 每次策略判定的回调（规则命中统计；抛错被吞） */
  onPolicyDecision?: (workspaceId: string, decision: PolicyDecision) => void;
};

/** 策略判定之前的旁听者（工作流 waitFor）：看得到被 mute 的事件与未聚合的原始任务翻转 */
export type OrchEventTap = (workspaceId: string, view: PolicyEventView & { detail?: string }) => void;

let pumpRef: OrchestratorEventPump | null = null;

export function bindOrchestratorEventPump(p: OrchestratorEventPump | null): void {
  pumpRef = p;
}

export function getOrchestratorEventPump(): OrchestratorEventPump | null {
  return pumpRef;
}

export function noteMergeBlocked(opts: {
  workspaceId: string;
  sessionId?: string;
  sessionName?: string;
  files: string[];
}): void {
  pumpRef?.enqueue({
    kind: 'merge_blocked',
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName: opts.sessionName,
    detail: `主仓脏文件挡住合入：${opts.files.slice(0, 8).join(', ')}${opts.files.length > 8 ? '…' : ''}`
  });
}

/** R-14 交验前置门红灯：needs_you 被机械门挡下，入队通知调度（建议先打回） */
export function noteDimensionGateRed(opts: {
  workspaceId: string;
  sessionId?: string;
  sessionName?: string;
  detail: string;
}): void {
  pumpRef?.enqueue({
    kind: 'dim_gate_red',
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName: opts.sessionName,
    detail: clipOrchDetail(
      `任务被维度门挡下，未进「需要你」列：${opts.detail}。建议先 sessions.review rejected 打回（红灯详情随打回注入）；确属误报才让用户在全局看板右键强制验收`
    )
  });
}

/** 路由暂停（blocked）：心跳守卫只覆盖 working/quiet，blocked/idle 不报，
 *  故这里直接给调度一条可唤醒事件；去重维度是 attempt（同一 attempt 只报一次，新 attempt 重新武装）。 */
export function noteWorkerRouteBlocked(opts: {
  workspaceId: string;
  sessionId: string;
  sessionName?: string;
  attempt: number;
  reason: string;
  detail?: string;
  retryInitialDelivery?: boolean;
}): void {
  const reason = opts.reason?.trim() || 'delivery-unknown';
  pumpRef?.enqueue({
    kind: 'worker_route_blocked',
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName: opts.sessionName,
    extraKey: String(opts.attempt),
    routeAttempt: opts.attempt,
    detail: clipOrchDetail(
      `Worker 投递暂停（attempt ${opts.attempt}，reason=${reason}）。` +
      (opts.retryInitialDelivery ? '修正配置后调用 host.sessions.recover({sessionId, retryInitialDelivery:true}) 重试原任务。' : '请检查上次尝试后再决定如何继续。') +
      (opts.detail ? ` 服务商错误 ${opts.detail}` : '')
    ),
    view: { trigger: reason, orchestrated: true }
  });
}

export function noteSlotFreed(workspaceId: string): void {
  pumpRef?.onSlotFreed(workspaceId);
}

export function noteSessionEventWriteFailed(opts: {
  workspaceId?: string;
  sessionId: string;
  sessionName: string;
  detail: string;
}): void {
  if (!opts.workspaceId) return;
  pumpRef?.enqueue({
    kind: 'session_event_write_failed',
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName: opts.sessionName,
    detail: clipOrchDetail(opts.detail),
    touchActivity: false
  });
}

export class OrchestratorEventPump {
  private queues = new Map<string, OrchEvent[]>();
  /** 策略判为 digest 的事件：不单独唤醒，随下一次 flush 捎带（上限 ORCH_DIGEST_MAX） */
  private digests = new Map<string, OrchEvent[]>();
  private firstAt = new Map<string, number>();
  private lastAt = new Map<string, number>();
  private flushTimer = new Map<string, ReturnType<typeof setTimeout>>();
  private activity = new Map<string, number>();
  private needsYouSince = new Map<string, number>();
  private fired = new Set<string>();
  private firedAt = new Map<string, number>();
  private guardTimer: ReturnType<typeof setInterval> | null = null;
  private sending = new Set<string>();
  private closing = false;
  private readonly active = new Set<Promise<unknown>>();
  /** The 40-row memory queue is reserved for ordinary wake events. */
  private outbox?: AlertOutbox;
  private readonly guardOrigins = new Map<string, FiredGuard>();
  private readonly legacyFired = new Set<string>();
  private readonly uncommitted = new Map<string, { event: Alert; wake: boolean }>();
  private readonly resets = new Set<string>();
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryMs: number = ORCH_WAKE_DEFAULTS.busyRetryMs;
  private unwatchConfig?: () => void;
  private workspaceSignature = '';
  private guardStore: OrchestratorGuardStateStore | null = null;
  private guardLoaded = false;
  private taps = new Set<OrchEventTap>();

  constructor(private deps: OrchPumpDeps) {
    if (deps.guardStateDir) this.guardStore = new OrchestratorGuardStateStore(deps.guardStateDir);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** R-12：态势快照刷新信号（30s 节流在 situationWriter；此处只递缝，fail-open） */
  private noteSituation(ws: string): void {
    if (this.closing) return;
    if (!this.deps.onSituationChange) return;
    try {
      this.deps.onSituationChange(ws);
    } catch (err) {
      console.error('[orch-events] situation refresh signal failed（忽略）', ws, err);
    }
  }

  private enabled(): boolean {
    if (this.closing) return false;
    return this.deps.enabled?.() ?? ORCH_WAKE_DEFAULTS.enabled;
  }

  private policy(ws: string): SubscriptionPolicy | null {
    if (!this.deps.policyFor) return null;
    try {
      return this.deps.policyFor(ws) ?? null;
    } catch (err) {
      console.error('[orch-events] 读订阅策略失败，按内置默认处理', ws, err);
      return null;
    }
  }

  private decide(ws: string, view: PolicyEventView): PolicyDecision {
    const decision = decidePolicyAction(view, this.policy(ws));
    if (this.deps.onPolicyDecision) {
      try {
        this.deps.onPolicyDecision(ws, decision);
      } catch {
        /* 统计失败不影响判定 */
      }
    }
    return decision;
  }

  addTap(fn: OrchEventTap): () => void {
    if (this.closing) throw new Error('Orchestrator event pump is stopping');
    this.taps.add(fn);
    return () => this.taps.delete(fn);
  }

  private tap(ws: string, view: PolicyEventView, detail?: string): void {
    if (this.closing) return;
    for (const fn of this.taps) {
      try {
        fn(ws, detail ? { ...view, detail } : view);
      } catch (err) {
        console.error('[orch-events] tap failed（忽略）', err);
      }
    }
  }

  private timingFor(ws: string): { windowMs: number; maxWaitMs: number } {
    const t = effectivePolicyTiming(this.policy(ws));
    return {
      windowMs: this.deps.mergeWindowMs ?? t.mergeWindowMs,
      maxWaitMs: this.deps.maxWaitMs ?? t.maxWaitMs
    };
  }

  private addDigest(ws: string, event: OrchEvent): void {
    const { queue } = enqueueOrchEvent(this.digests.get(ws) ?? [], event, ORCH_DIGEST_MAX);
    this.digests.set(ws, queue);
    this.noteSituation(ws);
  }

  start(): void {
    if (this.closing) throw new Error('Orchestrator event pump is stopping');
    this.stop();
    if (this.guardStore) {
      this.unwatchConfig = this.deps.ctx.config.onChanged?.(() => this.restoreAlerts());
      this.restoreAlerts(true);
    }
    const si: NonNullable<OrchPumpDeps['setInterval']> = this.deps.setInterval ?? setInterval;
    this.guardTimer = si(() => this.tickGuards(), ORCH_GUARD_DEFAULTS.tickMs);
    if (typeof this.guardTimer === 'object' && this.guardTimer && 'unref' in this.guardTimer) {
      (this.guardTimer as NodeJS.Timeout).unref?.();
    }
  }

  stop(): void {
    const ct = this.deps.clearTimeout ?? clearTimeout;
    const ci = this.deps.clearInterval ?? clearInterval;
    for (const id of this.flushTimer.values()) ct(id);
    this.flushTimer.clear();
    this.unwatchConfig?.();
    this.unwatchConfig = undefined;
    if (this.retryTimer !== undefined) { ct(this.retryTimer); this.retryTimer = undefined; }
    if (this.guardTimer != null) {
      ci(this.guardTimer);
      this.guardTimer = null;
    }
  }

  stopAdmission(): void { this.closing = true; this.stop(); this.taps.clear(); }
  async shutdown(): Promise<void> {
    this.stopAdmission();
    await Promise.allSettled([...this.active]);
    if (this.uncommitted.size || this.resets.size) this.restoreAlerts(true);
    this.outbox?.close();
    this.outbox = undefined;
  }

  peek(workspaceId: string): OrchEvent[] {
    let important: OrchEvent[] = [];
    try {
      if (this.outbox) important = [...(this.outbox.batch(workspaceId)?.events ?? []), ...this.outbox.pending(workspaceId)];
    } catch (err) { this.retryAlerts(err); }
    return [...important, ...(this.queues.get(workspaceId) ?? [])].slice(0, ORCH_WAKE_DEFAULTS.maxEvents);
  }

  /** 测试用：顺带（digest）队列快照 */
  peekDigest(workspaceId: string): OrchEvent[] {
    return [...(this.digests.get(workspaceId) ?? [])];
  }

  /** Only session lifecycle signals expire with the worker; workspace risks remain actionable. */
  private sessionEventAllowed(kind: OrchEventKind, sessionId?: string, trigger?: string): boolean {
    if (kind === 'session_event_write_failed' && sessionId) {
      const session = this.deps.ctx.sessions.get(sessionId);
      return !!session && !session.hidden && !session.archived;
    }
    if (!sessionId || !['phase', 'turn_end', 'turn_error', 'heartbeat_stale', 'needs_you_stale', 'worker_route_blocked'].includes(kind)) return true;
    const session = this.deps.ctx.sessions.get(sessionId);
    if (!session || session.hidden || session.archived || !isOrchestratedWorker(session)) return false;
    // The transition to done remains observable by explicit policy/workflow taps.
    return session.phase?.value !== 'done' || (kind === 'phase' && trigger === 'done');
  }

  private clearSessionGuards(workspaceId: string, sessionId: string): void {
    this.needsYouSince.delete(sessionId);
    this.unfireGuardKeys([
      ...guardKeysToClearOnActivity(workspaceId, sessionId),
      ...guardKeysToClearOnPhase(workspaceId, sessionId, 'done')
    ]);
  }

  enqueue(partial: {
    kind: OrchEventKind;
    workspaceId: string;
    sessionId?: string;
    sessionName?: string;
    detail?: string;
    extraKey?: string;
    ts?: number;
    guard?: Alert['guard'];
    workflow?: Alert['workflow'];
    routeAttempt?: number;
    /** 订阅策略判定用的附加字段（kind/sessionId/phase trigger 自动填） */
    view?: Omit<PolicyEventView, 'kind'>;
    /** 是否把事件算作该会话的活动（刷新心跳）；缺省 true，订阅事实传 false */
    touchActivity?: boolean;
  }): void {
    if (this.closing) return;
    const ws = partial.workspaceId?.trim();
    if (!ws) return;
    if (!this.sessionEventAllowed(partial.kind, partial.sessionId, partial.extraKey)) return;
    const ts = partial.ts ?? this.now();
    const key = orchEventKey(partial.kind, ws, partial.sessionId, partial.extraKey);
    const event: Alert = {
      id: randomUUID(),
      kind: partial.kind,
      workspaceId: ws,
      ts,
      key,
      ...(partial.sessionId ? { sessionId: partial.sessionId } : {}),
      ...(partial.sessionName ? { sessionName: partial.sessionName } : {}),
      ...(partial.detail ? { detail: clipOrchDetail(partial.detail) } : {}),
      ...(partial.guard ? { guard: partial.guard } : {}),
      ...(partial.workflow ? { workflow: partial.workflow } : {}),
      ...(partial.routeAttempt != null ? { routeAttempt: partial.routeAttempt } : {})
    };
    if (partial.sessionId && partial.touchActivity !== false &&
        (partial.touchActivity === true || partial.kind === 'phase' || partial.kind === 'turn_end')) {
      this.touchActivity(ws, partial.sessionId, ts);
      this.unfireGuardKeys(guardKeysToClearOnActivity(ws, partial.sessionId));
    }
    const view: PolicyEventView = {
      kind: partial.kind,
      ...(partial.kind === 'phase' && partial.extraKey ? { trigger: partial.extraKey } : {}),
      ...(partial.sessionId ? { sessionId: partial.sessionId } : {}),
      ...partial.view
    };
    this.tap(ws, view, partial.detail);
    // 订阅策略：内置默认下纯观测（commit / turn_end / phase→done）刷新活动但不入队
    const decision = this.decide(ws, view);
    if (this.guardStore && (partial.guard || isPolicyFloorEvent(view))) {
      // Policy, taps and activity belong to initial admission only. A retry only
      // writes the original decision, including the guard's suppression identity.
      if (partial.workflow || partial.routeAttempt != null) {
        event.occurrence = JSON.stringify([key, partial.workflow?.askId]);
      }
      if (partial.kind === 'phase' && partial.extraKey === 'needs_you' && partial.sessionId) {
        const phase = this.deps.ctx.sessions.get(partial.sessionId)?.phase;
        if (phase?.value === 'needs_you') {
          event.phaseSince = phase.ts;
          event.occurrence = JSON.stringify([key, phase.ts]);
        }
      }
      const pendingKey = pendingAlertKey(event);
      const prior = this.uncommitted.get(pendingKey)?.event;
      if (prior && prior.occurrence === event.occurrence) event.id = prior.id;
      this.uncommitted.set(pendingKey, { event, wake: decision.action === 'wake' });
      this.restoreAlerts();
      if (decision.action === 'wake') return;
    } else if (partial.guard) this.fireGuardKey(partial.guard.key, ts);
    if (decision.action === 'mute') return;
    if (decision.action === 'digest') {
      this.addDigest(ws, event);
      return;
    }
    const cur = this.queues.get(ws) ?? [];
    const { queue } = enqueueOrchEvent(cur, event);
    this.queues.set(ws, queue);
    if (!this.firstAt.has(ws)) this.firstAt.set(ws, ts);
    this.lastAt.set(ws, ts);
    this.noteSituation(ws);
    this.schedule(ws);
  }

  onFlip(flip: NotifyFlipEvent): void {
    if (this.closing) return;
    const trigger = flip.trigger;
    if (trigger !== 'needs_you' && trigger !== 'done' && trigger !== 'error') return;
    const s = this.deps.ctx.sessions.get(flip.sessionId);
    // 编排关联性：与 onTurnEnd 同口径——手工会话的 needs_you/done/error 由通知系统
    // 推给人，调度对它没有简报上下文、管不了也管不着；needsYouSince/守卫键同口径不追。
    if (!s || !this.sessionEventAllowed('phase', s.id, trigger)) return;
    const ws = flip.workspaceId;
    const sid = flip.sessionId;
    if (trigger === 'needs_you') this.needsYouSince.set(sid, s.phase?.value === 'needs_you' ? s.phase.ts ?? flip.ts : flip.ts);
    else this.needsYouSince.delete(sid);
    this.unfireGuardKeys(
      guardKeysToClearOnPhase(ws, sid, trigger === 'needs_you' ? 'needs_you' : 'idle')
    );
    this.enqueue({
      kind: 'phase',
      workspaceId: ws,
      sessionId: sid,
      sessionName: flip.sessionName,
      extraKey: trigger,
      ts: flip.ts,
      detail: `phase → ${trigger}`,
      view: { orchestrated: true }
    });
  }

  /**
   * 图工作流进度：trigger=started/ask/ask_human/completed/failed/interrupted/trigger_blocked。
   * 内置默认：问调度/失败/中断（属底线）与完成、触发被挡唤醒；启动、阶段、问用户（面板直答）只捎带。
   * 同 run 同 trigger 后到覆盖。
   */
  enqueueWorkflow(workspaceId: string, e: { runId: string; trigger: string; detail: string; askId?: string }): void {
    this.enqueue({
      kind: 'workflow',
      workspaceId,
      extraKey: `${e.runId}:${e.trigger}`,
      workflow: { runId: e.runId, trigger: e.trigger, ...(e.askId ? { askId: e.askId } : {}) },
      detail: e.detail,
      touchActivity: false,
      view: { trigger: e.trigger }
    });
  }

  onTurnEnd(sessionId: string): void {
    if (this.closing) return;
    const s = this.deps.ctx.sessions.get(sessionId);
    if (!s || !this.sessionEventAllowed('turn_end', s.id)) return;
    // 编排关联性：只报 orchestrated 会话（调度拉起/派活时自动置位，可动态改）。
    // 用户手工拉起的工作面板回合结束与编排无关，报上去纯属自噪声，会把调度反复唤醒。
    if (!isOrchestratedWorker(s)) return;
    const ws = s.workspaceId?.trim();
    if (!ws) return;
    this.enqueue({
      kind: 'turn_end',
      workspaceId: ws,
      sessionId: s.id,
      sessionName: s.name,
      detail: this.turnEndDetail(sessionId),
      view: { orchestrated: true }
    });
  }

  /**
   * O13：GUI 回合结束的 detail 附最后一条 assistant 纯文本摘要（≤120 字符，截断加 …），
   * 省调度一次 sessions.observe。空回合/无 assistant 文本省略；pty 回合结束不带尾摘要
   * （缓冲区尾噪声大，本期明确不做——lastAssistantReply 只对 GUI（chat）会话有值）。
   */
  private turnEndDetail(sessionId: string): string {
    try {
      const tail = this.deps.ctx.agentSessions?.lastAssistantReply?.(sessionId);
      const summary = tailSummary(tail?.text);
      return summary ? `Worker 回合结束：${summary}` : 'Worker 回合结束';
    } catch {
      return 'Worker 回合结束'; /* 尾摘要失败回落通用文案 */
    }
  }

  /** GUI Worker 网络/传输中止用尽续作后上报；手工会话仍不吵醒调度 */
  onTurnFailed(
    sessionId: string,
    info?: { error?: string; retryAttempts?: number }
  ): void {
    if (this.closing) return;
    const s = this.deps.ctx.sessions.get(sessionId);
    if (!s || !this.sessionEventAllowed('turn_error', s.id)) return;
    if (!isOrchestratedWorker(s)) return;
    const ws = s.workspaceId?.trim();
    if (!ws) return;
    const err = info?.error?.replace(/\s+/g, ' ').trim().slice(0, 160);
    const attempts = info?.retryAttempts ?? 0;
    const retryBit = attempts > 0 ? t('（已自动续作 {{n}} 次）', { n: attempts }) : '';
    this.enqueue({
      kind: 'turn_error',
      workspaceId: ws,
      sessionId: s.id,
      sessionName: s.name,
      extraKey: 'network',
      detail: err
        ? t('网络/传输中止：{{error}}{{retry}}', { error: err, retry: retryBit })
        : t('Worker 回合因网络中断失败{{retry}}', { retry: retryBit }),
      view: { orchestrated: true }
    });
  }

  onFsChanged(workspaceId: string, relativePaths: string[]): void {
    if (this.closing) return;
    // Shared-directory writes cannot be attributed to an individual Worker.
    const commit = relativePaths.some(isGitReflogRel);
    if (commit) {
      this.enqueue({
        kind: 'commit',
        workspaceId,
        detail: 'git reflog 更新（提交落树）'
      });
    }
  }

  onGitReflog(workspaceId: string, reflogPath?: string): void {
    if (this.closing) return;
    let detail = 'git reflog 更新（提交落树）';
    if (reflogPath) {
      try {
        const lines = fs
          .readFileSync(reflogPath, 'utf8')
          .split(/\r?\n/)
          .filter((x) => x.trim());
        const last = lines[lines.length - 1];
        detail = (last && formatReflogLine(last)) || detail;
      } catch {
        /* 读/解析失败回落通用文案 */
      }
    }
    this.enqueue({
      kind: 'commit',
      workspaceId,
      detail
    });
  }

  onSlotFreed(workspaceId: string): void {
    if (this.closing) return;
    const ws = workspaceId.trim();
    if (!ws) return;
    this.unfireGuardKeys([slotFreeKey(ws)]);
    const queued = listDelegateQueue(ws).length;
    const active = activeWorkerCount(this.deps.ctx, ws);
    const max = readMaxConcurrentWorkers(this.deps.ctx, ws);
    if (max > 0 && queued > 0 && active < max) {
      this.enqueue({
        kind: 'slot_free',
        workspaceId: ws,
        guard: { key: slotFreeKey(ws), basis: 0 },
        detail: `并发位释放，排队 ${queued} / 活跃 ${active} / 上限 ${max}`
      });
    }
  }

  tickGuards(): void {
    if (this.closing) return;
    if (this.guardStore) this.restoreAlerts();
    if (!(this.deps.guardsEnabled?.() ?? ORCH_GUARD_DEFAULTS.enabled)) return;
    this.ensureGuardStateLoaded();
    const cfg = this.deps.ctx.config.get();
    const now = this.now();
    for (const ws of cfg.workspaces) {
      const workers = this.deps.ctx.sessions.listByWorkspace(ws.id).map((s) => {
        if (s.archived || s.hidden || !isOrchestratedWorker(s) || s.phase?.value === 'done') this.clearSessionGuards(ws.id, s.id);
        if (s.phase?.value !== 'needs_you') {
          this.needsYouSince.delete(s.id);
          this.unfireGuardKeys(guardKeysToClearOnPhase(ws.id, s.id, s.phase?.value));
        }
        const ownActivity = lastActivityAt(sessionActivityParts(s));
        if (ownActivity !== undefined && ownActivity > (this.activity.get(s.id) ?? 0)) {
          this.touchActivity(ws.id, s.id, ownActivity);
          this.unfireGuardKeys(guardKeysToClearOnActivity(ws.id, s.id));
        }
        const snapshot = this.snapshotOf(s);
        const heartbeat = guardKeysToClearOnActivity(ws.id, s.id);
        if (!isSessionStallEligible(snapshot)) this.unfireGuardKeys(heartbeat);
        const needsYouKey = orchEventKey('needs_you_stale', ws.id, s.id);
        const waiting = this.guardOrigins.get(needsYouKey);
        if (waiting && waiting.basis !== snapshot.needsYouSince) this.unfireGuardKeys([needsYouKey]);
        return snapshot;
      });
      const queuedDelegateCount = listDelegateQueue(ws.id).length;
      const activeWorkers = activeWorkerCount(this.deps.ctx, ws.id);
      const maxConcurrent = readMaxConcurrentWorkers(this.deps.ctx, ws.id);
      if (maxConcurrent <= 0 || !queuedDelegateCount || activeWorkers >= maxConcurrent) this.unfireGuardKeys([slotFreeKey(ws.id)]);
      const thresholds = effectivePolicyGuards(this.policy(ws.id));
      const alerts = evaluateOrchGuards({
        now,
        workers,
        queuedDelegateCount, activeWorkers, maxConcurrent,
        workspaceId: ws.id,
        alreadyFired: this.fired,
        ...thresholds
      });
      const byId = new Map(workers.map(worker => [worker.sessionId, worker]));
      for (const a of alerts) {
        if (this.uncommitted.has(a.key)) continue;
        const worker = a.sessionId && byId.get(a.sessionId);
        const basis = worker ? (a.kind === 'heartbeat_stale' ? worker.lastActivityAt : worker.needsYouSince) : 0;
        this.enqueue({
          kind: a.kind,
          workspaceId: a.workspaceId,
          sessionId: a.sessionId,
          sessionName: a.sessionName,
          detail: this.legacyFired.delete(a.key) ? '[legacy recheck] ' + a.detail : a.detail,
          ts: now,
          guard: { key: a.key, basis: basis ?? 0 },
          touchActivity: false,
          ...(a.sessionId ? { view: { orchestrated: true } } : {})
        });
      }
    }
    this.persistGuardState();
  }

  /** 调度回合刚结束：若窗口已到期立即尝试 flush */
  onOrchestratorIdle(workspaceId: string): void {
    if (this.closing) return;
    if (this.nextDelay(workspaceId) === 0) void this.flush(workspaceId);
    else this.schedule(workspaceId);
  }

  private snapshotOf(s: SessionMeta): GuardWorkerSnapshot {
    const ws = s.workspaceId?.trim() || '';
    const busy = this.deps.ctx.agentSessions?.isBusy(s.id) === true;
    return {
      sessionId: s.id,
      sessionName: s.name,
      workspaceId: ws,
      type: s.type,
      launchKind: s.launchKind,
      lifecycle: s.lifecycle,
      runtimePresence: s.runtimePresence,
      activity: s.activity,
      orchestrated: isOrchestratedWorker(s),
      hasAssignedTask: Boolean(s.taskId || s.lifecycle === 'working'),
      phase: s.phase?.value,
      lastActivityAt: lastActivityAt([...sessionActivityParts(s), this.activity.get(s.id)]) ?? 0,
      // 收编（setOrchestrated）前就已停在 needs_you 的会话没有翻转事件、本表无值；
      // 回落相位自身时间戳，否则 needs_you_stale 守卫对它永不触发
      needsYouSince:
        this.needsYouSince.get(s.id) ??
        (s.phase?.value === 'needs_you' ? s.phase.ts : undefined),
      busy,
      archived: s.archived,
      hidden: s.hidden
    };
  }

  private touchActivity(workspaceId: string, sessionId: string, ts: number): void {
    this.ensureGuardStateLoaded();
    const prev = this.activity.get(sessionId) ?? 0;
    if (ts > prev) {
      this.activity.set(sessionId, ts);
      this.persistGuardState();
    }
    void workspaceId;
  }

  private ensureGuardStateLoaded(): void {
    if (!this.guardStore || this.guardLoaded) return;
    this.guardLoaded = true;
    try {
      const state = this.guardStore.read();
      const config = this.deps.ctx.config.get();
      const aliveWs = new Set([...config.workspaces, ...(config.closedWorkspaces ?? [])].map((w) => w.id));
      const aliveSids = new Set(this.deps.ctx.sessions.list().map((s) => s.id));
      const pruned = pruneGuardPersistState(state, aliveWs, aliveSids);
      // Older versions persisted "fired" before storing the message. A still
      // active condition gets one migration recheck rather than silent loss.
      if (this.guardStore.legacy) for (const key of Object.keys(pruned.fired)) this.legacyFired.add(key);
      const merged = mergeLastActivityOnLoad(pruned.lastActivity, this.activity);
      for (const [sid, ts] of Object.entries(merged)) this.activity.set(sid, ts);
    } catch (err) {
      console.error('[orch-events] guard state load failed（按空状态起步，宁可重报）', err);
    }
  }

  private retryAlerts(error: unknown): void {
    if (this.retryTimer !== undefined) return;
    console.error('[orch-events] alert storage unavailable, retaining pending work', error);
    if (this.closing) return;
    const st: NonNullable<OrchPumpDeps['setTimeout']> = this.deps.setTimeout ?? setTimeout;
    this.retryTimer = st(() => {
      this.retryTimer = undefined;
      this.restoreAlerts(true);
    }, this.retryMs);
    this.retryTimer?.unref?.();
    this.retryMs = Math.min(this.retryMs * 2, ORCH_GUARD_DEFAULTS.tickMs);
  }

  /** Rebuild only on boot or workspace membership changes. Normal admission
   * writes one key without scanning prior mail, subscriptions or the event log. */
  private restoreAlerts(force = false): void {
    if (!this.guardStore || !this.deps.guardStateDir || this.retryTimer !== undefined) return;
    try {
      this.ensureGuardStateLoaded();
      const config = this.deps.ctx.config.get();
      const open = new Set(config.workspaces.map(ws => ws.id));
      const closed = new Set(config.closedWorkspaces?.map(ws => ws.id));
      const signature = JSON.stringify([[...open], [...closed]]);
      const schedule = new Set<string>();
      this.outbox ??= new AlertOutbox(this.deps.guardStateDir);
      if (force || this.workspaceSignature !== signature) {
        const saved = this.outbox.restore(new Set([...open, ...closed]), this.now());
        this.workspaceSignature = signature;
        for (const [ws, timer] of this.flushTimer) if (!open.has(ws)) {
          (this.deps.clearTimeout ?? clearTimeout)(timer);
          this.flushTimer.delete(ws);
        }
        for (const key of this.guardOrigins.keys()) {
          const { workspaceId } = guardKeyScope(key);
          if (workspaceId && !open.has(workspaceId) && !closed.has(workspaceId)) {
            this.guardOrigins.delete(key);
            this.fired.delete(key);
            this.firedAt.delete(key);
          }
        }
        for (const guard of saved.guards) {
          if (this.resets.has(guard.key)) continue;
          const { workspaceId, sessionId } = guardKeyScope(guard.key);
          if (workspaceId && open.has(workspaceId) && sessionId && !this.deps.ctx.sessions.get(sessionId)) {
            this.resets.add(guard.key);
            continue;
          }
          this.guardOrigins.set(guard.key, guard);
          this.fireGuardKey(guard.key, guard.at);
          if (sessionId && guard.basis > 0 && guard.key.startsWith('heartbeat_stale:')) {
            this.activity.set(sessionId, Math.max(this.activity.get(sessionId) ?? 0, guard.basis));
          }
        }
        for (const ws of saved.workspaces) if (open.has(ws)) schedule.add(ws);
      }
      this.outbox.disarm([...this.resets]);
      this.resets.clear();
      for (const [key, { event, wake }] of this.uncommitted) {
        if (!open.has(event.workspaceId) && !closed.has(event.workspaceId)) {
          this.uncommitted.delete(key);
          continue;
        }
        this.outbox.accept(event, wake);
        this.uncommitted.delete(key);
        if (event.guard) {
          this.guardOrigins.set(key, { ...event.guard, id: event.id, at: event.ts });
          this.fireGuardKey(key, event.ts);
        }
        if (wake && open.has(event.workspaceId)) schedule.add(event.workspaceId);
      }
      this.retryMs = ORCH_WAKE_DEFAULTS.busyRetryMs;
      for (const ws of schedule) {
        this.noteSituation(ws);
        this.schedule(ws);
      }
    } catch (err) { this.retryAlerts(err); }
  }

  private fireGuardKey(key: string, ts: number): void {
    this.ensureGuardStateLoaded();
    this.fired.add(key);
    this.firedAt.set(key, ts);
  }

  private unfireGuardKeys(keys: readonly string[]): void {
    let changed = false;
    for (const k of keys) {
      if (this.uncommitted.get(k)?.event.guard) this.uncommitted.delete(k);
      if (this.fired.delete(k)) {
        this.firedAt.delete(k);
        this.guardOrigins.delete(k);
        if (this.guardStore) this.resets.add(k);
        changed = true;
      }
    }
    if (changed) {
      this.restoreAlerts();
      this.persistGuardState();
    }
  }

  private persistGuardState(): void {
    if (this.closing) return;
    if (!this.guardStore) return;
    const fired: Record<string, number> = {};
    for (const key of this.fired) fired[key] = this.firedAt.get(key) ?? this.now();
    const lastActivity: Record<string, number> = {};
    for (const [sid, ts] of this.activity) lastActivity[sid] = ts;
    this.guardStore.write({ fired, lastActivity }, true);
  }

  private nextDelay(workspaceId: string): number | null {
    try {
      const durable = this.outbox?.timing(workspaceId);
      const first = this.firstAt.get(workspaceId);
      const last = this.lastAt.get(workspaceId);
      return nextOrchFlushDelay({
        now: this.now(),
        firstAt: durable ? Math.min(first ?? durable.firstAt, durable.firstAt) : first ?? null,
        lastAt: durable ? Math.max(last ?? durable.lastAt, durable.lastAt) : last ?? null,
        ...this.timingFor(workspaceId)
      }).delayMs;
    } catch (error) { this.retryAlerts(error); return null; }
  }

  private schedule(workspaceId: string, afterMs?: number): void {
    if (this.closing) return;
    const ct = this.deps.clearTimeout ?? clearTimeout;
    const st: NonNullable<OrchPumpDeps['setTimeout']> = this.deps.setTimeout ?? setTimeout;
    const prev = this.flushTimer.get(workspaceId);
    if (prev !== undefined) { ct(prev); this.flushTimer.delete(workspaceId); }
    if (this.guardStore && !this.deps.ctx.config.get().workspaces.some(ws => ws.id === workspaceId)) return;
    const delay = afterMs ?? this.nextDelay(workspaceId);
    if (delay == null) return;
    const id = st(() => {
      this.flushTimer.delete(workspaceId);
      void this.flush(workspaceId);
    }, delay);
    if (typeof id === 'object' && id && 'unref' in id) (id as NodeJS.Timeout).unref?.();
    this.flushTimer.set(workspaceId, id);
  }

  flush(workspaceId: string): Promise<'skip' | 'hold' | 'send'> {
    if (this.closing) return Promise.resolve('skip');
    const task = Promise.resolve().then(() => this.flushOwned(workspaceId)).catch(error => {
      console.error('[orch-events] could not reconcile pending alerts', workspaceId, error);
      this.schedule(workspaceId, ORCH_WAKE_DEFAULTS.busyRetryMs);
      return 'hold' as const;
    });
    this.active.add(task);
    void task.then(() => this.active.delete(task), () => this.active.delete(task));
    return task;
  }

  /** No replay of enqueue, taps, policy hits or activity when validating a frozen alert. */
  private validAlert(event: Alert): boolean {
    const ws = event.workspaceId;
    const { kind, sessionId } = event;
    const trigger = kind === 'phase' ? event.key.split(':').at(-1) : undefined;
    if (!this.sessionEventAllowed(kind, sessionId, trigger)) {
      if (sessionId) this.clearSessionGuards(ws, sessionId);
      return false;
    }
    const session = sessionId ? this.deps.ctx.sessions.get(sessionId) : undefined;
    if (session?.workspaceId && session.workspaceId !== ws) return false;
    if (event.guard && this.guardStore) {
      const { key, basis } = event.guard;
      if (this.guardOrigins.get(key)?.id !== event.id) return false;
      let current = false;
      if (kind === 'slot_free') {
        const max = readMaxConcurrentWorkers(this.deps.ctx, ws);
        current = max > 0 && listDelegateQueue(ws).length > 0 && activeWorkerCount(this.deps.ctx, ws) < max;
      } else if (session) {
        const snapshot = this.snapshotOf(session);
        current = kind === 'needs_you_stale'
          ? snapshot.phase === 'needs_you' && snapshot.needsYouSince === basis
          : isSessionStallEligible(snapshot) && snapshot.lastActivityAt === basis;
      }
      if (!current) this.unfireGuardKeys([key]);
      return current;
    }
    if (trigger === 'needs_you' && this.guardStore) {
      if (!session) return false;
      if (event.phaseSince !== undefined) {
        return session.phase?.value === 'needs_you' && session.phase.ts === event.phaseSince;
      }
      return notifyTriggerOf(boardStatusOfSession(session, this.now())) === 'needs_you';
    }
    if (event.routeAttempt != null && this.guardStore) {
      return session?.workerRouting?.phase === 'blocked' && session.workerRouting.attempts.at(-1)?.attempt === event.routeAttempt;
    }
    if (event.workflow?.trigger === 'ask' && event.workflow.askId) {
      const runtime = getWorkflowRuntime();
      if (!runtime) throw new Error('Workflow owner is not available to verify a pending question');
      return runtime.hasPendingSchedulerQuestion(ws, event.workflow.runId, event.workflow.askId);
    }
    return true;
  }

  private storedBatch(ws: string, batch: AlertBatch): boolean {
    const recipient = `orchestrator:${ws}`;
    const id = agentMailIdForKey('host', recipient, batch.key);
    const saved = readAgentMessageEntry(ws, id);
    if (!saved) return false;
    if (saved.from !== 'host' || saved.to !== recipient || saved.kind !== 'notice' ||
        saved.receipt !== 'stored' || readAgentMessageBody('', ws, saved) !== batch.text.trim()) {
      throw new Error('Orchestration mail conflicts with the sealed alert batch');
    }
    return true;
  }

  private async flushOwned(workspaceId: string): Promise<'skip' | 'hold' | 'send'> {
    if (this.closing) return 'skip';
    if (this.sending.has(workspaceId)) return 'hold';
    if (this.guardStore && !this.deps.ctx.config.get().workspaces.some(ws => ws.id === workspaceId)) return 'skip';

    // Always reconcile first. Even a now-obsolete alert may have been saved
    // before a crash between mailbox commit and the outbox acknowledgement.
    const prior = this.outbox?.batch(workspaceId);
    const pending = prior ? [] : this.outbox?.pending(workspaceId) ?? [];
    const outstanding = prior?.events ?? pending;
    if (measuringDelivery() && outstanding.length) {
      const now = this.now();
      measureDelivery({ kind: 'alerts', count: outstanding.length, sealed: !!prior,
        oldestMs: outstanding.reduce((age, evt) => Math.max(age, now - evt.ts), 0) });
    }
    if (prior && this.storedBatch(workspaceId, prior)) {
      this.outbox!.acknowledge(workspaceId, prior, this.now());
      this.schedule(workspaceId);
      this.noteSituation(workspaceId);
      return 'skip';
    }

    const keep = (event: Alert) => this.validAlert(event);
    const important = pending.filter(keep);
    if (important.length !== pending.length) {
      this.outbox!.seal(workspaceId, pending.filter(event => !important.includes(event)));
    }
    const ordinary = (this.queues.get(workspaceId) ?? []).filter(keep);
    const events = prior ? prior.events.filter(keep)
      : [...important, ...ordinary.slice(0, ORCH_WAKE_DEFAULTS.maxEvents - important.length)];
    const digest = (prior?.digest ?? this.digests.get(workspaceId) ?? []).filter(keep);
    this.queues.set(workspaceId, ordinary);
    if (!prior) this.digests.set(workspaceId, digest);

    if (!events.length) {
      if (prior) {
        this.outbox!.seal(workspaceId, [], undefined, prior.key);
        for (const item of digest) this.addDigest(workspaceId, item);
      } else {
        this.queues.delete(workspaceId);
        this.firstAt.delete(workspaceId);
        this.lastAt.delete(workspaceId);
      }
      this.schedule(workspaceId);
      this.noteSituation(workspaceId);
      return 'skip';
    }
    const orch = this.deps.ctx.orchestrator;
    const decision = decideOrchFlush({
      enabled: this.enabled(),
      busy: !orch || orch.isBusy(workspaceId),
      schedulerAwaitingAnswer: hasSchedulerPendingQuestion(this.deps.ctx, workspaceId),
      events,
      digest
    });
    if (decision.action === 'skip') return 'skip';
    if (decision.action === 'hold') {
      this.schedule(workspaceId, decision.retryMs);
      return 'hold';
    }

    // Never append new events to a batch whose first send might have succeeded.
    // Only reseal after checking absence and finding expired members.
    const unchanged = prior && prior.events.length === events.length && prior.digest.length === digest.length;
    const batch: AlertBatch = unchanged ? prior : {
      key: eventBatchKey(events, digest), text: decision.text, events, digest
    };
    const durable = !!prior || important.length > 0;
    if (durable && !unchanged) this.outbox!.seal(workspaceId, important, batch, prior?.key);
    if (!prior) {
      const rest = ordinary.slice(events.length - important.length);
      if (rest.length) this.queues.set(workspaceId, rest);
      else {
        this.queues.delete(workspaceId);
        this.firstAt.delete(workspaceId);
        this.lastAt.delete(workspaceId);
      }
      this.digests.delete(workspaceId);
    }
    this.sending.add(workspaceId);
    try {
      const receipt = await runOutsideAgentScope(() => deliverAgentMessage(this.deps.ctx, {
        from: 'host', to: 'scheduler', workspaceId, text: batch.text, idempotencyKey: batch.key,
        // The mailbox serializes appends. Closing the workspace or resolving
        // an alert while waiting for that queue must still cancel this write.
        validate: durable ? () => {
          if (!this.deps.ctx.config.get().workspaces.some(ws => ws.id === workspaceId) ||
              !batch.events.every(keep) || !batch.digest.every(keep)) {
            throw new Error('Orchestration alert changed before mailbox commit');
          }
        } : undefined
      }));
      if (durable) {
        const to = `orchestrator:${workspaceId}`;
        if (receipt.receipt !== 'stored' || receipt.mailboxWorkspaceId !== workspaceId || receipt.target !== to ||
            receipt.messageId !== agentMailIdForKey('host', to, batch.key)) throw new Error('Unconfirmed alert mail receipt');
        this.outbox!.acknowledge(workspaceId, batch, this.now());
      }
      this.schedule(workspaceId);
      return 'send';
    } catch (err) {
      console.error('[orch-events] flush failed', workspaceId, err);
      if (!durable) {
        // Only memory-only batches need requeueing. A sealed batch is its own retry record.
        const cur = this.queues.get(workspaceId) ?? [];
        this.queues.set(workspaceId, [...events, ...cur].slice(-ORCH_WAKE_DEFAULTS.maxEvents));
        if (digest.length) {
          const curDigest = this.digests.get(workspaceId) ?? [];
          this.digests.set(workspaceId, [...digest, ...curDigest].slice(-ORCH_DIGEST_MAX));
        }
        if (!this.firstAt.has(workspaceId) && events[0]) this.firstAt.set(workspaceId, events[0].ts);
        if (!this.lastAt.has(workspaceId)) this.lastAt.set(workspaceId, this.now());
      }
      this.schedule(workspaceId, ORCH_WAKE_DEFAULTS.busyRetryMs);
      return 'hold';
    } finally {
      // R-12：flush 后无论成功或等待重试，通知态势写入器刷新队列快照。
      this.noteSituation(workspaceId);
      this.sending.delete(workspaceId);
    }
  }
}

/**
 * `.git` 被工作区 skip，单独盯 reflog 才能看见 commit。
 *
 * **只盯 worktrees**：隔离树的提交才是 Worker 产出信号。主仓 `.git/logs/HEAD` 不盯——
 * 用户手工提交、或调度自己代为提交，提交人本就已知，报给调度纯属自噪声。
 */
export type GitReflogWatches = (() => void) & { sync(): void; shutdown(): Promise<void> };

export function startGitReflogWatches(ctx: AppContext, pump: OrchestratorEventPump): GitReflogWatches {
  type Scope = { root: string; workspaces: Set<string>; commonWatch: fs.FSWatcher; treeWatch?: fs.FSWatcher;
    inode?: string; startupProbe?: NodeJS.Timeout };
  const scopes = new Map<string, Scope>();
  const lifetime = new WatcherLifetime();
  let stopped = false;
  const close = (scope: Scope): void => {
    clearTimeout(scope.startupProbe);
    lifetime.retire(scope.treeWatch); lifetime.retire(scope.commonWatch);
  };
  const refreshTree = (scope: Scope): void => {
    const folder = path.join(scope.root, 'worktrees');
    let inode: string | undefined;
    try { const stat = fs.statSync(folder, { bigint: true }); if (stat.isDirectory()) inode = String(stat.ino); } catch { /* not created yet */ }
    if (scope.inode === inode) return;
    lifetime.retire(scope.treeWatch); scope.treeWatch = undefined; scope.inode = inode;
    if (!inode || stopped) return;
    try {
      scope.treeWatch = lifetime.own(fs.watch(folder, { recursive: true }, (_event, filename) => {
        if (!filename || stopped) return;
        const rel = String(filename).replace(/\\/g, '/');
        if (!rel.endsWith('/logs/HEAD')) return;
        const reflog = path.join(folder, rel);
        // Shared sources can belong to several workspaces. Git's registration
        // names the checkout; attribute it to a recorded session when possible.
        let checkout: string | undefined;
        try { checkout = sourcePathKey(path.dirname(fs.readFileSync(path.join(path.dirname(path.dirname(reflog)), 'gitdir'), 'utf8').trim())); } catch { /* legacy/unowned tree */ }
        const owners = [...scope.workspaces].filter(id => ctx.sessions.listByWorkspace(id).some(session => {
          const groups = session.worktreeGroups?.groups;
          const paths = groups ? groups.flatMap(group => [group.path, ...group.repos.map(repo => path.join(group.path, repo.path))])
            : session.worktreePath ? [session.worktreePath, ...(session.worktreeRepoSet ?? []).map(repo => path.join(session.worktreePath!, repo.path))] : [];
          return checkout !== undefined && paths.some(tree => sourcePathKey(tree) === checkout);
        }));
        const workspaceId = owners.length === 1 ? owners[0] : scope.workspaces.size === 1 ? [...scope.workspaces][0] : undefined;
        if (workspaceId) pump.onGitReflog(workspaceId, reflog);
      }));
      scope.treeWatch.on('error', error => { console.warn('[reflog] worktree watch failed', folder, error); lifetime.retire(scope.treeWatch); scope.treeWatch = undefined; scope.inode = undefined; });
    } catch (error) { scope.inode = undefined; console.warn('[reflog] worktree watch unavailable', folder, error); }
  };
  const sync = (): void => {
    if (stopped) return;
    const desired = new Map<string, { root: string; workspaces: Set<string> }>();
    const config = ctx.config.get();
    // 按规范路径去重：百个同仓隔离会话只查一次 readGitDirectories + realpathSync.native
    const repoCache = new Map<string, string | null>();
    for (const workspace of config.workspaces) {
      if (workspace.rootsError) continue;
      const roots = sourceRootsFor(workspace).map(root => root.path);
      if (typeof ctx.sessions.listWorktreeRepoPathsByWorkspace === 'function') {
        roots.push(...ctx.sessions.listWorktreeRepoPathsByWorkspace(workspace.id));
      } else {
        for (const session of ctx.sessions.listByWorkspace(workspace.id)) {
          if (session.worktreeGroups) for (const group of session.worktreeGroups.groups) {
            if (group.source) roots.push(group.source.mainRepo, ...group.repos.map(repo => path.join(group.source!.mainRepo, repo.path)));
          } else if (session.worktreeSource) roots.push(session.worktreeSource.mainRepo,
            ...(session.worktreeRepoSet ?? []).map(repo => path.join(session.worktreeSource!.mainRepo, repo.path)));
        }
      }
      const wsSeen = new Set<string>();
      for (const repo of roots) {
        const repoKey = pathKey(path.resolve(repo));
        if (wsSeen.has(repoKey)) continue;
        wsSeen.add(repoKey);
        let root = repoCache.get(repoKey);
        if (root === undefined) {
          const dirs = readGitDirectories(repo);
          if (!dirs) { repoCache.set(repoKey, null); continue; }
          // Open both native watches on the same physical path used for deduplication.
          // macOS FSEvents can miss the initial directory creation through an alias.
          try { root = fs.realpathSync.native(dirs.commonDir); }
          catch (error) { console.warn('[reflog] common-dir path unavailable', dirs.commonDir, error); repoCache.set(repoKey, null); continue; }
          repoCache.set(repoKey, root);
        }
        if (!root) continue;
        const key = pathKey(root), entry = desired.get(key) ?? { root, workspaces: new Set<string>() };
        entry.workspaces.add(workspace.id); desired.set(key, entry);
      }
    }
    for (const [key, scope] of scopes) if (!desired.has(key)) { close(scope); scopes.delete(key); }
    for (const [key, entry] of desired) {
      const existing = scopes.get(key);
      let scope = existing;
      if (!scope) {
        try {
          // Shallow common-dir watch catches first creation/recreation of worktrees
          // without recursively watching Git objects or the source directory.
          const commonWatch = lifetime.own(fs.watch(entry.root, (_event, name) => { if (!stopped && (!name || String(name) === 'worktrees')) { const current = scopes.get(key); if (current) refreshTree(current); } }));
          commonWatch.on('error', error => console.warn('[reflog] common-dir watch failed', entry.root, error));
          scope = { ...entry, commonWatch }; scopes.set(key, scope);
        } catch (error) { console.warn('[reflog] common-dir watch unavailable', entry.root, error); continue; }
      }
      scope.workspaces = entry.workspaces; refreshTree(scope);
      if (!existing && !scope.treeWatch) {
        // A directory created while the native watcher is starting may not emit a rename event.
        const opened = scope;
        opened.startupProbe = setTimeout(() => {
          opened.startupProbe = undefined;
          if (scopes.get(key) === opened) refreshTree(opened);
        }, 100);
        opened.startupProbe.unref();
      }
    }
  };
  const offLifecycle = ctx.sessions.onLifecycle?.(() => sync());
  const offRemoved = ctx.sessions.onSessionRemoved?.(() => sync());
  const dispose = Object.assign(() => { if (stopped) return; stopped = true; offLifecycle?.(); offRemoved?.(); for (const scope of scopes.values()) close(scope); scopes.clear(); }, { sync, shutdown: async () => { dispose(); await lifetime.shutdown(); } });
  sync(); return dispose;
}
