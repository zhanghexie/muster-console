import { randomUUID } from 'node:crypto';
import type { AppContext } from '../context';
import type { DelegateTaskInput, DelegateTaskResult } from './delegate';
import { countActiveCodingWorkers, isActiveCodingWorker, resolveMaxConcurrentWorkers, shouldQueueByCount } from '../../shared/sessionQuery';
import { readWorkspaceFile } from '../metaAgent/workspaceFile';
import { assertCurrentMutation, runAsHostTool, runAsWorkerTool, runAsSchedulerTool, runOutsideAgentScope } from '../agent/agentScope';
import { captureWorkerSession } from '../agent/workerExecution';
import { authorizedDelegateOrigin, DelegateBindingError } from './delegateProtection';
import type { DelegateRecovery } from './delegateRecovery';
import type { DelegateRecord } from './delegateStore';
import { delegateCreationKey, delegatePrincipal, delegateRequest, type DelegatePrincipal } from './delegateIdentity';
import { bindDelegateProblems } from './delegateProblems';
import { measureQueue } from './deliveryDiagnostics';
import { assertNewDelegation } from './deliveryAdmission';
export { listDelegateProblems } from './delegateProblems';
import { t } from '../../shared/i18n';
import { localizeGuiHostError } from '../../shared/guiHostError';
import { controlRootFor, defaultRootFor, requireSourceRoot } from '../../shared/workspaceRoots';
import { requireWorkspace, sourcePathKey } from '../workspacePaths';
import { captureWorktreeSelectionSources } from '../git/worktreeSelectionSources';

export type QueuedDelegateItem = {
  deviceSlot?: import('../deviceDispatch/coordinator').DeviceSlot;
  queueId: string;
  workspaceId: string;
  enqueuedAt: number;
  name?: string;
  /** Persistent entries load the owner from the validated claim. No live grants survive enqueue. */
  principal?: DelegatePrincipal;
  /** 已尝试次数：drain 失败重试的封顶依据，防止确定性失败项每次槽位释放都重来 */
  attempts: number;
  /** run 已请求取消（r1-W3）：在途（launching）项标记后，创建失败不再回插重试，直接 dropped 结算 */
  cancelRequested?: boolean;
  recovery?: DelegateRecovery;
  /** Retry the receipt alone when SQLite could not record an already settled launch. */
  settlement?: { name?: string; sessionId?: string; deliveryUncertain?: boolean; queueSafeToRetry?: boolean };
  input: DelegateTaskInput;
  ctx: AppContext;
};

/** Creation failures without a retained session may retry; committed creations never repeat. */
const DELEGATE_RETRY_MAX = 3;

const queues = new Map<string, QueuedDelegateItem[]>();
const launching = new Map<string, QueuedDelegateItem>();
const drainChains = new Map<string, Promise<void>>();
let owner: DelegateRecovery | undefined;
const stopped = new WeakSet<AppContext>();
const retries = new Map<string, ReturnType<typeof setTimeout>>();
const direct = new Map<string, { ctx: AppContext; workspaceId: string; key: string }>();
const submitting = new Map<string, { fingerprint: string; result: Promise<DelegateTaskResult> }>();
const replacing = new Set<string>();
let runDelegate: ((ctx: AppContext, input: DelegateTaskInput) => Promise<DelegateTaskResult>) | null =
  null;

export function bindDelegateRunner(
  fn: (ctx: AppContext, input: DelegateTaskInput) => Promise<DelegateTaskResult>
): void {
  runDelegate = fn;
}

export function resetDelegateQueueForTests(): void {
  owner?.store.close();
  owner = undefined;
  bindDelegateProblems();
  for (const timer of retries.values()) clearTimeout(timer);
  retries.clear();
  direct.clear();
  submitting.clear();
  replacing.clear();
  queues.clear();
  launching.clear();
  drainChains.clear();
  slotFreedListener = null;
  drainedListeners.clear();
}

export function listDelegateQueue(workspaceId: string): Array<{
  queueId: string;
  name?: string;
  enqueuedAt: number;
}> {
  return (queues.get(workspaceId) ?? []).map((x) => ({
    queueId: x.queueId,
    name: x.name,
    enqueuedAt: x.enqueuedAt
  }));
}

/**
 * 撤销排队派活（工作流 run 取消时收回，W3）：只按 queueId 精确移除，
 * 未出队的项直接删掉（drain 不再看到它）；已开始创建（launching）的删不掉——标记
 * cancelRequested 后返回 false：随后创建若失败，drain 不再回插重试（r1-W5），
 * 以 dropped 结算让调用方清 pending 记账。不碰其他项，也不抢占正在创建的资源。
 */
export function cancelQueuedDelegate(queueId: string): boolean {
  // Workflow / CLI cancellation can only touch their own volatile items. Durable callers must present a revision.
  if (owner?.pending.has(queueId)) return false;
  return removeQueuedDelegate(queueId);
}

function removeQueuedDelegate(queueId: string): boolean {
  for (const [ws, list] of queues) {
    const idx = list.findIndex((x) => x.queueId === queueId);
    if (idx === -1) continue;
    list.splice(idx, 1);
    if (!list.length) queues.delete(ws);
    return true;
  }
  const launchingItem = launching.get(queueId);
  if (launchingItem) launchingItem.cancelRequested = true;
  return false;
}

/** Includes shifted items until the runner settles; never expose mutable queued input. */
export function listDelegateSourceUses(workspaceId: string) {
  return [...(queues.get(workspaceId) ?? []), ...launching.values()]
    .filter(item => item.workspaceId === workspaceId)
    .map(item => ({ queueId: item.queueId, workspaceId: item.workspaceId, name: item.name,
      sourceRoot: structuredClone(item.input.capturedSource), sourceRoots: structuredClone(item.input.capturedIsolationSources), cwd: item.input.cwd }));
}

export function readWorkspaceWorkerLimit(ctx: AppContext, workspaceId: string): number {
  const cfg = ctx.config.get();
  const ws = requireWorkspace(cfg, workspaceId);
  const file = readWorkspaceFile(controlRootFor(ws));
  return resolveMaxConcurrentWorkers(file.maxConcurrentWorkers);
}

export function readMaxConcurrentWorkers(ctx: AppContext, workspaceId: string): number {
  const limit = readWorkspaceWorkerLimit(ctx, workspaceId);
  try { return ctx.deviceDispatch?.effectiveLimit(workspaceId, limit) ?? limit; }
  catch { return limit; } // Invalid device settings cannot keep existing local work from running.
}

export function activeWorkerCount(ctx: AppContext, workspaceId: string, excludeIncoming = false): number {
  const sessions = ctx.sessions.listByWorkspace(workspaceId);
  let count = countActiveCodingWorkers(sessions.filter(row => !row.deviceExecution && (!excludeIncoming || !row.deviceWorker)));
  if (!excludeIncoming && ctx.deviceDispatch) {
    for (const job of ctx.deviceDispatch.startingJobs(workspaceId)) {
      if (!sessions.some(row => row.deviceWorker?.job === job && isActiveCodingWorker(row))) count++;
    }
  }
  for (const { ctx: target, workspaceId: workspace, key } of direct.values()) {
    if (target === ctx && workspace === workspaceId &&
        !sessions.some(session => session.meta?.creationKey === key && isActiveCodingWorker(session))) count++;
  }
  for (const item of launching.values()) {
    if (item.ctx !== ctx || item.workspaceId !== workspaceId || item.deviceSlot) continue;
    const key = item.input.creationKey;
    if (key && sessions.some(session => session.meta?.creationKey === key && isActiveCodingWorker(session))) continue;
    count++;
  }
  return count;
}

export function shouldQueueDelegate(ctx: AppContext, workspaceId: string): boolean {
  const max = readMaxConcurrentWorkers(ctx, workspaceId);
  return shouldQueueByCount(activeWorkerCount(ctx, workspaceId), max);
}

function position(row: DelegateRecord): number | undefined {
  if (row.state !== 'queued') return;
  const index = queues.get(row.workspaceId)?.findIndex(item => item.queueId === row.queueId);
  return index !== undefined && index >= 0 ? index + 1 : undefined;
}

/** All ordinary calls use the same idempotency gate. Only work that actually waits gets a durable snapshot. */
export async function admitDelegate(
  ctx: AppContext, input: DelegateTaskInput, submit: (prepared: DelegateTaskInput) => Promise<DelegateTaskResult>
): Promise<DelegateTaskResult> {
  if (input.queueControl || input.queueRequest || input.queueOwner ||
      !(input.task?.trim() || input.attachments?.length || input.reservedSessionId)) return submit(input);
  if (stopped.has(ctx) || owner?.ctx === ctx && owner.closing) throw new Error('The delegation queue is closing.');
  if (owner?.ctx !== ctx) {
    if (input.previousQueueId !== undefined) throw new Error('Cannot verify the original delegation.');
    if (input.extensionMeta?.workerCompletionNotice) assertNewDelegation();
    return submit(input);
  }
  const recovery = owner;
  const workspaceId = input.workspaceId!;
  const creationKey = input.reservedSessionId ? 'canvas:' + input.reservedSessionId : input.creationKey ?? delegateCreationKey(workspaceId);
  const queueRequest = delegateRequest(input);
  recovery.assertOrigin(queueRequest);
  const conflict = () => new Error('Delegation ID is already in use with different input. Submit a new request.');
  const id = JSON.stringify([workspaceId, creationKey]);
  const inflight = submitting.get(id);
  if (inflight) {
    if (inflight.fingerprint !== queueRequest.fingerprint) throw conflict();
    return inflight.result;
  }
  const row = owner.store.find(workspaceId, creationKey);
  if (row && row.fingerprint !== queueRequest.fingerprint) throw conflict();
  const previousQueueId = input.previousQueueId;
  const receipt = { requestId: creationKey, ...(previousQueueId ? { previousQueueId } : {}),
    ...(row ? { queueId: row.queueId, queueRevision: row.queueRevision } : {}) };
  if (row && (row.state === 'queued' || row.state === 'launching')) {
    return { ...receipt, queued: true, status: 'queued', queuePosition: position(row), notified: false,
      activeWorkers: activeWorkerCount(ctx, workspaceId), maxConcurrentWorkers: readMaxConcurrentWorkers(ctx, workspaceId) };
  }
  if (row && row.state !== 'handedOff') throw new Error(`Delegation ${row.queueId} is ${row.state}. Check sessions.observe with this queueId before resubmitting.`);
  const previous = row ? owner.matchingSession(row) :
    ctx.sessions.listByWorkspace(workspaceId).find(session => session.meta?.creationKey === creationKey);
  if (row && !previous) throw new Error(`Delegation ${row.queueId} was already handed off. The original session is unavailable.`);
  if (previous?.meta?.delegateRequestHash) {
    if (previous.meta.delegateRequestHash !== queueRequest.fingerprint || input.parentSessionId !== previous.parentSessionId) throw conflict();
    if (row || recovery.deliveryConfirmed(previous) || (!ctx.sessions.isChatRuntime(previous.runtime) && ctx.pty.isRunning(previous.id))) {
      return { ...receipt, session: previous, notified: false, status: 'started', isolate: !!previous.worktreePath };
    }
    if (!ctx.sessions.isChatRuntime(previous.runtime)) throw new Error(`Check the original terminal ${previous.id}. Its first delivery is unconfirmed.`);
  }
  if (input.extensionMeta?.workerCompletionNotice && !previous?.meta?.delegateRequestHash) assertNewDelegation();
  if (previousQueueId !== undefined) {
    if (!previousQueueId || replacing.has(previousQueueId)) throw new Error('The original delegation is missing or being replaced.');
    recovery.assertReplacement(previousQueueId, workspaceId, input.desktopUserInstruction === true);
    replacing.add(previousQueueId);
  }
  const result = (async () => {
    const value = await submit({ ...input, creationKey, queueRequest });
    if (previousQueueId && !value.queued) {
      recovery.store.linkDirectReplacement(previousQueueId, workspaceId, creationKey);
      recovery.pending.delete(previousQueueId);
    }
    return { ...value, ...receipt };
  })();
  submitting.set(id, { fingerprint: queueRequest.fingerprint, result });
  try { return await result; }
  finally {
    submitting.delete(id);
    if (previousQueueId) replacing.delete(previousQueueId);
    if (direct.delete(id) && queues.get(workspaceId)?.length) scheduleDrain(workspaceId);
  }
}

/** Reserve immediately, before async creation. The registered session replaces its slot without double counting. */
export function reserveDelegateSlot(ctx: AppContext, workspaceId: string, input: DelegateTaskInput): boolean {
  if (shouldQueueDelegate(ctx, workspaceId) || queues.get(workspaceId)?.length) return false;
  if (input.queueRequest && input.creationKey) {
    direct.set(JSON.stringify([workspaceId, input.creationKey]), { ctx, workspaceId, key: input.creationKey });
  }
  return true;
}

/** New arrivals respect FIFO. Keep the first Worker local and offload additional independent work. */
export function canUseDeviceSlot(ctx: AppContext, workspaceId: string): boolean {
  return !queues.get(workspaceId)?.length && !!ctx.deviceDispatch?.hasConnectedShare(workspaceId) &&
    activeWorkerCount(ctx, workspaceId) > 0;
}

/** A task owned by another computer can free a slot without a local session event.
 * Recheck only after an explicit busy reply, through the existing per-workspace timer. */
export function recheckBusyDevice(ctx: AppContext, workspaceId: string): void {
  if (owner?.ctx === ctx) scheduleRetry(owner, workspaceId, 10_000);
}

export function enqueueDelegate(
  ctx: AppContext,
  workspaceId: string,
  input: DelegateTaskInput
): { queueId: string; queueRevision?: number; requestId?: string; position: number; maxConcurrentWorkers: number; activeWorkers: number } {
  assertCurrentMutation();
  if (typeof input.isolate !== 'boolean') throw new Error('isolate 必须显式为 true 或 false，才能入队。');
  if (input.isolationGroups) {
    const selection = captureWorktreeSelectionSources(ctx.config.get(), { ...input, workspaceId, isolationGroups: input.isolationGroups });
    input = { ...input, isolationGroups: selection.selections, capturedIsolationSources: selection.sources };
  }
  const workspace = requireWorkspace(ctx.config.get(), workspaceId);
  const root = input.rootId !== undefined ? requireSourceRoot(workspace, input.rootId) : defaultRootFor(workspace);
  const source = input.capturedSource ?? { rootId: root.id, path: root.path, cwd: input.cwd ?? root.path, physicalPath: sourcePathKey(root.path) };
  const { queueControl, isCancelled, queueRequest, ...safe } = input;
  const capturedInput: DelegateTaskInput = structuredClone({ ...safe, workspaceId, rootId: root.id, cwd: input.cwd ?? source.cwd, capturedSource: source, rootsRevision: undefined });
  const maxConcurrentWorkers = readMaxConcurrentWorkers(ctx, workspaceId);
  const activeWorkers = activeWorkerCount(ctx, workspaceId);
  const list = queues.get(workspaceId) ?? [];
  const ordinary = !input.queueOwner && !!(input.task?.trim() || input.attachments?.length);
  if (ordinary && stopped.has(ctx)) throw new Error('The delegation queue is closing.');
  const recovery = ordinary && owner?.ctx === ctx ? owner : undefined;
  let row: DelegateRecord | undefined;
  if (recovery) {
    capturedInput.creationKey ??= delegateCreationKey(workspaceId);
    const request = queueRequest ?? delegateRequest({ ...input, workspaceId });
    const existing = recovery.store.find(workspaceId, capturedInput.creationKey);
    if (existing) {
      if (existing.fingerprint !== request.fingerprint) throw new Error('Delegation ID already in use with different input.');
      if (existing.state !== 'queued') throw new Error(`Delegation ${existing.queueId} is already ${existing.state}.`);
      return { queueId: existing.queueId, queueRevision: existing.queueRevision, requestId: existing.creationKey,
        position: position(existing) ?? 1, maxConcurrentWorkers, activeWorkers };
    }
    assertNewDelegation();
    row = recovery.accept(workspaceId, capturedInput, request);
    // Keep only occupancy data here. The authoritative task and its attachment bytes load together on claim.
    capturedInput.task = '';
    delete capturedInput.attachments;
  } else if (input.desktopUserInstruction && input.creationKey) {
    const index = list.findIndex(item => item.input.creationKey === input.creationKey);
    if (index >= 0) return { queueId: list[index].queueId, position: index + 1, maxConcurrentWorkers, activeWorkers };
  }
  const item: QueuedDelegateItem = {
    queueId: row?.queueId ?? randomUUID(),
    workspaceId,
    enqueuedAt: row?.enqueuedAt ?? Date.now(),
    name: input.name,
    principal: recovery ? undefined : delegatePrincipal({ ...input, workspaceId }),
    recovery,
    attempts: 0,
    input: capturedInput,
    ctx
  };
  list.push(item);
  queues.set(workspaceId, list);
  return {
    queueId: item.queueId,
    ...(row ? { queueRevision: row.queueRevision, requestId: row.creationKey } : {}),
    position: list.length,
    maxConcurrentWorkers,
    activeWorkers
  };
}

/** Boot rebuilds occupancy before mailbox/workflow scans. Draining is enabled only after extensions are ready. */
export function attachDelegateQueue(recovery: DelegateRecovery) {
  if (owner) throw new Error('Delegation queue already mounted.');
  owner = recovery;
  const { ctx } = recovery;
  stopped.delete(ctx);
  bindDelegateProblems(recovery.pending);
  ctx.sessions.sweepUnclaimedHandovers?.(new Set(Array.from(recovery.pending.values(), row => row.reservedId)));
  const subscriptions: Array<() => void> = [];
  for (const item of [...recovery.pending.values()]) {
    try {
      const { row, input } = recovery.restore(item);
      measureQueue(row);
      if (!input) continue;
      const { queueId, workspaceId, enqueuedAt, attempts } = row;
      const list = queues.get(workspaceId) ?? [];
      list.push({ queueId, workspaceId, enqueuedAt, attempts, name: input.name, ctx, recovery,
        input: { ...input, task: '', select: false } });
      queues.set(workspaceId, list);
    } catch (error) {
      measureQueue(item, true);
      console.error('[delegate-queue] unable to reconcile request', item.queueId, (error as Error)?.name);
    }
  }
  function refreshWorkspaces(): void {
    const config = ctx.config.get();
    const open = new Set(config.workspaces.map(w => w.id));
    const closed = new Set(config.closedWorkspaces?.map(w => w.id));
    for (const row of recovery.pending.values()) {
      if (open.has(row.workspaceId) || closed.has(row.workspaceId)) continue;
      try {
        recovery.update(row, { state: 'cancelled', step: row.step, issue: 'workspace_removed' });
        removeQueuedDelegate(row.queueId);
      } catch { console.error('[delegate-queue] unable to cancel removed workspace request', row.queueId); }
    }
    if (recovery.pending.size) recovery.queueChanged();
    for (const id of open) if (queues.get(id)?.length) scheduleDrain(id);
  }
  let shuttingDown: Promise<void> | undefined;
  return {
    start() {
      if (recovery.closing || recovery.started) return;
      recovery.started = true;
      if (ctx.config.onChanged) subscriptions.push(ctx.config.onChanged(refreshWorkspaces));
      if (ctx.sessions.onLifecycle) subscriptions.push(ctx.sessions.onLifecycle((session, _before, next) => {
        if (next === 'idle' && session.workspaceId && queues.has(session.workspaceId)) scheduleDrain(session.workspaceId);
      }));
      if (ctx.sessions.onPhaseFlip) subscriptions.push(ctx.sessions.onPhaseFlip((session, next) => {
        if (next === 'needs_you' && session.workspaceId && queues.has(session.workspaceId)) scheduleDrain(session.workspaceId);
      }));
      refreshWorkspaces();
    },
    shutdown(): Promise<void> {
      if (shuttingDown) return shuttingDown;
      stopped.add(ctx);
      recovery.closing = true;
      for (const release of subscriptions.splice(0)) release();
      for (const timer of retries.values()) clearTimeout(timer);
      retries.clear();
      shuttingDown = Promise.allSettled([...drainChains.values(), ...Array.from(submitting.values(), item => item.result)]).then(() => {
        for (const [ws, list] of queues) {
          const rest = list.filter(item => item.ctx !== ctx);
          if (rest.length) queues.set(ws, rest);
          else queues.delete(ws);
        }
        if (owner === recovery) {
          bindDelegateProblems();
          owner = undefined;
          recovery.store.close();
        }
      });
      return shuttingDown;
    }
  };
}

function authorized(ctx: AppContext, queueId: string, workspaceId?: string, desktop = false) {
  const recovery = owner?.ctx === ctx ? owner : undefined;
  const row = recovery?.store.get(queueId);
  if (!row || !recovery || !recovery.canAccess(row, workspaceId, desktop)) {
    throw new Error('Delegation is unknown, expired, or outside your workspace or authority.');
  }
  return { row, recovery };
}

export function observeQueuedDelegate(ctx: AppContext, queueId: string, workspaceId?: string, desktop = false) {
  const { row, recovery } = authorized(ctx, queueId, workspaceId, desktop);
  return recovery.observe(row, position(row));
}

export function listDelegationReceipts(ctx: AppContext, workspaceId: string, desktop = false) {
  if (!owner || owner.ctx !== ctx) return [];
  const result = [];
  for (const row of owner.pending.values()) {
    if (owner.canAccess(row, workspaceId, desktop)) result.push(owner.observe(row, position(row)));
  }
  return result;
}

export function cancelDelegateRequest(ctx: AppContext, queueId: string, queueRevision: number, desktop = false,
      workspaceId?: string): import('../../shared/delegation').DelegationCancellation {
  if (!Number.isSafeInteger(queueRevision) || queueRevision < 1) throw new Error('A positive queueRevision is required.');
  const { row, recovery } = authorized(ctx, queueId, workspaceId, desktop);
  const current = recovery.observe(row, position(row));
  if (row.queueRevision !== queueRevision || !current.allowedQueueAction || recovery.closing) {
    return { ...current, cancelled: false, dismissed: false, conflict: row.queueRevision !== queueRevision };
  }
  const reconciled = recovery.reconcile(row);
  if (reconciled !== row) return { ...recovery.observe(reconciled), cancelled: false, dismissed: false, conflict: true };
  const updated = recovery.update(row, { state: 'cancelled', step: row.step, issue: row.issue });
  removeQueuedDelegate(row.queueId);
  const dismissed = current.allowedQueueAction === 'dismiss';
  return { ...recovery.observe(updated), cancelled: !dismissed, dismissed, conflict: false };
}

let slotFreedListener: ((workspaceId: string) => void) | null = null;

/** R1：并发位释放后通知事件泵（index 装配；避免与 orchestrator/events 循环依赖） */
export function setDelegateSlotFreedListener(fn: ((workspaceId: string) => void) | null): void {
  slotFreedListener = fn;
}

export function notifyDelegateSlotFreed(workspaceId: string): void {
  if (!workspaceId) return;
  try {
    slotFreedListener?.(workspaceId);
  } catch (err) {
    console.error('[delegate-queue] slot listener failed', err);
  }
  scheduleDrain(workspaceId);
}

function scheduleDrain(workspaceId: string): void {
  void drainDelegateQueue(workspaceId).catch(error => console.error('[delegate-queue] drain failed', workspaceId, (error as Error)?.name));
}

function scheduleRetry(recovery: DelegateRecovery, workspaceId: string, delayMs: number): void {
  if (recovery.closing || retries.has(workspaceId)) return;
  const timer = setTimeout(() => {
    retries.delete(workspaceId);
    if (!recovery.closing) scheduleDrain(workspaceId);
  }, delayMs);
  timer.unref();
  retries.set(workspaceId, timer);
}

function deferStorageRetry(item: QueuedDelegateItem): void {
  const list = queues.get(item.workspaceId) ?? [];
  list.unshift(item);
  queues.set(item.workspaceId, list);
  scheduleRetry(item.recovery!, item.workspaceId, 10_000);
  console.warn('[delegate-queue] waiting for durable storage', item.queueId);
}

export function drainDelegateQueue(workspaceId: string): Promise<void> {
  const prev = drainChains.get(workspaceId);
  // Install the lane before a synchronous runner can notify another slot. The first caller still claims immediately.
  let start!: () => void;
  const next = new Promise<void>((resolve, reject) => {
    start = () => {
      void runOutsideAgentScope(() => drainWorkspace(workspaceId)).then(resolve, reject);
    };
  });
  drainChains.set(workspaceId, next);
  if (prev) void prev.then(start, start);
  else start();
  return next.finally(() => {
    if (drainChains.get(workspaceId) === next) drainChains.delete(workspaceId);
  });
}

export type DelegateDrainedOutcome =
  | { ok: true; result: DelegateTaskResult }
  /** dropped=已停止重试（否则仍在队里）；sessionId=出口已建出且保留的会话
   *  （r2-W1：结构化失败贯穿队列/桥，调用方据此补关/记账，不丢资源标识） */
  | { ok: false; error: string; dropped: boolean; sessionId?: string };

const drainedListeners = new Set<(queueId: string, workspaceId: string, outcome: DelegateDrainedOutcome) => void>();

/** 排队项出队执行后的回调（图工作流派活据 queueId 等到真正拉起）；返回退订函数 */
export function addDelegateDrainedListener(
  fn: (queueId: string, workspaceId: string, outcome: DelegateDrainedOutcome) => void
): () => void {
  drainedListeners.add(fn);
  return () => drainedListeners.delete(fn);
}

function emitDrained(queueId: string, workspaceId: string, outcome: DelegateDrainedOutcome): void {
  for (const fn of [...drainedListeners]) {
    try {
      fn(queueId, workspaceId, outcome);
    } catch (err) {
      console.error('[delegate-queue] drained listener failed', err);
    }
  }
}

function runQueuedDelegate<T>(item: QueuedDelegateItem, principal: DelegatePrincipal, run: () => Promise<T>): Promise<T> {
  const { workspaceId, ctx } = item;
  const cause = { kind: 'queue' as const, id: item.queueId };
  if (principal.owner === 'worker') {
    if (!principal.callerSessionId) throw new DelegateBindingError();
    const binding = captureWorkerSession(ctx, principal.callerSessionId);
    if (binding.workspaceId !== workspaceId || !binding.isCurrent()) throw new DelegateBindingError();
    return runAsWorkerTool({ ...binding, cause }, run);
  }
  if (principal.callerSessionId) throw new DelegateBindingError();
  if (principal.owner === 'scheduler') {
    return runAsSchedulerTool(run, { workspaceId, cause, origin: principal, assertCurrent() {
      if (!authorizedDelegateOrigin(ctx, principal)) throw new DelegateBindingError();
    } });
  }
  return runAsHostTool({ workspaceId, cause }, run);
}

async function drainWorkspace(workspaceId: string): Promise<void> {
  const runner = runDelegate;
  if (!runner) return;
  for (;;) {
    const list = queues.get(workspaceId);
    if (!list?.length) return;
    const head = list[0]!;
    const recovery = head.recovery;
    let snapshotFailure: unknown;
    if (recovery && (!recovery.started || recovery.closing || !head.ctx.config.get().workspaces.some(w => w.id === workspaceId))) return;
    // Closing a workspace must reach the normal failure/report path, not strand the queue.
    if (!head.settlement && head.ctx.config.get().workspaces.some((w) => w.id === workspaceId && !w.rootsError) && shouldQueueDelegate(head.ctx, workspaceId)) {
      const row = recovery?.pending.get(head.queueId);
      if (!recovery || !row || row.owner !== 'scheduler' || row.sessionId ||
          !head.ctx.deviceDispatch?.hasConnectedShare(workspaceId)) return;
      // The in-memory occupancy record omits both task text and attachments. Recheck
      // eligibility on the immutable snapshot before reserving a device or claiming it.
      let snapshot;
      try { snapshot = recovery.readForLaunch(row, false); }
      catch (error) { snapshotFailure = error; } // Use the same blocked / storage retry path as a failed claim.
      if (snapshot) {
        if (snapshot.files.length) return;
        const slot = await head.ctx.deviceDispatch.reserve(snapshot.input, row.reservedId,
          () => recheckBusyDevice(head.ctx, workspaceId));
        // Cancellation or another queue mutation can interleave with the SSH handshake.
        if (queues.get(workspaceId)?.[0] !== head || recovery.closing || recovery.pending.get(head.queueId) !== row) {
          slot?.finish(false);
          continue;
        }
        if (!slot) return;
        head.deviceSlot = slot;
      }
    }
    list.shift();
    launching.set(head.queueId, head);
    if (!list.length) queues.delete(workspaceId);
    else queues.set(workspaceId, list);
    try {
      if (head.settlement) throw head.settlement;
      if (snapshotFailure) throw snapshotFailure;
      const claim = recovery?.claim(head.queueId);
      if (recovery && !claim) continue;
      if (claim) await recovery!.validate(claim.input, claim.control);
      const principal = claim?.input.queueRequest?.principal ?? head.principal;
      if (!principal) throw new DelegateBindingError();
      const run = () => runner(head.ctx, { ...claim?.input ?? head.input, select: head.input.select, skipConcurrencyQueue: true,
        ...(head.deviceSlot ? { deviceSlot: head.deviceSlot } : {}),
        queueControl: claim?.control, isCancelled: () => head.cancelRequested === true });
      const result = await runQueuedDelegate(head, principal, run);
      if (recovery?.pending.has(head.queueId)) throw new Error('Worker returned without a committed delivery receipt.');
      emitDrained(head.queueId, workspaceId, { ok: true, result });
    } catch (err) {
      if (recovery) {
        const before = recovery.pending.get(head.queueId);
        if (before?.state === 'queued') {
          // Claim failed before dispatch. Keep the same FIFO slot and retry only the storage operation.
          deferStorageRetry(head);
          return;
        }
        let outcome: ReturnType<DelegateRecovery['fail']>;
        try {
          outcome = recovery.fail(head.queueId, err, DELEGATE_RETRY_MAX, !!head.input.capturedRoute);
          delete head.settlement;
        } catch {
          const failure = err as QueuedDelegateItem['settlement'];
          head.settlement = { name: failure?.name, sessionId: failure?.sessionId, deliveryUncertain: failure?.deliveryUncertain,
            queueSafeToRetry: failure?.queueSafeToRetry };
          deferStorageRetry(head);
          return;
        }
        const current = recovery.pending.get(head.queueId);
        if (!current && !head.cancelRequested) {
          const row = recovery.store.get(head.queueId);
          if (row?.state === 'handedOff') continue;
        }
        const message = current?.issue ?? (outcome.retry ? 'launch_retry' : 'cancelled');
        emitDrained(head.queueId, workspaceId, { ok: false, error: message, dropped: !outcome.retry, sessionId: outcome.sessionId });
        if (!outcome.retry) {
          if (current) {
            console.warn('[delegate-queue] queued task stopped', head.queueId, message);
            head.ctx.notify?.push({ workspaceId, sessionId: outcome.sessionId ?? 'delegate-queue:' + head.queueId,
              sessionName: head.name ?? t('派活队列'), kind: 'error',
              text: t('排队委派 {{id}} 已停止自动派发，请核查原会话与委派记录。', { id: head.queueId }),
              update: true, updateKey: 'delegate-queue-drop:' + head.queueId, toast: true });
          }
          continue;
        }
        head.attempts = current!.attempts;
        const tail = queues.get(workspaceId) ?? [];
        tail.push(head);
        queues.set(workspaceId, tail);
        scheduleRetry(recovery, workspaceId, 1000 * head.attempts);
        return;
      }
      console.error('[delegate-queue] drain failed', head.queueId, err);
      // 出口已建出且保留的会话（delegate.ts 投递阶段结构化失败）随 outcome 贯穿，
      // 不在队列/桥上丢弃——调用方（workflow runtime）据此补关/记账（r2-W1）
      const failedSessionId = (err as { sessionId?: unknown } | null)?.sessionId;
      const resource = typeof failedSessionId === 'string' && failedSessionId ? { sessionId: failedSessionId } : {};
      // run 已请求取消（r1-W5）：不重试、不回插——以 dropped 结算，调用方（bridge →
      // workflow runtime）收到 rejection 后清 pending 占位/计数，不会再派出第二个会话
      if (head.cancelRequested) {
        emitDrained(head.queueId, workspaceId, {
          ok: false,
          error: t('工作流 run 已取消，派活不再重试'),
          dropped: true,
          ...resource
        });
        return;
      }
      const routed = head.input.capturedRoute !== undefined;
      emitDrained(head.queueId, workspaceId, {
        ok: false,
        error: String((err as Error)?.message ?? err),
        dropped: routed || !!resource.sessionId || head.attempts + 1 > DELEGATE_RETRY_MAX,
        ...resource
      });
      // No retained session: retry creation at the tail, within the existing bound.
      // Retained session: preserve its id and stop; another creation would duplicate work.
      const attempts = head.attempts + 1;
      if (routed || resource.sessionId || attempts > DELEGATE_RETRY_MAX) {
        head.ctx.notify?.push({
          workspaceId,
          sessionId: resource.sessionId ?? `delegate-queue:${head.queueId}`,
          sessionName: head.name ?? t('派活队列'),
          kind: 'error',
          text: resource.sessionId ? t('派活投递失败，原会话 {{id}} 已保留；未自动重复创建。{{error}}', { id: resource.sessionId, error: localizeGuiHostError(String((err as Error)?.message ?? err)) }) : routed ? String((err as Error)?.message ?? err) : t('派活任务「{{name}}」连续 {{n}} 次失败，已停止重试', {
            name: head.name ?? head.input.task.slice(0, 40),
            n: DELEGATE_RETRY_MAX
          }),
          update: true,
          updateKey: `delegate-queue-drop:${head.queueId}`,
          toast: true
        });
      } else {
        head.attempts = attempts;
        const cur = queues.get(workspaceId) ?? [];
        cur.push(head);
        queues.set(workspaceId, cur);
      }
      const left = queues.get(workspaceId);
      if (left && !left.length) queues.delete(workspaceId);
      return;
    } finally {
      head.deviceSlot?.finish(false);
      delete head.deviceSlot;
      launching.delete(head.queueId);
    }
  }
}
