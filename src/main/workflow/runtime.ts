/** Runs version-bound workflow graphs, native operations, triggers, and durable recovery. */
import { startOwnedCommand } from '../agentSession/process/ownedCommand';
import { BackgroundPtyStartupCleanupError, BackgroundPtyCleanupError } from '../pty/backgroundOwner';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  appendWorkflowLog,
  describeWaitMatch,
  describeWorkflowRun,
  describeWorkflowSchedule,
  formatWorkflowEventDetail,
  globToRegExp,
  isWorkflowRunActive,
  matchWaitEvent,
  parseWaitMatch,
  parseWorkflowExecutionAuthorization,
  phaseSnapshotSatisfies,
  selectWorkflowRunsToPrune,
  stableStringify,
  waitMatchSessionId,
  workflowDelegateTaskId,
  workflowRunView,
  workflowNavigation,
  workflowDefinitionEditableNode,
  workflowDefinitionTrustOperations,
  type WorkflowNavigation,
  workflowRunCommandLog,
  WORKFLOW_LIMITS,
  WORKFLOW_MEMO_PENDING,
  WORKFLOW_NAME_RE,
  isBlockedWorkflowTool,
  type WorkflowDefinitionDetails,
  type WorkflowDefinitionUpdate,
  type WorkflowOverview,
  type WorkflowOverviewItem,
  type WorkflowRunDetails,
  type WorkflowRunDetailsResult,
  type WorkflowDelegateRequest,
  type WorkflowRunRecord,
  type WorkflowRunTrigger,
  type WorkflowExecutionAuthorization,
  type WorkflowTriggerEntry,
  type WorkflowTriggerState,
  type WorkflowTrustState
} from '../../shared/workflow';
import type { PolicyEventView, PolicyMatch } from '../../shared/subscriptionPolicy';
import type { TaskSchedule } from '../../shared/types';
import { workflowGraphInputs, workflowGraphRetryBlocker, workflowGraphWorkerRouting, type WorkflowGraphDefinition, type WorkflowGraphNode, type WorkflowGraphNodeConfig, type WorkflowGraphSnapshot } from '../../shared/workflowGraph';
import { workflowApprovalAskKey } from '../../shared/workflowApprovalReview';
import { workflowReportPreview, workflowRunCounts, type WorkflowRunReport, type WorkflowTurnEvidence } from '../../shared/workflowReport';
import { WorkflowGraphError, workflowGraphErrorMessage } from '../../shared/workflowRunErrors';
import type { WorkflowGraphActionOptions } from '../../shared/workflowGraphActions';
import { WorkflowGraphEngine, type WorkflowGraphExecutionContext } from './graphEngine';
import { graphAgentOutput, graphExpansion, graphWorkerOutputManifest, graphWorkerPredecessors, graphWorkerTask, workflowAssistantMessageId } from './graphWorker';
import { t } from '../../shared/i18n';
import { getNextRunAt } from '../tasks/schedule';
import { hasCompletedScheduledWorkers, MAX_SCHEDULED_WORKER_SESSIONS, SCHEDULED_WORKER_SCOPE, scheduledWorkerScope,
  scheduledWorkerSlot, visitScheduledWorkerSessions, type ScheduledWorkerScope } from './scheduledWorkerSessions';
import {
  deleteRunRecord,
  listRunRecordStates,
  listRunRecords,
  listWorkflows,
  loadWorkflow,
  readRunRecord,
  readRunRecordState,
  readTriggerState,
  updateWorkflowDefinition,
  workflowCatalogSignature,
  workflowFingerprint,
  writeRunRecord,
  writeRunFailure,
  writeTriggerState,
  type LoadedWorkflow
} from './store';

export type WorkflowEventTrigger =
  | 'started'
  | 'ask'
  | 'ask_human'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'trigger_blocked';

export interface WorkflowDelegateResult {
  sessionId?: string;
  sessionName?: string;
  taskId?: string;
  isolate?: boolean;
  reusedSession?: true;
}

/** 派活控制句柄：派活出口登记撤销回调（排队未出队时撤销），run 取消时收回 */
export interface WorkflowDelegateControl {
  registerCancel: (cancel: () => boolean) => void;
  signal?: AbortSignal;
}

export interface WorkflowWorkerOutputOwner {
  workspaceId: string;
  sessionId: string;
  runId: string;
  nodeId: string;
  attemptId: string;
  creationKey: string;
  assistantMessageId?: string;
}

interface WorkflowWorkerOutputReceipt {
  ok: true;
  submissionId: string;
  nodeId: string;
  attemptId: string;
  submittedAt: number;
}

interface StoredWorkflowWorkerOutput {
  sessionId: string;
  assistantMessageId?: string;
  receipt: WorkflowWorkerOutputReceipt;
  output: unknown;
  summary: string;
}

interface StoredWorkerContinuation {
  owner: WorkflowWorkerOutputOwner;
  waitIds: string[];
  assistantMessageId?: string;
  resumedAt?: number;
  resumedWaitIds?: string[];
}
const workerContinuationKey = (creationKey: string) => `graph:worker-continuation:${creationKey}`;

type WorkflowTrustGrant = WorkflowExecutionAuthorization | { source: 'definition-page'; fingerprint: string };

export interface WorkflowRuntimeDeps {
  now?: () => number;
  workspaceIds: () => string[];
  workspaceRoot: (workspaceId: string) => string | undefined;
  /** 进度事件出口（事件泵 workflow 种类） */
  emit: (workspaceId: string, e: { runId: string; name: string; trigger: WorkflowEventTrigger; detail: string; askId?: string }) => void;
  /** 派活：排队时须等到真正拉起再 resolve；失败 reject。ctl 供 run 取消时撤销排队项 */
  delegate: (
    workspaceId: string,
    input: WorkflowDelegateRequest,
    ctl?: WorkflowDelegateControl
  ) => Promise<WorkflowDelegateResult>;
  executeTool: (workspaceId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
  /** 会话当前相位（waitFor phase 先查现状）；查不到返回 undefined */
  sessionPhase?: (workspaceId: string, sessionId: string) => string | undefined;
  sessionResult?: (workspaceId: string, sessionId: string) => { text: string } | null;
  workerTurnEvidence?: (workspaceId: string, sessionId: string, messageId: string) => WorkflowTurnEvidence | undefined;
  waitForSessionResult?: (workspaceId: string, sessionId: string, signal: AbortSignal) => Promise<{ text: string } | null>;
  sessionHasStructuredReplies?: (workspaceId: string, sessionId: string) => boolean;
  /** Status from a host-observed Worker execution. The output tool receipt is independent. */
  workerExecutionStatus?: (workspaceId: string, sessionId: string, assistantMessageId?: string, resumedAt?: number) =>
    { status: 'running' | 'completed' | 'failed'; error?: string } | undefined;
  workerWaitState?: (workspaceId: string, sessionId: string, waitId: string) =>
    'armed' | 'ready' | 'delivering' | 'uncertain' | 'consumed' | 'cancelled' | undefined;
  cancelWorkerWait?: (workspaceId: string, sessionId: string, waitId: string, reason: string) => void;
  onWorkerDelivered?: (info: { workspaceId: string; runId: string; nodeId: string; attemptId: string; sessionId: string; summary?: string }) => Promise<void>;
  preflightWorkerOutput?: (workspaceId: string, definition: WorkflowGraphDefinition, signal?: AbortSignal, reuseScheduledSessions?: boolean) => Promise<void>;
  stopGraphWorker?: (workspaceId: string, sessionId: string, assistantMessageId?: string) => Promise<void>;
  /** The origin is supplied by the host entry point, not workflow parameters. */
  ensureTrusted: (workspaceId: string, wf: LoadedWorkflow, initiatedBy?: 'human' | 'agent' | 'definition-start', signal?: AbortSignal) => Promise<WorkflowTrustGrant | undefined>;
  deleteSessionAsHuman?: (workspaceId: string, sessionId: string) => Promise<void>;
  /** 不弹窗的信任查询（触发用）：当前指纹已信任 / 信任过旧版本 / 从未信任 */
  trustState: (workspaceId: string, name: string, fingerprint: string) => WorkflowTrustState;
  revokeTrust?: (workspaceId: string, name: string) => void;
  /** 问用户的问题亮出时提醒人（桌面通知） */
  notifyHuman?: (workspaceId: string, info: { runId: string; name: string; question: string }) => void;
  /** run 记录 / 触发状态有变化（面板刷新） */
  onChange?: (workspaceId: string) => void;
  /** 删除工作流目录（wiring 走系统回收站；缺省直接删） */
  removeDir?: (dir: string) => Promise<void>;
  /** 定时下一次到点（默认复用定时任务的 getNextRunAt） */
  nextScheduleAt?: (schedule: TaskSchedule, fromMs: number) => number;
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (id: ReturnType<typeof setInterval>) => void;
}

export interface WorkflowStartOptions {
  parent?: LiveRun;
  trigger?: WorkflowRunTrigger;
  childRunId?: string;
  signal?: AbortSignal;
  scheduledWorkerCall?: string;
  /** A desktop launch applies only to the definition the human saw. */
  expectedFingerprint?: string;
}

interface Waiter {
  match: PolicyMatch;
  accept?: (event: PolicyEventView) => boolean;
  resolve: (v: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
  cancel(): void;
}

/** Owned command process tree, stopped when its node or run ends. */
interface OwnedChild {
  graphStep: string;
  killTree: (reason: string) => void;
  close(): Promise<void>;
}

/** 发出但尚未落地的派活（排队/创建中）：取消时先试撤销，撤不掉的按选项迟到补偿 */
interface InFlightDelegate {
  key: string;
  creationKey: string;
  reuseSessionId?: string;
  /** 派活出口登记的撤销回调（未登记=不可撤销，只能迟到补偿） */
  cancel?: () => boolean;
  /** run 已请求取消（含撤销回调尚未登记的交接窗口：晚登记时立即消费） */
  cancelRequested?: boolean;
  /** 撤销已生效：delegate promise 将以取消错误 reject */
  cancelled?: boolean;
  /** run 取消时要求 closeSessions：迟到返回/迟到失败后补偿关闭 */
  lateCloseSessions?: boolean;
  lateCloseInitiatedBy?: 'human' | 'agent';
  /** 已结算（防迟到结果重复处理） */
  settled?: boolean;
}

interface LiveRun {
  controller: AbortController;
  rec: WorkflowRunRecord;
  root: string;
  graphEngine?: WorkflowGraphEngine;
  graphWatch?: Promise<WorkflowGraphSnapshot>;
  graphRevisionBusy?: boolean;
  waiters: Set<Waiter>;
  /** In-memory command and dispatch resources tied to this run. */
  children: Set<OwnedChild>;
  inFlight: Set<InFlightDelegate>;
  ask?: { askId: string; resolve: (answer: unknown) => void; cancel(): void; deadline?: number };
  graphCancelling?: boolean;
  graphStoppedDelegates: Set<string>;
  scheduledWorkersReconciled?: boolean;
  /** 已被取消/超限/关机收口：内核结局不再改状态 */
  stopped: boolean;
  persistenceFailed?: boolean;
  settled: Promise<WorkflowRunRecord>;
  resolveSettled: (rec: WorkflowRunRecord) => void;
}

const CALL_MEMO_CHILD = '__child';
const CALL_MEMO_DONE = '__done';
const GRAPH_OPERATION_STARTED = 'started';
const GRAPH_OPERATION_COMPLETED = 'completed';
const WORKER_OUTPUT_MAX_CHARS = 262_144;
const WORKER_OUTPUT_SUMMARY_MAX_CHARS = 1_000;
const WORKER_OUTPUT_PAGE_MAX_CHARS = 8_000;
const WORKER_OUTPUT_STATUS_PROBE_MS = 750;
const BUDGET_TICK_MS = 60_000;
const CATALOG_TICK_MS = 1_000;
const GLOB_SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'release']);

export class WorkflowError extends Error {}

function isDeniedWorkspacePath(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  return lower === '.muster/local' || lower.startsWith('.muster/local/') ||
    lower.startsWith('.muster/runtime.json') || lower === '.git' || lower.startsWith('.git/');
}

/** Legacy approvals may have an answer saved as a label between the answer and node checkpoints. */
function workflowApprovalBoolean(answer: unknown): boolean | undefined {
  if (answer === true || answer === '批准' || answer === 'Approve') return true;
  if (answer === false || answer === '拒绝' || answer === 'Deny' || answer === 'Reject') return false;
  return undefined;
}
class WorkflowTrustDeclined extends WorkflowError {}

function shortId(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
}

function clipJson(v: unknown, max: number): unknown {
  const s = stableStringify(v);
  return s.length <= max ? v : `${s.slice(0, max)}…（已截断）`;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function workerOutputMemoKey(creationKey: string): string { return `graph:worker-output:${creationKey}`; }

function storedWorkerOutput(rec: WorkflowRunRecord, creationKey: string): StoredWorkflowWorkerOutput | undefined {
  const entry = rec.memo[workerOutputMemoKey(creationKey)];
  if (!isObj(entry) || typeof entry.sessionId !== 'string' || !Object.hasOwn(entry, 'output') ||
      (entry.assistantMessageId !== undefined && typeof entry.assistantMessageId !== 'string') ||
      typeof entry.summary !== 'string' || !isObj(entry.receipt) || entry.receipt.ok !== true ||
      typeof entry.receipt.submissionId !== 'string' || typeof entry.receipt.nodeId !== 'string' ||
      typeof entry.receipt.attemptId !== 'string' || typeof entry.receipt.submittedAt !== 'number') return undefined;
  return entry as unknown as StoredWorkflowWorkerOutput;
}

function workerOutputSummary(rec: WorkflowRunRecord, nodeId: string): string | undefined {
  const attempt = rec.graph?.nodes[nodeId]?.attempts.at(-1);
  if (!attempt) return;
  const submitted = storedWorkerOutput(rec, workflowDelegateTaskId(rec.runId, `graph:delegate:${attempt.creationKey}`));
  if (submitted) return submitted.summary;
  if (!Array.isArray(attempt.output) || !attempt.output.length) return;
  const iteration = attempt.output.length;
  const final = storedWorkerOutput(rec, workflowDelegateTaskId(rec.runId, `graph:delegate:${attempt.creationKey}:iteration:${iteration}`));
  if (final) return `${iteration} iteration outputs. Last iteration: ${final.summary}`;
}

function workerOutputPage(value: unknown, offset: number, maxChars: number) {
  const text = JSON.stringify(value ?? null);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) throw new WorkflowError('产物读取偏移超出范围');
  if (!Number.isSafeInteger(maxChars) || maxChars < 32 || maxChars > WORKER_OUTPUT_PAGE_MAX_CHARS) {
    throw new WorkflowError(`产物每页长度须在 32 至 ${WORKER_OUTPUT_PAGE_MAX_CHARS} 之间`);
  }
  const totalChars = text.length;
  if (!offset && totalChars <= maxChars) return { value, totalChars };
  // JSON-escaped pages must fit the Worker tool result budget, including the outer response.
  let low = offset;
  let high = Math.min(totalChars, offset + maxChars);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (JSON.stringify(text.slice(offset, mid)).length <= maxChars) low = mid;
    else high = mid - 1;
  }
  let end = low;
  if (end > offset && end < totalChars && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
  return { json: text.slice(offset, end), offset, totalChars, ...(end < totalChars ? { nextOffset: end } : {}) };
}

function pushUnique(list: string[] | undefined, v: string | undefined): string[] | undefined {
  if (!v) return list;
  const out = list ?? [];
  if (!out.includes(v)) out.push(v);
  return out;
}

export class WorkflowRuntime {
  private live = new Map<string, LiveRun>();
  private pendingStarts = new Set<{ ws: string; name: string; trigger: WorkflowRunTrigger }>();
  private generation = 0;
  private readonly admission = new AbortController();
  private shutdownPending?: Promise<void>;
  private readonly commands = new Set<OwnedChild>();
  private readonly commandRuns = new WeakMap<OwnedChild, string>();
  private readonly starts = new Set<Promise<WorkflowRunRecord>>();
  private readonly accepted = new Set<Promise<unknown>>();
  private accept<T>(work: () => Promise<T>): Promise<T> {
    if (this.admission.signal.aborted) return Promise.reject(new WorkflowError('工作流运行时已关闭'));
    const pending = work(); this.accepted.add(pending);
    void pending.then(() => this.accepted.delete(pending), () => this.accepted.delete(pending));
    return pending;
  }
  /** Keep errors visible even if both the primary record and failure record cannot be written. */
  private failedWrites = new Map<string, WorkflowRunRecord>();
  private tick: ReturnType<typeof setInterval> | null = null;
  private catalogTick: ReturnType<typeof setInterval> | null = null;
  private catalogPending?: Promise<void>;
  private catalogGeneration = 0;
  private catalogSignatures = new Map<string, string>();
  /** 工作区 → 触发状态（懒加载，改动即落盘） */
  private triggerStates = new Map<string, WorkflowTriggerState>();
  /** 工作区 → 声明了触发的工作流（每次巡检刷新） */
  private triggerDefs = new Map<string, LoadedWorkflow[]>();
  /** 工作流派出的会话/任务 id → 过期时刻（其事件不触发工作流） */
  private owned = new Map<string, number>();

  constructor(private deps: WorkflowRuntimeDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private root(ws: string): string {
    const r = this.deps.workspaceRoot(ws);
    if (!r) throw new WorkflowError(`未知工作区 ${ws}`);
    return r;
  }

  start(): void {
    if (this.admission.signal.aborted) throw new WorkflowError('工作流运行时已关闭');
    this.stop();
    const si: NonNullable<WorkflowRuntimeDeps['setInterval']> = this.deps.setInterval ?? setInterval;
    this.tick = si(() => {
      this.checkBudgets();
      this.checkTriggers();
    }, BUDGET_TICK_MS);
    (this.tick as NodeJS.Timeout).unref?.();
    this.catalogTick = si(() => this.pollDefinitionCatalog(), CATALOG_TICK_MS);
    (this.catalogTick as NodeJS.Timeout).unref?.();
    this.pollDefinitionCatalog();
  }

  stop(): void {
    if (this.tick != null) (this.deps.clearInterval ?? clearInterval)(this.tick);
    this.tick = null;
    if (this.catalogTick != null) (this.deps.clearInterval ?? clearInterval)(this.catalogTick);
    this.catalogTick = null;
    this.catalogGeneration++;
    this.catalogPending = undefined;
    this.catalogSignatures.clear();
  }

  private pollDefinitionCatalog(): void {
    if (this.catalogPending) return;
    const generation = this.catalogGeneration;
    const pending = Promise.all(this.deps.workspaceIds().map(async ws => {
      const root = this.deps.workspaceRoot(ws);
      return [ws, root ? await workflowCatalogSignature(root) : ''] as const;
    })).then(entries => {
      if (generation !== this.catalogGeneration) return;
      const previous = this.catalogSignatures;
      this.catalogSignatures = new Map(entries);
      for (const [ws, signature] of entries) {
        if ((previous.get(ws) ?? '') === signature) continue;
        this.triggerDefs.delete(ws);
        this.deps.onChange?.(ws);
      }
      for (const ws of previous.keys()) if (!this.catalogSignatures.has(ws)) this.triggerDefs.delete(ws);
    });
    this.catalogPending = pending;
    void pending.catch(error => console.error('[workflow] catalog refresh failed', error)).finally(() => {
      if (this.catalogPending === pending) this.catalogPending = undefined;
    });
  }

  stopAdmission(): void { this.admission.abort(); this.stop(); }

  /** Stop owned resources and retain the graph snapshot for the next trusted resume. */
  shutdown(): Promise<void> {
    if (this.shutdownPending) return this.shutdownPending;
    this.stopAdmission();
    this.generation++;
    this.pendingStarts.clear();
    const initialErrors: unknown[] = [];
    for (const live of this.live.values()) {
      live.stopped = true;
      live.graphEngine?.detach();
      live.controller.abort();
      for (const w of live.waiters) w.cancel();
      live.ask?.cancel();
      for (const entry of live.inFlight) {
        entry.cancelRequested = true;
        try { entry.cancelled = entry.cancel?.() === true; } catch (error) { initialErrors.push(error); }
      }
      for (const c of live.children) c.killTree('应用关闭');
      live.children.clear();
      live.rec.updatedAt = this.now();
      try { this.persist(live); } catch (error) { initialErrors.push(error); }
      live.resolveSettled(live.rec);
    }
    this.live.clear();
    try { this.retryFailureRecords(); } catch (error) { initialErrors.push(error); }
    this.shutdownPending = (async () => {
      await Promise.allSettled([...this.starts, ...this.accepted]);
      const results = await Promise.allSettled([...this.commands].map(async command => {
        await command.close();
        this.commands.delete(command);
      }));
      const errors = [...initialErrors, ...results.filter(result => result.status === 'rejected').map(result => result.reason)];
      if (errors.length) throw new AggregateError(errors, 'Workflow resource shutdown failed');
    })();
    void this.shutdownPending.catch(() => { this.shutdownPending = undefined; });
    return this.shutdownPending;
  }

  // ------------------------------------------------------------------
  // 调度工具面
  // ------------------------------------------------------------------

  list(ws: string): Record<string, unknown> {
    const root = this.root(ws);
    const now = this.now();
    const runs = this.records(ws, root);
    return {
      workflows: listWorkflows(root).map((w) => ({
        name: w.name,
        ...(w.def
          ? {
              description: w.def.description,
              args: w.def.args.map((a) => (a.optional ? `${a.name}?` : a.name)),
              maxDelegates: w.def.maxDelegates,
              maxHours: w.def.maxHours,
              ...(w.def.schedule ? { schedule: describeWorkflowSchedule(w.def.schedule),
                scheduleSessionMode: w.graph?.definition.triggers?.scheduleSessionMode ?? 'new' } : {}),
              ...(w.def.on ? { on: w.def.on, cooldownMin: w.def.cooldownMin } : {})
            }
          : {}),
        trust: w.fingerprint ? this.deps.trustState(ws, w.name, w.fingerprint) : 'never',
        ...(w.graph ? { graphArchitecture: w.graph.definition.architecture, versionId: w.graph.versionId, graphInputs: w.graph.definition.inputs } : {}),
        ...(this.triggerStateOf(ws)[w.name]?.disabled ? { triggersDisabled: true } : {}),
        ...(w.errors.length ? { errors: w.errors } : {}),
        ...(w.warnings.length ? { warnings: w.warnings } : {})
      })),
      active: runs.filter((r) => isWorkflowRunActive(r.status)).map((r) => describeWorkflowRun(r, now, { logTail: 0 })),
      recent: runs
        .filter((r) => !isWorkflowRunActive(r.status))
        .slice(0, 5)
        .map((r) => ({ runId: r.runId, name: r.name, status: r.status, endedAt: r.endedAt, ...(r.error ? { error: r.error } : {}) }))
    };
  }

  /** 面板视图：工作流清单（信任/触发状态）+ 活跃 run + 最近结束的顶层 run */
  overview(ws: string): WorkflowOverview {
    const root = this.root(ws);
    const now = this.now();
    const records = this.records(ws, root);
    return {
      workflows: listWorkflows(root).map(w => this.definitionOverview(ws, w, now)),
      active: records.filter((r) => isWorkflowRunActive(r.status)).map((r) => workflowRunView(r, now)),
      recent: records
        .filter((r) => !r.parentRunId && !isWorkflowRunActive(r.status))
        .slice(0, 10)
        .map((r) => workflowRunView(r, now, 30))
    };
  }

  private definitionOverview(ws: string, w: LoadedWorkflow, now: number): WorkflowOverviewItem {
    const trust: WorkflowTrustState = w.fingerprint ? this.deps.trustState(ws, w.name, w.fingerprint) : 'never';
    const st = this.triggerStateOf(ws)[w.name];
    const def = w.def;
    const anchored = !!def?.schedule && trust === 'trusted' && !st?.disabled && st?.anchorFingerprint === w.fingerprint;
    return {
      name: w.name,
      fingerprint: w.fingerprint,
      trust,
      ...(w.graph ? { graphArchitecture: w.graph.definition.architecture } : {}),
      ...(def ? {
        description: def.description,
        args: def.args.map(a => a.optional ? `${a.name}?` : a.name),
        ...(def.schedule ? { schedule: describeWorkflowSchedule(def.schedule) } : {}),
        ...(def.on ? { on: describeWaitMatch(def.on), cooldownMin: def.cooldownMin } : {})
      } : {}),
      ...(st?.disabled ? { triggersDisabled: true } : {}),
      ...(anchored && def?.schedule ? { nextDueAt: this.nextDue(def.schedule, Math.max(st?.lastFiredAt ?? 0, st?.anchorAt ?? now)) } : {}),
      ...(st?.lastFiredAt || st?.lastEventAt ? { lastFiredAt: Math.max(st.lastFiredAt ?? 0, st.lastEventAt ?? 0) } : {}),
      ...(st?.lastSkip ? { lastSkip: st.lastSkip } : {}),
      ...(w.errors.length ? { errors: w.errors } : {}),
      ...(w.warnings.length ? { warnings: w.warnings } : {})
    };
  }

  navigation(ws: string): WorkflowNavigation {
    const root = this.root(ws);
    const definitions = listWorkflows(root).map(w => ({ workflowId: w.name, name: w.def?.description ?? w.name }));
    return workflowNavigation(this.records(ws, root), ws, definitions);
  }

  definitionDetails(ws: string, name: string): WorkflowDefinitionDetails | null {
    if (!WORKFLOW_NAME_RE.test(name)) return null;
    const root = this.root(ws);
    const wf = loadWorkflow(root, name);
    const graph = wf.graph?.definition;
    const exists = fs.existsSync(wf.graphPath);
    const records = this.records(ws, root);
    const byId = new Map(records.map(record => [record.runId, record]));
    const runs = workflowNavigation(records, ws).runs.filter(run => run.workflowId === name).map(run => {
      const record = byId.get(run.runId)!;
      const preview = workflowReportPreview(record, nodeId => workerOutputSummary(record, nodeId));
      const counts = record.graph && workflowRunCounts(record.graph);
      return { ...run, preview, ...(counts ? { completedNodes: counts.done, totalNodes: counts.total } : {}) };
    });
    if (!exists && !runs.length) return null;
    return {
      definition: exists ? this.definitionOverview(ws, wf, this.now()) : null,
      inputs: graph?.inputs ?? [], schedule: graph?.triggers?.schedule ?? '', runs,
      ...(graph ? { trustOperations: workflowDefinitionTrustOperations(graph.nodes) } : {}),
      ...(graph?.triggers?.schedule ? { scheduleSessionMode: graph.triggers.scheduleSessionMode ?? 'new' } : {}),
      roles: graph?.roles?.map(role => ({ id: role.id, name: role.name, responsibility: role.responsibility,
        ...(role.coordinator === undefined ? {} : { coordinator: role.coordinator }), ...(role.routing ? { routing: role.routing } : {}) })) ?? [],
      nodes: graph?.nodes.flatMap(node => {
        const editable = workflowDefinitionEditableNode(node);
        return editable ? [editable] : [];
      }) ?? [],
      ...(graph ? { topology: {
        nodes: graph.nodes.map(({ id, name, type, roleId, groupId, config }) => ({ id, name, type,
          ...(type === 'condition' && config?.predicate ? { predicate: { path: config.predicate.path, equals: config.predicate.equals } } : {}),
          ...(type === 'join' && config?.policy ? { policy: config.policy, ...(config.policy === 'quorum' ? { quorum: config.quorum } : {}) } : {}),
          ...(roleId === undefined ? {} : { roleId }), ...(groupId === undefined ? {} : { groupId }) })),
        edges: graph.edges,
        roles: graph.roles?.map(({ id, name }) => ({ id, name })) ?? [],
      } } : {}),
    };
  }

  updateDefinition(ws: string, name: string, edit: WorkflowDefinitionUpdate): boolean {
    if (this.admission.signal.aborted) throw new WorkflowError('工作流运行时已关闭');
    if (!updateWorkflowDefinition(this.root(ws), name, edit)) return false;
    this.triggerDefs.delete(ws);
    this.deps.onChange?.(ws);
    return true;
  }

  async startDefinition(ws: string, name: string, args: unknown, fingerprint: string): Promise<string | null> {
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{16}$/.test(fingerprint)) throw new WorkflowError('工作流定义已变化，请刷新后重试');
    if (!isObj(args)) throw new WorkflowError('工作流参数须为对象');
    try {
      const run = await this.startRun(ws, name, args, { expectedFingerprint: fingerprint });
      return run.runId;
    } catch (error) {
      if (error instanceof WorkflowTrustDeclined) return null;
      throw error;
    }
  }

  /** Read retained records directly: overview intentionally omits older and child runs. */
  runDetails(ws: string, runId: string): WorkflowRunDetailsResult {
    const root = this.root(ws);
    const direct = this.live.get(runId)?.rec ?? this.failedWrites.get(runId);
    const read = direct ? { status: 'found' as const, record: direct } : readRunRecordState(root, runId);
    if (read.status === 'corrupt') return !read.workspaceId || read.workspaceId === ws ? { status: 'corrupt' } : null;
    if (read.status !== 'found' || read.record.workspaceId !== ws) return null;
    const scanned = listRunRecordStates(root);
    const records = this.records(ws, root, scanned.records).filter((r) => r.workspaceId === ws);
    const children = new Map<string, WorkflowRunRecord[]>();
    for (const record of records) {
      if (!record.parentRunId) continue;
      const siblings = children.get(record.parentRunId) ?? [];
      siblings.push(record);
      children.set(record.parentRunId, siblings);
    }
    const now = this.now();
    const descendants: WorkflowRunDetails['descendants'] = [];
    const unavailable = new Map<string, NonNullable<WorkflowRunDetails['unavailableDescendants']>[number]>();
    const damagedByParent = new Map<string, string[]>();
    for (const [, damaged] of scanned.damaged) {
      if (damaged.workspaceId !== ws || !damaged.parentRunId) continue;
      const ids = damagedByParent.get(damaged.parentRunId) ?? [];
      ids.push(damaged.runId);
      damagedByParent.set(damaged.parentRunId, ids);
    }
    const visited = new Set([runId]);
    const pending = [read.record];
    const availableIds = new Set(records.map(record => record.runId));
    for (let i = 0; i < pending.length; i++) {
      const parent = pending[i]!;
      const parentRunId = parent.runId;
      for (const child of children.get(parentRunId) ?? []) {
        if (visited.has(child.runId)) continue;
        visited.add(child.runId);
        pending.push(child);
        descendants.push({ ...workflowRunView(child, now, 30, true), report: this.runReport(child) });
      }
      for (const id of damagedByParent.get(parentRunId) ?? []) {
        if (!availableIds.has(id)) unavailable.set(id, { runId: id, parentRunId, reason: 'corrupt' });
      }
      for (const [key, memo] of Object.entries(parent.memo)) {
        if (!key.startsWith('graph:workflow:') || !isObj(memo)) continue;
        const id = typeof memo[CALL_MEMO_CHILD] === 'string' ? memo[CALL_MEMO_CHILD] : `wf-${workflowFingerprint(parentRunId, key)}`;
        if (availableIds.has(id)) continue;
        const damaged = scanned.damaged.get(id);
        if (damaged && (!damaged.workspaceId || damaged.workspaceId === ws)) {
          unavailable.set(id, { runId: id, parentRunId, reason: 'corrupt' });
        } else if (!damaged && memo[CALL_MEMO_DONE] === true) {
          unavailable.set(id, { runId: id, parentRunId, reason: 'missing' });
        }
      }
    }
    return { run: { ...workflowRunView(read.record, now, 30, true), report: this.runReport(read.record) }, descendants,
      ...(unavailable.size ? { unavailableDescendants: [...unavailable.values()] } : {}) };
  }

  private runReport(record: WorkflowRunRecord): WorkflowRunReport {
    const turns: WorkflowRunReport['turns'] = Object.create(null);
    const readTurn = this.deps.workerTurnEvidence;
    if (readTurn && record.graph && record.workerOutputProtocol === 'explicit-v1') for (const node of record.graph.definition.nodes) {
      if (node.type !== 'agent' && node.type !== 'repeat') continue;
      const instance = record.graph.nodes[node.id];
      for (const attempt of instance?.attempts ?? []) {
        const sessions = attempt.sessionIds?.length ? attempt.sessionIds : attempt.sessionId ? [attempt.sessionId] : [];
        const evidence = sessions.flatMap((sessionId, index) => {
          const key = node.type === 'repeat' ? `${attempt.creationKey}:iteration:${index + 1}` : attempt.creationKey;
          const task = workflowDelegateTaskId(record.runId, `graph:delegate:${key}`);
          const saved = storedWorkerOutput(record, task);
          const continuation = record.memo[workerContinuationKey(task)] as StoredWorkerContinuation | undefined;
          const id = saved?.assistantMessageId ?? continuation?.assistantMessageId ?? workflowAssistantMessageId(task);
          try {
            const turn = readTurn(record.workspaceId, sessionId, id);
            return turn ? [turn] : [];
          } catch (error) {
            console.warn('[workflow] could not read report evidence', record.runId, attempt.id, error);
            return [];
          }
        });
        if (evidence.length) turns[attempt.id] = evidence;
      }
    }
    return { turns, preview: workflowReportPreview({ graph: record.graph, error: record.error }, nodeId => {
      const attempt = record.graph?.nodes[nodeId]?.attempts.at(-1);
      return workerOutputSummary(record, nodeId) || (attempt && turns[attempt.id]?.at(-1)?.reply);
    }) };
  }

  /** 面板「信任」记录当前指纹（不运行）；定时基准随之重置。 */
  trust(ws: string, name: string, initiatedBy: 'human' | 'agent' = 'agent', expectedFingerprint?: string): Promise<boolean> {
    return this.accept(() => this.trustInner(ws, name, initiatedBy, expectedFingerprint));
  }
  private async trustInner(ws: string, name: string, initiatedBy: 'human' | 'agent', expectedFingerprint?: string): Promise<boolean> {
    const wf = loadWorkflow(this.root(ws), name);
    if (wf.errors.length || !wf.def) throw new WorkflowError(`工作流 ${name} 不可用：${wf.errors.join('；')}`);
    if (initiatedBy === 'human' && wf.fingerprint !== expectedFingerprint) throw new WorkflowError(t('工作流定义已变化，请刷新后重试'));
    const grant = await this.deps.ensureTrusted(ws, wf, initiatedBy, this.admission.signal);
    this.deps.onChange?.(ws);
    return grant?.fingerprint === wf.fingerprint && (grant.source === 'definition-page'
      ? initiatedBy === 'human' : !!parseWorkflowExecutionAuthorization(grant, wf.fingerprint));
  }

  revokeTrust(ws: string, name: string): void {
    this.deps.revokeTrust?.(ws, name);
    this.deps.onChange?.(ws);
  }

  /** 面板「停用触发 / 启用触发」：文件不动；恢复时定时基准从此刻重立，不补跑停用期间 */
  setTriggersEnabled(ws: string, name: string, enabled: boolean): void {
    const wf = loadWorkflow(this.root(ws), name);
    if (!wf.def) throw new WorkflowError(`工作流 ${name} 不可用：${wf.errors.join('；')}`);
    const st = this.triggerEntry(ws, name);
    if (enabled) {
      delete st.disabled;
      st.anchorAt = this.now();
      st.anchorFingerprint = wf.fingerprint;
    } else {
      st.disabled = true;
    }
    this.saveTriggerState(ws);
  }

  /** 面板清理运行历史：只删已结束的顶层 run（不给 runIds 即全部），子 run 随父删除；返回删除条数 */
  clearRuns(ws: string, runIds?: string[]): number {
    const root = this.root(ws);
    const records = this.records(ws, root);
    const pick = runIds ? new Set(runIds) : null;
    const tops = new Set(
      records
        .filter((r) => !r.parentRunId && !isWorkflowRunActive(r.status) && !this.live.has(r.runId) && (!pick || pick.has(r.runId)))
        .map((r) => r.runId)
    );
    const scheduled = records.filter(rec => tops.has(rec.runId) && hasCompletedScheduledWorkers(rec));
    if (scheduled.length) {
      this.mergeScheduledWorkerSessions(ws, scheduled, records);
      if (scheduled.some(rec => this.triggerStateOf(ws)[rec.name]?.workerSessions)) this.saveTriggerState(ws, true);
    }
    const ids = [...tops];
    for (const r of records) {
      if (r.parentRunId && tops.has(r.parentRunId) && !this.live.has(r.runId)) ids.push(r.runId);
    }
    for (const id of ids) {
      deleteRunRecord(root, id);
      this.failedWrites.delete(id);
    }
    if (ids.length) this.deps.onChange?.(ws);
    return tops.size;
  }

  /** 面板「删除工作流」：有活跃 run 时拒绝；目录经 deps.removeDir（回收站）删除，清触发状态与信任 */
  deleteWorkflow(ws: string, name: string): Promise<void> { return this.accept(() => this.deleteWorkflowInner(ws, name)); }
  private async deleteWorkflowInner(ws: string, name: string): Promise<void> {
    if (!WORKFLOW_NAME_RE.test(name)) throw new WorkflowError(`工作流名不合法：${name}`);
    const root = this.root(ws);
    const { dir, graphPath } = loadWorkflow(root, name);
    if (!fs.existsSync(graphPath)) throw new WorkflowError(`找不到图工作流 ${name}`);
    const running = [...this.live.values()].some((l) => l.rec.workspaceId === ws && l.rec.name === name)
      || [...this.pendingStarts].some(p => p.ws === ws && p.name === name);
    if (running) throw new WorkflowError(`工作流 ${name} 还有运行中的 run，先取消再删除`);
    if (this.deps.removeDir) await this.deps.removeDir(dir);
    else fs.rmSync(dir, { recursive: true, force: true });
    delete this.triggerStateOf(ws)[name];
    this.triggerDefs.delete(ws);
    this.deps.revokeTrust?.(ws, name);
    this.saveTriggerState(ws);
  }

  /**
   * 图工作流执行前按定义指纹检查信任。
   * - interactive=true（手动启动）：已信任直接放行，否则走确认（ensureTrusted），
   *   返回本次批准或已有信任的实际来源；拒绝/取消不产生授权凭据
   * - interactive=false（触发 / 重启恢复）：只认已信任的当前指纹，不弹窗；
   *   never/撤销 → 'revoked'，内容已改未确认 → 'changed'
   */
  private async confirmExecutionTrust(
    ws: string,
    wf: LoadedWorkflow,
    opts: { interactive: boolean; expectedFingerprint?: string; signal?: AbortSignal }
  ): Promise<{ authorization: WorkflowExecutionAuthorization } | { reason: 'declined' | 'revoked' | 'changed' }> {
    if (!opts.interactive) {
      const state = this.deps.trustState(ws, wf.name, wf.fingerprint);
      if (state === 'trusted') return { authorization: { source: 'existing-trust', fingerprint: wf.fingerprint } };
      return { reason: state === 'changed' ? 'changed' : 'revoked' };
    }
    const signal = opts.signal ? AbortSignal.any([this.admission.signal, opts.signal]) : this.admission.signal;
    const grant = await this.deps.ensureTrusted(ws, wf, opts.expectedFingerprint ? 'definition-start' : 'agent', signal);
    const authorization = parseWorkflowExecutionAuthorization(grant, wf.fingerprint);
    return authorization ? { authorization } : { reason: 'declined' };
  }

  /** Bind the confirmed fingerprint to a definition reread after the trust gate. */
  private async confirmExecutionTrustBound(
    ws: string,
    wf: LoadedWorkflow,
    opts: { interactive: boolean; check: () => void; expectedFingerprint?: string; signal?: AbortSignal }
  ): Promise<{ workflow: LoadedWorkflow; authorization: WorkflowExecutionAuthorization }> {
    let current = wf;
    for (let attempt = 0; attempt < 5; attempt++) {
      opts.check();
      const gate = await this.confirmExecutionTrust(ws, current, opts);
      opts.check();
      const reloaded = loadWorkflow(this.root(ws), wf.name);
      if ((opts.expectedFingerprint && reloaded.fingerprint !== opts.expectedFingerprint) ||
          (opts.interactive && 'reason' in gate && reloaded.fingerprint !== current.fingerprint)) {
        throw new WorkflowError('工作流定义已变化，请刷新后重试');
      }
      if ('reason' in gate) {
        if (opts.interactive) throw new WorkflowTrustDeclined(`用户未确认运行工作流 ${wf.name}（定义版本 ${current.fingerprint}）`);
        throw new WorkflowError(`工作流 ${wf.name} ${gate.reason === 'changed' ? '内容已修改、尚未确认' : '当前内容未确认'}，触发不运行`);
      }
      if (reloaded.graph && reloaded.fingerprint === current.fingerprint) return { workflow: reloaded, authorization: gate.authorization };
      if (!opts.interactive) throw new WorkflowError(`工作流 ${wf.name} 内容已修改、尚未确认，触发不运行`);
      if (!reloaded.graph) throw new WorkflowError(`工作流 ${wf.name} 内容在确认期间变化：${reloaded.errors.join('；')}`);
      current = reloaded;
    }
    throw new WorkflowError(`工作流 ${wf.name} 内容在确认期间反复修改，请稳定后重试`);
  }

  validate(ws: string, name: string): Promise<Record<string, unknown>> {
    return this.accept(async () => {
      const wf = loadWorkflow(this.root(ws), name);
      return {
        ok: !!wf.graph, name, fingerprint: wf.fingerprint,
        ...(wf.graph ? { kind: 'graph.v1', args: wf.def?.args ?? [], trust: this.deps.trustState(ws, wf.name, wf.fingerprint) } : { errors: wf.errors }),
        ...(wf.warnings.length ? { warnings: wf.warnings } : {})
      };
    });
  }

  private runRecord(ws: string, runId: string, reportCorruption = false): WorkflowRunRecord | undefined {
    const current = this.live.get(runId)?.rec ?? this.failedWrites.get(runId);
    if (current?.workspaceId === ws) return current;
    const root = this.deps.workspaceRoot(ws);
    if (!root) return undefined;
    const saved = readRunRecordState(root, runId);
    if (saved.status === 'found' && saved.record.workspaceId === ws) return saved.record;
    if (reportCorruption && saved.status === 'corrupt' && (!saved.workspaceId || saved.workspaceId === ws)) {
      throw new WorkflowError(t('运行记录 {{runId}} 无法读取或已损坏', { runId }));
    }
    return undefined;
  }

  /** Recheck a queued notification without loading outputs, answering or resuming a run. */
  hasPendingSchedulerQuestion(ws: string, runId: string, askId: string): boolean {
    const question = this.runRecord(ws, runId, true)?.pendingAsk;
    return question?.to === 'scheduler' && question.askId === askId;
  }

  private workerOutputContext(owner: WorkflowWorkerOutputOwner) {
    const live = this.live.get(owner.runId);
    const attempt = live?.graphEngine?.workerAttempt(owner.nodeId, owner.attemptId);
    if (!live || live.stopped || live.graphCancelling || live.rec.workspaceId !== owner.workspaceId ||
        live.rec.workerOutputProtocol !== 'explicit-v1' || !attempt || !live.rec.graph) {
      const rec = this.runRecord(owner.workspaceId, owner.runId);
      const node = rec?.workerOutputProtocol === 'explicit-v1' ? rec.graph?.nodes[owner.nodeId] : undefined;
      const ended = node?.attempts.find(item => item.id === owner.attemptId || owner.attemptId.startsWith(`${item.id}:iteration:`));
      const suffix = ended && owner.attemptId.slice(ended.id.length);
      const expected = ended && workflowDelegateTaskId(owner.runId, `graph:delegate:${ended.creationKey}${suffix || ''}`);
      const assigned = ended && rec?.memo[`graph:delegate:${ended.creationKey}${suffix || ''}`];
      if (ended && expected === owner.creationKey && isObj(assigned) && assigned.sessionId === owner.sessionId) {
        const reason = ended.error ?? node?.error ?? rec?.error;
        throw new WorkflowError(`工作流 Worker 尝试已结束：node=${owner.nodeId}, attempt=${owner.attemptId}, status=${ended.status}, runStatus=${rec?.status}` +
          (ended.endedAt !== undefined ? `, endedAt=${new Date(ended.endedAt).toISOString()}` : '') + (reason ? `；原因：${reason}` : ''));
      }
      throw new WorkflowError('工作流 Worker 尝试不存在或已结束');
    }
    const key = `graph:delegate:${attempt.creationKey}`;
    if (owner.creationKey !== workflowDelegateTaskId(owner.runId, key)) throw new WorkflowError('Worker 派活身份与当前尝试不符');
    const assigned = live.rec.memo[key];
    if (!isObj(assigned) || (assigned.sessionId !== owner.sessionId &&
        !(assigned[WORKFLOW_MEMO_PENDING] === true && [...live.inFlight].some(item => item.key === key)))) {
      throw new WorkflowError('当前会话不属于此工作流 Worker 尝试');
    }
    return { live, attempt, definition: live.rec.graph.definition };
  }

  /** Only the authenticated waitFor host calls this, after arming its own wait. */
  registerWorkerWait(owner: WorkflowWorkerOutputOwner, waitId: string): void {
    const { live } = this.workerOutputContext(owner);
    const key = workerContinuationKey(owner.creationKey);
    const previous = live.rec.memo[key] as StoredWorkerContinuation | undefined;
    const record: StoredWorkerContinuation = previous ?? { owner, waitIds: [] };
    if (record.waitIds.includes(waitId)) return;
    live.rec.memo[key] = { ...record, waitIds: [...record.waitIds, waitId] };
    if (!this.persist(live, () => { if (previous) live.rec.memo[key] = previous; else delete live.rec.memo[key]; })) {
      throw new WorkflowError(live.rec.error!);
    }
  }

  /** A trusted continuation delivery admits its actual new turn, never an arbitrary later turn. */
  resumeWorkerWait(workspaceId: string, sessionId: string, waitIds: readonly string[], assistantMessageId?: string): void {
    for (const live of this.live.values()) {
      if (live.rec.workspaceId !== workspaceId || live.stopped) continue;
      for (const [key, value] of Object.entries(live.rec.memo)) {
        if (!key.startsWith('graph:worker-continuation:') || !isObj(value)) continue;
        const record = value as unknown as StoredWorkerContinuation;
        if (record.owner?.sessionId !== sessionId || !record.waitIds?.some(id => waitIds.includes(id))) continue;
        this.workerOutputContext(record.owner);
        const next = { ...record, ...(assistantMessageId ? { assistantMessageId } : {}), resumedAt: this.now(),
          resumedWaitIds: [...new Set([...record.resumedWaitIds ?? [], ...waitIds.filter(id => record.waitIds.includes(id))])] };
        live.rec.memo[key] = next;
        if (!this.persist(live, () => { live.rec.memo[key] = record; })) throw new WorkflowError(live.rec.error!);
      }
    }
  }

  isWorkerContinuationTurn(owner: WorkflowWorkerOutputOwner, assistantMessageId: string | undefined): boolean {
    if (!assistantMessageId) return false;
    const { live } = this.workerOutputContext(owner);
    const record = live.rec.memo[workerContinuationKey(owner.creationKey)] as StoredWorkerContinuation | undefined;
    return record?.owner.sessionId === owner.sessionId && record.assistantMessageId === assistantMessageId;
  }

  private cancelWorkerContinuations(live: LiveRun, creationKey: string, reason: string): void {
    const record = live.rec.memo[workerContinuationKey(creationKey)] as StoredWorkerContinuation | undefined;
    if (!record) return;
    for (const id of record.waitIds) this.deps.cancelWorkerWait?.(live.rec.workspaceId, record.owner.sessionId, id, reason);
  }

  submitWorkerOutput(owner: WorkflowWorkerOutputOwner, args: { output: unknown; summary?: string }): WorkflowWorkerOutputReceipt {
    if (this.admission.signal.aborted) throw new WorkflowError('工作流运行时已关闭');
    let serialized: string | undefined;
    try { serialized = JSON.stringify(args.output); }
    catch { throw new WorkflowError('产物必须是可序列化的 JSON 值'); }
    if (serialized === undefined) throw new WorkflowError('产物必须是可序列化的 JSON 值');
    if (serialized.length > WORKER_OUTPUT_MAX_CHARS) throw new WorkflowError(`产物超过 ${WORKER_OUTPUT_MAX_CHARS} 字符上限`);
    if (args.summary !== undefined && (typeof args.summary !== 'string' || args.summary.length > WORKER_OUTPUT_SUMMARY_MAX_CHARS)) {
      throw new WorkflowError(`产物摘要最长 ${WORKER_OUTPUT_SUMMARY_MAX_CHARS} 字符`);
    }
    const output: unknown = JSON.parse(serialized);
    const summary = args.summary?.trim() || (typeof output === 'string' ? output : stableStringify(output)).slice(0, 200);
    const rec = this.runRecord(owner.workspaceId, owner.runId);
    const previous = rec?.workerOutputProtocol === 'explicit-v1' && storedWorkerOutput(rec, owner.creationKey);
    if (previous) {
      if (previous.sessionId !== owner.sessionId || previous.receipt.nodeId !== owner.nodeId || previous.receipt.attemptId !== owner.attemptId) {
        throw new WorkflowError('当前会话不属于此产物回执');
      }
      if (stableStringify(previous.output) !== stableStringify(output)) {
        throw new WorkflowError('当前尝试已提交不同的产物');
      }
      return { ...previous.receipt };
    }
    const { live } = this.workerOutputContext(owner);
    const receipt: WorkflowWorkerOutputReceipt = { ok: true, submissionId: shortId('output'), nodeId: owner.nodeId,
      attemptId: owner.attemptId, submittedAt: this.now() };
    const memoKey = workerOutputMemoKey(owner.creationKey);
    const priorUpdatedAt = live.rec.updatedAt;
    live.rec.memo[memoKey] = { sessionId: owner.sessionId, receipt, output, summary,
      ...(owner.assistantMessageId ? { assistantMessageId: owner.assistantMessageId } : {}) } satisfies StoredWorkflowWorkerOutput;
    live.rec.updatedAt = receipt.submittedAt;
    if (!this.persist(live, () => { delete live.rec.memo[memoKey]; live.rec.updatedAt = priorUpdatedAt; })) throw new WorkflowError(live.rec.error!);
    return { ...receipt };
  }

  readWorkerOutput(owner: WorkflowWorkerOutputOwner, args: { nodeId?: string; list?: boolean; offset?: number; maxChars?: number }) {
    const { live, attempt, definition } = this.workerOutputContext(owner);
    const { nodeId, list, offset = 0, maxChars = 4_000 } = args;
    if (nodeId !== undefined && (typeof nodeId !== 'string' || !nodeId || list)) throw new WorkflowError('请指定单个上游节点 ID 或列出依赖产物');
    if (nodeId !== undefined) {
      if (!graphWorkerPredecessors(definition, owner.nodeId).has(nodeId) || !Object.hasOwn(attempt.outputs, nodeId) || attempt.outputs[nodeId] === undefined) {
        throw new WorkflowError('当前尝试没有此上游节点产物');
      }
      return { nodeId, ...workerOutputPage(attempt.outputs[nodeId], offset, maxChars) };
    }
    const value = list ? graphWorkerOutputManifest(definition, owner.nodeId, attempt.outputs, id => workerOutputSummary(live.rec, id)) : attempt.input;
    return workerOutputPage(value, offset, maxChars);
  }

  get(ws: string, runId: string, logTail = 20, nodeId?: string): Record<string, unknown> {
    const rec = this.runRecord(ws, runId, true);
    if (!rec) throw new WorkflowError(`找不到 run ${runId}`);
    const details = describeWorkflowRun(rec, this.now(), { logTail });
    const graph = rec.graph;
    const nodes = nodeId ? graph?.definition.nodes.filter(node => node.id === nodeId) : graph?.definition.nodes;
    if (nodeId && !nodes?.length) throw new WorkflowError(`找不到节点 ${nodeId}`);
    if (!graph || !nodes) return details;
    const roles = new Map(graph.definition.roles?.map(role => [role.id, role]));
    details.graphId = graph.definition.id;
    details.graphVersionId = rec.fingerprint;
    details.graphArchitecture = graph.definition.architecture;
    if (rec.workerOutputProtocol) details.workerOutputProtocol = rec.workerOutputProtocol;
    details.graphNodes = Object.fromEntries(nodes.map(node => {
      const state = graph.nodes[node.id]!;
      const role = node.roleId ? roles.get(node.roleId) : undefined;
      const sessionIds = [...new Set(state.attempts.flatMap(attempt =>
        attempt.sessionIds?.length ? attempt.sessionIds : attempt.sessionId ? [attempt.sessionId] : []))];
      return [node.id, {
        name: node.name, type: node.type, status: state.status, sessionIds,
        ...(state.error ? { error: workflowGraphErrorMessage(state.error, state.errorCode) } : {}),
        ...(state.errorCode ? { errorCode: state.errorCode } : {}),
        ...(role ? { roleId: role.id, roleName: role.name, coordinator: role.coordinator === true } : {}),
        ...(node.groupId ? { groupId: node.groupId } : {})
      }];
    }));
    if (nodeId || rec.pendingAsk?.to === 'scheduler') {
      const outputs = Object.fromEntries(nodes.map(node => graph.nodes[node.id]!)
        .filter(node => node.status === 'succeeded' && node.output !== undefined).map(node => [node.id, node.output]));
      // A focused query can retrieve an individual output even when the aggregate was clipped.
      const field = nodeId && 'result' in details ? 'result' : 'graphOutputs';
      details[field] = clipJson(outputs, nodeId ? 6_000 : WORKFLOW_LIMITS.resultMaxChars);
    }
    return details;
  }

  workflowSessionOrigin(ws: string, runId: string, sessionId: string) {
    const graph = this.runRecord(ws, runId)?.graph;
    if (!graph) return undefined;
    for (const node of graph.definition.nodes) {
      const attempt = graph.nodes[node.id]?.attempts.find(attempt =>
        attempt.sessionId === sessionId || attempt.sessionIds?.includes(sessionId));
      if (attempt) return { graphId: graph.definition.id, nodeId: node.id,
        ...(node.roleId ? { roleId: node.roleId } : {}),
        ...(node.type !== 'repeat' ? { attemptId: attempt.id } : {}) };
    }
    return undefined;
  }

  /** Starts an entry graph or a child graph after binding the trusted definition. */
  startRun(ws: string, name: string, args: Record<string, unknown>, opts: WorkflowStartOptions = {}): Promise<WorkflowRunRecord> {
    if (this.admission.signal.aborted) return Promise.reject(new WorkflowError('工作流运行时已关闭'));
    const pending = this.startRunInner(ws, name, args, opts);
    this.starts.add(pending);
    void pending.then(() => this.starts.delete(pending), () => this.starts.delete(pending));
    return pending;
  }

  private async startRunInner(
    ws: string,
    name: string,
    args: Record<string, unknown>,
    opts: WorkflowStartOptions = {}
  ): Promise<WorkflowRunRecord> {
    const { parent } = opts;
    const trigger: WorkflowRunTrigger = opts.trigger ?? 'manual';
    const root = this.root(ws);
    const requested = loadWorkflow(root, name);
    if (opts.expectedFingerprint && requested.fingerprint !== opts.expectedFingerprint) throw new WorkflowError('工作流定义已变化，请刷新后重试');
    if (!requested.graph) throw new WorkflowError(`工作流 ${name} 不可用：${requested.errors.join('；')}`);
    workflowGraphInputs(requested.graph.definition, args);
    const depth = parent ? parent.rec.depth + 1 : 0;
    if (depth > WORKFLOW_LIMITS.maxDepth) throw new WorkflowError(`子工作流嵌套超过 ${WORKFLOW_LIMITS.maxDepth} 层`);
    const generation = this.generation;
    const check = (): void => {
      opts.signal?.throwIfAborted();
      if (generation !== this.generation) throw new WorkflowError('应用已关闭，启动请求已失效');
      if (parent && (parent.stopped || this.live.get(parent.rec.runId) !== parent)) throw new WorkflowError('父 run 已结束');
    };
    check();
    if (!parent) {
      const active = [...this.live.values()].filter((l) => l.rec.workspaceId === ws && !l.rec.parentRunId).length
        + [...this.pendingStarts].filter(p => p.ws === ws).length;
      if (active >= WORKFLOW_LIMITS.maxActiveRuns) {
        throw new WorkflowError(`本工作区已有 ${active} 个工作流在运行（上限 ${WORKFLOW_LIMITS.maxActiveRuns}），先等结束或 workflow.cancel`);
      }
    }
    const reservation = { ws, name, trigger };
    if (!parent) this.pendingStarts.add(reservation);
    try {
      const { workflow: wf, authorization } = await this.confirmExecutionTrustBound(ws, requested, { interactive: trigger === 'manual', check,
        signal: opts.signal, expectedFingerprint: opts.expectedFingerprint });
      if (!wf.graph || !wf.def) throw new WorkflowError(`工作流 ${name} 不可用`);
      args = workflowGraphInputs(wf.graph.definition, args);
      const parentScope = parent && scheduledWorkerScope(parent.rec);
      const schedule: ScheduledWorkerScope | undefined = parent
        ? parentScope && opts.scheduledWorkerCall
          ? { ...parentScope, callPath: [...parentScope.callPath, opts.scheduledWorkerCall, name] } : undefined
        : trigger === 'schedule' ? { workflowName: name, callPath: [], reuse: wf.graph.definition.triggers?.scheduleSessionMode === 'reuse' } : undefined;
      await this.deps.preflightWorkerOutput?.(ws, wf.graph.definition, opts.signal, schedule?.reuse);
      check();
      if (this.root(ws) !== root || loadWorkflow(root, name).fingerprint !== wf.fingerprint) {
        throw new WorkflowError(t('工作流定义已变化，请刷新后重试'));
      }
      if (this.deps.trustState(ws, wf.name, authorization.fingerprint) !== 'trusted') {
        throw new WorkflowTrustDeclined(t('运行版本已不受信任'));
      }
      const now = this.now();
      const rec: WorkflowRunRecord = {
        version: 1,
        runId: opts.childRunId ?? shortId('wf'),
        name,
        workspaceId: ws,
        ...(parent ? { parentRunId: parent.rec.runId } : {}),
        depth,
        status: 'running',
        args,
        workerOutputProtocol: 'explicit-v1',
        fingerprint: wf.fingerprint,
        authorization,
        maxDelegates: wf.def.maxDelegates,
        maxHours: wf.def.maxHours,
        startedAt: now,
        updatedAt: now,
        log: [],
        memo: schedule ? { [SCHEDULED_WORKER_SCOPE]: schedule } : {},
        delegates: 0,
        humanWaitMs: 0,
        resumes: 0,
        ...(parent ? {} : { trigger })
      };
      const how = trigger === 'schedule' ? '定时触发' : trigger === 'event' ? '事件触发' : '启动';
      appendWorkflowLog(rec, now, parent ? `由 ${parent.rec.name}（${parent.rec.runId}）调起` : how);
      const live = this.launchGraph(root, rec, wf.graph.definition);
      this.emit(live, 'started', `${how}${Object.keys(args).length ? `，参数 ${stableStringify(args).slice(0, 120)}` : ''}`);
      return live.rec;
    } finally {
      this.pendingStarts.delete(reservation);
    }
  }

  /**
   * 取消（连同子 run）；closeSessions 时一并关闭本 run 及子 run 派出的会话。
   * 取消期间的在途派活（排队/创建中）先试撤销（能出队的直接撤销）；撤销不了的
   * 登记为迟到补偿——closeSessions:true 时派活出口迟到返回后补关会话并记账，
   * false 保持「保留会话」语义（迟到结果仍记入 run 的 sessions/tasks，审计可见）。
   */
  async cancel(
    ws: string,
    runId: string,
    reason?: string,
    opts: { closeSessions?: boolean; initiatedBy?: 'human' | 'agent' } = {}
  ): Promise<Record<string, unknown>> {
    const live = this.live.get(runId);
    if (!live || live.rec.workspaceId !== ws) {
      const rec = readRunRecord(this.root(ws), runId);
      if (!rec) throw new WorkflowError(`找不到 run ${runId}`);
      const cleanup = await Promise.allSettled([...this.commands].filter(owner => this.commandRuns.get(owner) === runId).map(owner => owner.close()));
      const cleanupErrors = cleanup.filter(result => result.status === 'rejected').map(result => String(result.reason));
      return { runId, status: rec.status, note: '该 run 已不在运行', ...(cleanupErrors.length ? { cleanupErrors } : {}) };
    }
    const graphRuns = [...this.live.values()].filter(member => member.graphEngine && (member === live || this.isDescendant(member, runId)));
    for (const member of graphRuns) member.graphCancelling = true;
    await Promise.all(graphRuns.map(member => member.graphEngine!.cancel()));
    // 先收集：finishStopped 会把子 run 从 live 表移除，之后再扫不到它们的资源
    const sessions = new Set<string>(live.rec.sessions ?? []);
    const affected = [live, ...[...this.live.values()].filter(item => this.isDescendant(item, runId))];
    const protectedSessions = new Set<string>();
    if (opts.closeSessions) {
      const affectedIds = new Set(affected.map(item => item.rec.runId));
      for (const record of this.records(ws, live.root)) {
        if (record.workspaceId === ws && !affectedIds.has(record.runId)) {
          for (const id of record.sessions ?? []) protectedSessions.add(id);
        }
      }
      for (const item of affected) {
        for (const delegate of Object.values(item.rec.memo)) {
          if (isObj(delegate) && delegate.reusedSession === true && typeof delegate.sessionId === 'string') protectedSessions.add(delegate.sessionId);
        }
        const scope = scheduledWorkerScope(item.rec);
        if (scope?.reuse) {
          const slots = this.triggerStateOf(ws)[scope.workflowName]?.workerSessions;
          for (const previous of Object.values(slots ?? {})) protectedSessions.add(previous.sessionId);
        }
      }
    }
    const resources = affected.flatMap(item => [...item.children].map(child => () => child.close()));
    const inFlight: InFlightDelegate[] = [...live.inFlight];
    for (const l of this.live.values()) {
      if (this.isDescendant(l, runId)) {
        for (const s of l.rec.sessions ?? []) sessions.add(s);
        inFlight.push(...l.inFlight);
      }
    }
    this.finishStopped(live, 'cancelled', reason?.trim() ? `已取消：${reason.trim()}` : '已取消');
    // 收回在途派活：先试撤销未出队的（含 delegateTask 在途、撤销回调尚未登记的一—
    // 那些先记 cancelRequested，回调晚登记时立即消费）；撤不掉的按 closeSessions 登记迟到补偿
    const revokedDelegates: string[] = [];
    const lateDelegates: string[] = [];
    for (const entry of inFlight) {
      entry.cancelRequested = true;
      if (entry.cancel?.()) {
        entry.cancelled = true;
        revokedDelegates.push(entry.creationKey);
      } else {
        if (opts.closeSessions) {
          entry.lateCloseSessions = true;
          entry.lateCloseInitiatedBy = opts.initiatedBy;
        }
        lateDelegates.push(entry.creationKey);
      }
    }
    const released = await Promise.allSettled(resources.map(release => release()));
    const cleanupErrors = released.filter(result => result.status === 'rejected').map(result => String(result.reason));
    if (!opts.closeSessions) {
      return {
        runId,
        status: 'cancelled',
        ...(cleanupErrors.length ? { cleanupErrors } : {}),
        ...(revokedDelegates.length ? { revokedDelegates } : {}),
        ...(lateDelegates.length
          ? { note: `派出的 ${sessions.size} 个会话未关闭（取消时传 closeSessions 可一并关闭）；${lateDelegates.length} 个在途派活无法撤销、保留会话` }
          : sessions.size
            ? { note: `派出的 ${sessions.size} 个会话未关闭（取消时传 closeSessions 可一并关闭）` }
            : {}),
        ...(lateDelegates.length ? { lateDelegates } : {})
      };
    }
    const closed: string[] = [];
    const preservedSessions: string[] = [];
    const failed: Array<{ sessionId: string; error: string }> = [];
    for (const sessionId of sessions) {
      if (protectedSessions.has(sessionId)) { preservedSessions.push(sessionId); continue; }
      try {
        await this.deleteSession(ws, sessionId, opts.initiatedBy);
        closed.push(sessionId);
      } catch (err) {
        failed.push({ sessionId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return {
      runId,
      status: 'cancelled',
      ...(cleanupErrors.length ? { cleanupErrors } : {}),
      closed,
      ...(preservedSessions.length ? { preservedSessions } : {}),
      ...(failed.length ? { failed } : {}),
      ...(revokedDelegates.length ? { revokedDelegates } : {}),
      ...(lateDelegates.length
        ? {
            lateDelegates,
            note: `${lateDelegates.length} 个派活正在创建、无法撤销：创建完成后会自动补关其会话并记录在 run 日志`
          }
          : {})
    };
  }

  private isDescendant(l: LiveRun, ancestorId: string): boolean {
    let p = l.rec.parentRunId;
    for (let i = 0; p && i <= WORKFLOW_LIMITS.maxDepth; i++) {
      if (p === ancestorId) return true;
      p = this.live.get(p)?.rec.parentRunId;
    }
    return false;
  }

  /** workflow.reply answers a scheduler decision node. */
  reply(ws: string, runId: string, askId: string, answer: unknown): Record<string, unknown> {
    const live = this.requireLive(ws, runId);
    const pa = live.rec.pendingAsk;
    if (!pa || pa.askId !== askId) throw new WorkflowError(`run ${runId} 没有待答问题 ${askId}（可能已答复或脚本已续跑换了问题）`);
    if (pa.to === 'human') throw new WorkflowError('这是问用户的问题：用 workflow.askHuman 弹卡给用户，不要替用户答');
    this.resolveAsk(live, answer);
    return { runId, askId, ok: true };
  }

  /** workflow.askHuman 第一步：取待答的问人问题 */
  pendingHumanAsk(ws: string, runId: string): { name: string; ask: NonNullable<WorkflowRunRecord['pendingAsk']> } {
    const live = this.requireLive(ws, runId);
    const pa = live.rec.pendingAsk;
    if (!pa) throw new WorkflowError(`run ${runId} 当前没有待答问题`);
    if (pa.to !== 'human') throw new WorkflowError('这个问题是问你的：自己判断后用 workflow.reply 答复');
    return { name: live.rec.name, ask: pa };
  }

  /** workflow.askHuman 第二步：用户作答原样回写（调度不经手） */
  answerHuman(ws: string, runId: string, askId: string, answer: unknown): void {
    const live = this.requireLive(ws, runId);
    if (live.rec.pendingAsk?.askId !== askId || live.rec.pendingAsk.to !== 'human') {
      throw new WorkflowError('用户审批已变化，请重新 workflow.get');
    }
    this.resolveAsk(live, answer);
  }

  /** 事件泵旁听点（策略判定之前）：命中的 waitFor 立即返回 */
  onEvent(ws: string, view: PolicyEventView & { detail?: string }): void {
    for (const live of this.live.values()) {
      if (live.rec.workspaceId !== ws || !live.waiters.size) continue;
      for (const w of [...live.waiters]) {
        if (matchWaitEvent(w.match, view) && (!w.accept || w.accept(view))) w.resolve({ ...view, ts: this.now() });
      }
    }
    this.checkEventTriggers(ws, view);
  }

  /** Restore trusted top-level graphs and leave linked child graphs to their parent. */
  resumeAll(): void {
    if (this.admission.signal.aborted) return;
    const now = this.now();
    for (const ws of this.deps.workspaceIds()) {
      const root = this.deps.workspaceRoot(ws);
      if (!root) continue;
      const active = this.records(ws, root).filter((r) => isWorkflowRunActive(r.status) && !this.live.has(r.runId));
      const byId = new Map(active.map((r) => [r.runId, r]));
      for (const rec of active) {
        if (rec.parentRunId) {
          const parentRec = byId.get(rec.parentRunId);
          if (!parentRec) {
            this.markInterrupted(root, rec, '父工作流已结束', false);
          } else {
            const claimed = Object.values(parentRec.memo).some(
              (m) => isObj(m) && (m as Record<string, unknown>)[CALL_MEMO_CHILD] === rec.runId
            );
            if (!claimed) {
              this.markInterrupted(root, rec, '父工作流续跑未接上该子任务（记账缺失），已标记中断', false);
            }
          }
          continue;
        }
        if (!rec.graph) continue;
        if (this.deps.trustState(ws, rec.name, rec.fingerprint) !== 'trusted') {
          this.markInterrupted(root, rec, '运行绑定的工作流版本已撤销信任，未续跑', true);
          continue;
        }
        this.excludeDowntime(rec, now);
        rec.resumes += 1;
        appendWorkflowLog(rec, now, `应用重启，第 ${rec.resumes} 次续跑`);
        try { this.launchGraph(root, rec, rec.graph.definition); }
        catch (err) { console.error('[workflow] 图运行恢复失败', rec.runId, err); }
      }
      this.pruneRuns(ws, root);
    }
    this.checkTriggers();
  }

  // ------------------------------------------------------------------
  // 触发（frontmatter schedule / on）
  // ------------------------------------------------------------------

  /** 定时巡检：刷新各工作区声明了触发的工作流，到点的起 run（漏跑最多补一次） */
  checkTriggers(): void {
    const now = this.now();
    for (const [id, exp] of this.owned) if (exp <= now) this.owned.delete(id);
    for (const ws of this.deps.workspaceIds()) {
      const root = this.deps.workspaceRoot(ws);
      if (!root) continue;
      const defs = listWorkflows(root).filter((w) => w.def && (w.def.schedule || w.def.on));
      this.triggerDefs.set(ws, defs);
      for (const wf of defs) {
        const schedule = wf.def?.schedule;
        if (!schedule) continue;
        const st = this.triggerEntry(ws, wf.name);
        if (st.disabled) continue;
        const trust = this.deps.trustState(ws, wf.name, wf.fingerprint);
        if (trust !== 'trusted') {
          if (trust === 'changed') this.reportBlocked(ws, wf, 'schedule');
          continue;
        }
        if (st.anchorFingerprint !== wf.fingerprint) {
          st.anchorAt = now;
          st.anchorFingerprint = wf.fingerprint;
          this.saveTriggerState(ws);
          continue;
        }
        const due = this.nextDue(schedule, Math.max(st.lastFiredAt ?? 0, st.anchorAt ?? now));
        if (now < due) continue;
        st.lastFiredAt = now;
        this.fireTrigger(ws, wf, 'schedule', {});
      }
    }
  }

  private checkEventTriggers(ws: string, view: PolicyEventView): void {
    if (String(view.kind).toLowerCase() === 'workflow') return;
    let defs = this.triggerDefs.get(ws);
    if (!defs) {
      const root = this.deps.workspaceRoot(ws);
      if (!root) return;
      defs = listWorkflows(root).filter((w) => w.def && (w.def.schedule || w.def.on));
      this.triggerDefs.set(ws, defs);
    }
    const candidates = defs.filter((w) => w.def?.on && matchWaitEvent(w.def.on, view));
    if (!candidates.length || this.isOwnedEvent(view)) return;
    const now = this.now();
    for (const wf of candidates) {
      if (this.triggerStateOf(ws)[wf.name]?.disabled) continue;
      const trust = this.deps.trustState(ws, wf.name, wf.fingerprint);
      if (trust !== 'trusted') {
        if (trust === 'changed') this.reportBlocked(ws, wf, 'event');
        continue;
      }
      const st = this.triggerEntry(ws, wf.name);
      if (st.lastEventAt !== undefined && now - st.lastEventAt < (wf.def?.cooldownMin ?? WORKFLOW_LIMITS.defaultCooldownMin) * 60_000) {
        continue;
      }
      st.lastEventAt = now;
      this.fireTrigger(ws, wf, 'event', { event: view });
    }
  }

  /** 事件来自工作流自己派出的会话/任务 → 不触发（防连锁） */
  private isOwnedEvent(view: PolicyEventView): boolean {
    const ids = [view.sessionId].filter((x): x is string => typeof x === 'string' && !!x);
    if (!ids.length) return false;
    const now = this.now();
    if (ids.some((id) => (this.owned.get(id) ?? 0) > now)) return true;
    for (const l of this.live.values()) {
      if (ids.some((id) => l.rec.sessions?.includes(id) || l.rec.tasks?.includes(id))) return true;
    }
    return false;
  }

  private fireTrigger(ws: string, wf: LoadedWorkflow, kind: 'schedule' | 'event', args: Record<string, unknown>): void {
    const st = this.triggerEntry(ws, wf.name);
    const skip = (reason: string): void => {
      st.lastSkip = { at: this.now(), reason };
      this.saveTriggerState(ws);
    };
    const tops = [...this.live.values()].filter((l) => l.rec.workspaceId === ws && !l.rec.parentRunId);
    if (tops.some((l) => l.rec.name === wf.name && l.rec.trigger && l.rec.trigger !== 'manual')
      || [...this.pendingStarts].some(p => p.ws === ws && p.name === wf.name && p.trigger !== 'manual')) {
      skip('上一次触发起的 run 仍在运行');
      return;
    }
    if (tops.length >= WORKFLOW_LIMITS.maxActiveRuns) {
      skip(`工作区已有 ${tops.length} 个工作流在运行（上限 ${WORKFLOW_LIMITS.maxActiveRuns}）`);
      return;
    }
    this.saveTriggerState(ws);
    this.startRun(ws, wf.name, args, { trigger: kind }).catch((err: unknown) =>
      skip(err instanceof Error ? err.message : String(err))
    );
  }

  /** 信任过旧版本、当前内容未确认：跳过并唤醒调度（每个指纹只报一次） */
  private reportBlocked(ws: string, wf: LoadedWorkflow, kind: 'schedule' | 'event'): void {
    const st = this.triggerEntry(ws, wf.name);
    if (st.blockedFingerprint === wf.fingerprint) return;
    st.blockedFingerprint = wf.fingerprint;
    st.lastSkip = { at: this.now(), reason: '内容已修改、尚未确认' };
    this.saveTriggerState(ws);
    try {
      this.deps.emit(ws, {
        runId: `trigger-${wf.name}`,
        name: wf.name,
        trigger: 'trigger_blocked',
        detail: `工作流 ${wf.name} 的${kind === 'schedule' ? '定时' : '事件'}触发被跳过：内容已修改、尚未确认。请用户在工作流面板点「信任」，或手动运行一次确认`
      });
    } catch (err) {
      console.error('[workflow] trigger_blocked 事件发送失败（忽略）', err);
    }
  }

  private nextDue(schedule: TaskSchedule, fromMs: number): number {
    return this.deps.nextScheduleAt ? this.deps.nextScheduleAt(schedule, fromMs) : getNextRunAt(schedule, new Date(fromMs));
  }

  private triggerStateOf(ws: string): WorkflowTriggerState {
    let s = this.triggerStates.get(ws);
    if (!s) {
      const root = this.deps.workspaceRoot(ws);
      s = root ? readTriggerState(root) : {};
      this.triggerStates.set(ws, s);
    }
    return s;
  }

  private triggerEntry(ws: string, name: string): WorkflowTriggerEntry {
    const s = this.triggerStateOf(ws);
    return (s[name] ??= {});
  }

  private saveTriggerState(ws: string, required = false): void {
    const root = this.deps.workspaceRoot(ws);
    if (!root) return;
    try {
      writeTriggerState(root, this.triggerStateOf(ws));
    } catch (err) {
      if (required) throw new WorkflowError(t('定时会话状态保存失败，未清空运行历史。'));
      console.error('[workflow] 触发状态落盘失败', err);
    }
    this.deps.onChange?.(ws);
  }

  private mergeScheduledWorkerSessions(ws: string, tops: readonly WorkflowRunRecord[], records: readonly WorkflowRunRecord[]): boolean {
    const byId = new Map(records.map(rec => [rec.runId, rec]));
    let changed = false;
    for (const top of tops) {
      if (top.workspaceId !== ws) continue;
      const trigger = this.triggerEntry(ws, top.name);
      visitScheduledWorkerSessions(top, byId, (key, session) => {
        const slots = trigger.workerSessions ??= {};
        if ((slots[key]?.finishedAt ?? -1) >= session.finishedAt) return;
        slots[key] = session;
        changed = true;
      });
      if (trigger.workerSessions && Object.keys(trigger.workerSessions).length > MAX_SCHEDULED_WORKER_SESSIONS) {
        trigger.workerSessions = Object.fromEntries(Object.entries(trigger.workerSessions)
          .sort((a, b) => b[1].finishedAt - a[1].finishedAt).slice(0, MAX_SCHEDULED_WORKER_SESSIONS));
      }
    }
    return changed;
  }

  private scheduledWorkerReuse(live: LiveRun, node: WorkflowGraphNode, snapshot: WorkflowGraphSnapshot, attemptId: string): string | undefined {
    const scope = scheduledWorkerScope(live.rec);
    if (!scope?.reuse) return;
    let top = live;
    while (top.rec.parentRunId) {
      const parent = this.live.get(top.rec.parentRunId);
      if (!parent) break;
      top = parent;
    }
    const ws = live.rec.workspaceId;
    if (!top.scheduledWorkersReconciled) {
      const records = this.records(ws, live.root);
      const prior = records.filter(rec => rec.runId !== top.rec.runId && rec.name === scope.workflowName && hasCompletedScheduledWorkers(rec));
      if (this.mergeScheduledWorkerSessions(ws, prior, records)) this.saveTriggerState(ws);
      top.scheduledWorkersReconciled = true;
    }
    const { key, signature } = scheduledWorkerSlot(scope.callPath, node, snapshot, attemptId);
    const previous = this.triggerStateOf(ws)[scope.workflowName]?.workerSessions?.[key];
    if (!previous) return;
    if (previous.finishedAt > top.rec.startedAt) {
      throw new WorkflowError(t('该定时节点已有更新运行的会话。请从工作流总览启动新运行。'));
    }
    if (previous.signature !== signature) {
      throw new WorkflowError(t('定时节点的角色、隔离或 Worker 路由已变化。请恢复原配置，或在定时设置中选择每次新建会话。'));
    }
    if ([...this.live.values()].some(run =>
        [...run.inFlight].some(delegate => delegate.reuseSessionId === previous.sessionId) ||
        Object.values(run.rec.graph?.nodes ?? {}).some(state => {
          if (state.status !== 'running' && state.status !== 'waiting-input') return false;
          const attempt = state.attempts.at(-1);
          return attempt?.sessionId === previous.sessionId || attempt?.sessionIds?.includes(previous.sessionId);
        }))) {
      throw new WorkflowError(t('上次的定时会话仍被其他工作流尝试占用。请等待该尝试结束后重试。'));
    }
    return previous.sessionId;
  }

  private pruneRuns(ws: string, root: string): void {
    try {
      const ids = selectWorkflowRunsToPrune(listRunRecords(root), this.now());
      for (const id of ids) if (!this.live.has(id)) {
        deleteRunRecord(root, id);
        this.failedWrites.delete(id);
      }
      if (ids.length) this.deps.onChange?.(ws);
    } catch (err) {
      console.error('[workflow] 清理 run 记录失败（忽略）', err);
    }
  }

  // ------------------------------------------------------------------
  // 生命周期
  // ------------------------------------------------------------------

  private registerLive(root: string, rec: WorkflowRunRecord): LiveRun {
    if (this.admission.signal.aborted) throw new WorkflowError('工作流运行时已关闭');
    let resolveSettled!: (r: WorkflowRunRecord) => void;
    const settled = new Promise<WorkflowRunRecord>((r) => {
      resolveSettled = r;
    });
    const live: LiveRun = {
      controller: new AbortController(),
      rec,
      root,
      waiters: new Set(),
      children: new Set(),
      inFlight: new Set(),
      graphStoppedDelegates: new Set(),
      stopped: false,
      settled,
      resolveSettled
    };
    rec.status = rec.pendingAsk ? 'waiting' : 'running';
    this.live.set(rec.runId, live);
    return live;
  }

  private launchGraph(root: string, rec: WorkflowRunRecord, definition: WorkflowGraphDefinition, start = true): LiveRun {
    const workspaceId = rec.workspaceId;
    const live = this.registerLive(root, rec);
    let engine: WorkflowGraphEngine;
    try {
      engine = new WorkflowGraphEngine(definition, {
        runId: rec.runId,
        input: rec.args,
        initialSnapshot: rec.graph,
        now: () => this.now(),
        persist: async snapshot => {
          if (live.stopped) throw new WorkflowError('图运行已经停止');
          rec.graph = snapshot;
          rec.updatedAt = this.now();
          rec.status = rec.pendingAsk || ['paused', 'blocked', 'waiting-input'].includes(snapshot.status) ? 'waiting' : 'running';
          if (!this.persist(live)) throw new WorkflowError(rec.error!);
        },
        executeAgent: async (node, context) => {
          context.signal.throwIfAborted();
          const key = `graph:delegate:${context.creationKey}`;
          const snapshot = engine.snapshot;
          const workerOutputProtocol = rec.workerOutputProtocol;
          const reuseScheduledSessions = workerOutputProtocol === 'explicit-v1' && scheduledWorkerScope(rec)?.reuse === true;
          const task = graphWorkerTask(snapshot.definition, node, context,
            workerOutputProtocol ? { summary: id => workerOutputSummary(rec, id) } : undefined);
          const result = await this.dispatchWorker(live, {
            name: node.name, task, isolate: node.isolate!, graphId: snapshot.definition.id,
            nodeId: node.id, attemptId: context.attemptId, roleId: node.roleId, routing: workflowGraphWorkerRouting(snapshot, node),
            workerOutputProtocol, ...(reuseScheduledSessions ? { reuseScheduledSessions } : {})
          }, key, context.signal, reuseScheduledSessions
            ? () => this.scheduledWorkerReuse(live, node, snapshot, context.attemptId) : undefined);
          const sessionId = result.sessionId;
          if (!sessionId) throw new WorkflowError('派活未返回关联会话');
          if (context.signal.aborted) {
            if (live.graphStoppedDelegates.has(key)) await this.deps.stopGraphWorker?.(workspaceId, sessionId);
            context.signal.throwIfAborted();
          }
          await context.associateSession(sessionId);
          if (workerOutputProtocol === 'explicit-v1') {
            const creationKey = workflowDelegateTaskId(rec.runId, key);
            try {
              await this.waitForExplicitWorkerCompletion(live, context, sessionId);
              context.signal.throwIfAborted();
              const accepted = storedWorkerOutput(rec, creationKey);
              if (accepted?.sessionId !== sessionId) throw new WorkflowError('Worker 已结束，但未提交产物');
              return accepted.output;
            } finally {
              if (!this.admission.signal.aborted) this.cancelWorkerContinuations(live, creationKey, '工作流 Worker 尝试已结束');
            }
          }
          const phase = this.deps.sessionPhase?.(workspaceId, sessionId);
          if (phase === 'error') throw new WorkflowError('Worker 报告执行失败');
          const structured = this.deps.sessionHasStructuredReplies?.(workspaceId, sessionId) ?? false;
          const alreadySettled = structured && phase !== 'needs_you' ? this.deps.sessionResult?.(workspaceId, sessionId) : null;
          if (phase !== 'done' && !alreadySettled) {
            const done = await this.waitForEvent(live,
              { kind: structured ? ['phase', 'turn_end', 'turn_error'] : 'phase', sessionId }, {},
              `graph:wait:${context.creationKey}`, context.signal,
              event => event.kind === 'turn_error' ||
                (event.kind === 'turn_end' && this.deps.sessionPhase?.(workspaceId, sessionId) !== 'needs_you') ||
                (event.kind === 'phase' && (event.trigger === 'done' || event.trigger === 'error'))) as PolicyEventView;
            if (done.trigger === 'error' || done.kind === 'turn_error') throw new WorkflowError('Worker 报告执行失败');
          }
          const reply = alreadySettled ?? (this.deps.waitForSessionResult
            ? await this.deps.waitForSessionResult(workspaceId, sessionId, context.signal)
            : this.deps.sessionResult?.(workspaceId, sessionId));
          if (!reply?.text.trim()) throw new WorkflowError('Worker 已结束，但没有可交付的回复');
          return graphAgentOutput(reply, sessionId);
        },
        ask: async (node, context) => {
          const key = workflowApprovalAskKey(context.creationKey);
          const savedOptions = rec.pendingAsk?.key === key ? rec.pendingAsk.options : undefined;
          const savedDecisions = new Set(savedOptions?.map(workflowApprovalBoolean));
          const decisions = savedOptions?.length === 2 && savedDecisions.has(true) && savedDecisions.has(false)
            ? savedOptions : [t('批准'), t('拒绝')];
          const startedAt = engine.snapshot.nodes[node.id]?.attempts.at(-1)?.startedAt;
          const deadline = startedAt !== undefined && node.config?.expiresAfterMs ? startedAt + node.config.expiresAfterMs : undefined;
          const answer = await this.askForDecision(live, node.config?.question, { to: 'human', options: decisions }, key, context.signal, deadline);
          const approved = workflowApprovalBoolean(answer);
          if (approved === undefined) throw new WorkflowError(t('请选择批准或拒绝'));
          return approved;
        },
        executeOperation: (node, context) => this.accept(() => this.executeGraphOperation(live, node, context)),
        onNodeSucceeded: async (node, state) => {
          const attempt = state.attempts.at(-1);
          const sessionId = attempt?.sessionIds?.at(-1) ?? attempt?.sessionId;
          if (!attempt || !sessionId || !this.deps.onWorkerDelivered) return;
          const creationKey = node.type === 'repeat' ? `${attempt.creationKey}:iteration:${Array.isArray(state.output) ? state.output.length : 0}` : attempt.creationKey;
          const accepted = storedWorkerOutput(rec, workflowDelegateTaskId(rec.runId, `graph:delegate:${creationKey}`));
          await this.deps.onWorkerDelivered({ workspaceId, runId: rec.runId, nodeId: node.id,
            attemptId: attempt.id, sessionId, ...(accepted?.summary ? { summary: accepted.summary } : {}) });
        },
        expand: async (node, context) => graphExpansion(engine.snapshot.definition, node, context),
        cancelAgent: async (node, context) => {
          if (node.type === 'command') {
            await Promise.all([...live.children].filter(child => child.graphStep === context.creationKey).map(child => child.close()));
            return;
          }
          if (node.type === 'workflow' && !live.graphCancelling) {
            const child = rec.memo[`graph:workflow:${context.creationKey}`];
            if (isObj(child) && typeof child[CALL_MEMO_CHILD] === 'string' && this.live.has(child[CALL_MEMO_CHILD])) {
              await this.cancel(workspaceId, child[CALL_MEMO_CHILD], '上游图节点已停止');
            }
            return;
          }
          if (node.type !== 'agent' && node.type !== 'repeat') return;
          const key = `graph:delegate:${context.creationKey}`;
          live.graphStoppedDelegates.add(key);
          const pending = [...live.inFlight].find(item => item.key === key);
          if (pending) {
            pending.cancelRequested = true;
            pending.cancelled = pending.cancel?.() === true;
          }
          const prior = rec.memo[key];
          if (isObj(prior) && typeof prior.sessionId === 'string') {
            if (!this.deps.stopGraphWorker) throw new WorkflowError('Worker 停止接口未就绪');
            const continuation = rec.memo[workerContinuationKey(workflowDelegateTaskId(rec.runId, key))] as StoredWorkerContinuation | undefined;
            await this.deps.stopGraphWorker(workspaceId, prior.sessionId, continuation?.assistantMessageId);
          }
        }
      });
    } catch (error) {
      this.live.delete(rec.runId);
      throw error;
    }
    live.graphEngine = engine;
    rec.graph = engine.snapshot;
    if (!this.persist(live)) throw new WorkflowError(rec.error!);
    if (start) this.driveGraph(live);
    return live;
  }

  private async waitForExplicitWorkerCompletion(live: LiveRun, context: WorkflowGraphExecutionContext, sessionId: string): Promise<void> {
    const ws = live.rec.workspaceId;
    const workerExecutionStatus = this.deps.workerExecutionStatus;
    if (!workerExecutionStatus) throw new WorkflowError('宿主未提供 Worker 执行结束证明');
    const creationKey = workflowDelegateTaskId(live.rec.runId, `graph:delegate:${context.creationKey}`);
    const phase = () => this.deps.sessionPhase?.(ws, sessionId);
    const assistantMessageId = () => storedWorkerOutput(live.rec, creationKey)?.assistantMessageId;
    let parked = false;
    const probe = (): (PolicyEventView & { detail?: string }) | undefined => {
      try {
        const currentPhase = phase();
        const submittedMessageId = assistantMessageId();
        const continuation = live.rec.memo[workerContinuationKey(creationKey)] as StoredWorkerContinuation | undefined;
        const messageId = submittedMessageId ?? continuation?.assistantMessageId;
        const observed = workerExecutionStatus(ws, sessionId, messageId, continuation?.resumedAt);
        if (observed?.status === 'failed' || (!messageId && currentPhase === 'error')) {
          return { kind: 'turn_error', sessionId, detail: observed?.error };
        }
        if (!storedWorkerOutput(live.rec, creationKey) && continuation) {
          const states = continuation.waitIds.map(id => ({ id, state: this.deps.workerWaitState?.(ws, sessionId, id) }));
          // A consumed receipt can arrive inside send(), just before its actual
          // assistant identity is durably admitted by resumeWorkerWait().
          const waiting = states.some(({ state }) => state && state !== 'cancelled' && state !== 'consumed') ||
            states.some(({ id, state }) => state === 'consumed' && !continuation.resumedWaitIds?.includes(id));
          if (waiting) {
            if (!parked && observed?.status === 'completed') {
              parked = true;
              appendWorkflowLog(live.rec, this.now(), `节点 ${context.nodeId} 保留当前尝试：Worker 回合结束，等待已登记的续接`);
              void live.graphEngine?.recordWorkerWaiting(context.nodeId).catch(error =>
                console.error('[workflow] could not save Worker waiting state', context.nodeId, error));
            }
            return undefined;
          }
          parked = false;
        }
        if (observed?.status === 'completed' && (messageId || currentPhase !== 'needs_you')) return { kind: 'turn_end', sessionId };
      } catch (error) {
        return { kind: 'turn_error', sessionId, detail: error instanceof Error ? error.message : String(error) };
      }
      return undefined;
    };
    const done = await this.waitForEvent(live, { kind: ['phase', 'turn_end', 'turn_error'], sessionId }, {},
      `graph:worker-finish:${context.creationKey}`, context.signal,
      event => {
        const failed = event.kind === 'turn_error' || (event.kind === 'phase' && event.trigger === 'error');
        if (failed) return !assistantMessageId() || probe()?.kind === 'turn_error';
        return (event.kind === 'turn_end' || event.trigger === 'done') && probe()?.kind === 'turn_end';
      }, undefined, probe) as PolicyEventView & { detail?: string };
    if (done.kind === 'turn_error' || done.trigger === 'error') throw new WorkflowError(done.detail || 'Worker 报告执行失败');
  }

  private async executeGraphOperation(live: LiveRun, node: WorkflowGraphNode, context: WorkflowGraphExecutionContext): Promise<unknown> {
    const { signal, creationKey } = context;
    signal.throwIfAborted();
    const config = node.config ?? {};
    const key = `graph:${node.type}:${creationKey}`;
    switch (node.type) {
      case 'command':
        return this.runGraphSideEffect(live, key, signal, () =>
          this.spawnCommand(live, config.command!, config.args ?? [], config, creationKey, signal));
      case 'tool':
        return this.runGraphSideEffect(live, key, signal, () => this.invokeTool(live, config.tool, config.params, signal));
      case 'read':
        return this.readWorkspaceFile(live, config.path);
      case 'glob':
        return this.matchWorkspaceFiles(live, config.pattern);
      case 'wait': {
        const startedAt = live.rec.graph?.nodes[node.id]?.attempts.at(-1)?.startedAt;
        const deadline = startedAt !== undefined && config.timeoutMs !== undefined
          ? startedAt + Math.min(config.timeoutMs, WORKFLOW_LIMITS.waitMaxTimeoutMs) : undefined;
        return this.waitForEvent(live, config.match, config, key, signal, undefined, deadline);
      }
      case 'workflow':
        return this.callChildGraph(live, node.id, config.workflow!, config.params ?? {}, key, signal);
      case 'decision':
        return this.askForDecision(live, config.question, { to: 'scheduler', options: config.options, multi: config.multi }, key, signal);
      default:
        throw new WorkflowError(`不支持的工作流操作节点 ${node.type}`);
    }
  }

  private async runGraphSideEffect(live: LiveRun, key: string, signal: AbortSignal, perform: () => Promise<unknown>): Promise<unknown> {
    const existing = live.rec.memo[key];
    if (isObj(existing) && existing.state === GRAPH_OPERATION_COMPLETED) return existing.result ?? null;
    if (isObj(existing) && existing.state === GRAPH_OPERATION_STARTED) {
      throw new WorkflowError('上次执行在记录结果前中断，请确认外部操作的实际结果后再重试节点');
    }
    live.rec.memo[key] = { state: GRAPH_OPERATION_STARTED };
    if (!this.persist(live)) throw new WorkflowError(live.rec.error);
    signal.throwIfAborted();
    const result = await perform();
    signal.throwIfAborted();
    if (live.stopped) throw new WorkflowError('run 已结束');
    live.rec.memo[key] = { state: GRAPH_OPERATION_COMPLETED, result };
    if (!this.persist(live)) throw new WorkflowError(live.rec.error);
    return result;
  }

  private driveGraph(live: LiveRun): void {
    if (live.stopped || live.graphWatch || !live.graphEngine) return;
    const watch = live.graphEngine.run();
    live.graphWatch = watch;
    void watch.then(snapshot => {
      if (live.stopped || live.graphCancelling) return;
      if (snapshot.status === 'succeeded') {
        const output = Object.fromEntries(Object.values(snapshot.nodes)
          .filter(node => node.status === 'succeeded' && node.output !== undefined).map(node => [node.id, node.output]));
        this.finishGraph(live, { ok: true, result: output });
      } else if (snapshot.status === 'failed') {
        this.finishGraph(live, { ok: false, error: '部分工作流节点未交付，请查看运行图' });
      } else if (snapshot.status === 'cancelled') {
        this.finishStopped(live, 'cancelled', '运行已取消');
      }
    }, error => {
      if (!live.stopped) this.finishStopped(live, 'failed', error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (live.graphWatch === watch) live.graphWatch = undefined;
    });
  }

  async graphControl(ws: string, runId: string, action: unknown, rawOptions: unknown): Promise<void> {
    if (!['pause', 'resume', 'retry', 'cancel'].includes(String(action))) throw new WorkflowError('不支持的图运行操作');
    if (action === 'cancel') {
      if (!this.requireLive(ws, runId).graphEngine) throw new WorkflowError('找不到正在运行的工作流图');
      await this.cancel(ws, runId, t('用户取消运行'), { initiatedBy: 'human', closeSessions: false });
      return;
    }
    const root = this.root(ws);
    const options = isObj(rawOptions) ? rawOptions as WorkflowGraphActionOptions : {};
    let live = this.live.get(runId);
    let restored = false;
    if (!live && action === 'retry') {
      const rec = this.runRecord(ws, runId, true);
      if (rec?.workspaceId !== ws || rec.status !== 'failed' || rec.graph?.status !== 'failed') throw new WorkflowError('找不到可重试的图运行');
      if (this.deps.trustState(ws, rec.name, rec.fingerprint) !== 'trusted') throw new WorkflowError('运行版本已不受信任');
      const liveCount = [...this.live.values()].filter(item => item.rec.workspaceId === ws && !item.rec.parentRunId).length;
      if (liveCount + [...this.pendingStarts].filter(item => item.ws === ws).length >= WORKFLOW_LIMITS.maxActiveRuns) {
        throw new WorkflowError('已达到工作区同时运行的工作流上限');
      }
      if (typeof options.nodeId !== 'string' || options.revision !== rec.graph.revision) {
        throw new WorkflowError('运行已变化，或节点不可重试');
      }
      const retryError = workflowGraphRetryBlocker(rec.graph, options.nodeId);
      if (retryError) throw new WorkflowGraphError(retryError);
      delete rec.endedAt;
      delete rec.error;
      live = this.launchGraph(root, rec, rec.graph.definition, false);
      restored = true;
    }
    if (live?.rec.workspaceId !== ws || !live.graphEngine || live.graphCancelling) throw new WorkflowError('图运行已结束或不属于当前工作区');
    if (live.graphRevisionBusy) throw new WorkflowError('另一个图运行操作正在提交');
    live.graphRevisionBusy = true;
    const engine = live.graphEngine;
    try {
      switch (action) {
        case 'pause': await engine.pause(); break;
        case 'resume': await engine.resume(); break;
        case 'retry':
          if (typeof options.nodeId !== 'string' || options.revision !== engine.snapshot.revision) throw new WorkflowError('运行已变化，请刷新后重试');
          await engine.retry(options.nodeId);
          break;
      }
      if (action === 'resume' || action === 'retry') {
        const watched = live;
        if (!watched.graphWatch) this.driveGraph(watched);
        else void watched.graphWatch.then(() => {}, () => {}).then(() => {
          if (['running', 'waiting-input'].includes(engine.snapshot.status)) this.driveGraph(watched);
        });
      }
    } catch (error) {
      if (restored && !live.stopped) this.finishStopped(live, 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      live.graphRevisionBusy = false;
    }
  }

  private finishGraph(live: LiveRun, o: { ok: true; result: unknown } | { ok: false; error: string }): void {
    if (live.stopped) return;
    const rec = live.rec;
    if (o.ok) {
      rec.result = clipJson(o.result, WORKFLOW_LIMITS.resultMaxChars);
      this.settle(live, 'completed');
      if (!rec.parentRunId && !live.persistenceFailed) {
        this.emit(live, 'completed', `已完成${o.result == null ? '' : `：${stableStringify(o.result).slice(0, 160)}`}`);
      }
    } else {
      rec.error = o.error;
      this.settle(live, 'failed');
      if (!rec.parentRunId && !live.persistenceFailed) this.emit(live, 'failed', `失败：${o.error}`);
    }
  }

  private settle(live: LiveRun, status: WorkflowRunRecord['status']): void {
    const now = this.now();
    const rec = live.rec;
    live.stopped = true;
    live.graphEngine?.detach();
    live.controller.abort();
    for (const w of live.waiters) w.cancel();
    live.waiters.clear();
    // 统一收回自有子进程（取消、超限或运行故障，正常完成时集合为空）。
    // 只杀本次创建且身份仍有效的进程树（exitCode/signalCode 判活），不全局按名杀。
    for (const c of live.children) c.killTree(`run ${status}`);
    live.children.clear();
    live.ask?.cancel(); live.ask = undefined;
    if (rec.humanWaitSince !== undefined) {
      rec.humanWaitMs += Math.max(0, now - rec.humanWaitSince);
      delete rec.humanWaitSince;
    }
    delete rec.pendingAsk;
    delete rec.waiting;
    rec.status = status;
    rec.endedAt = now;
    rec.updatedAt = now;
    appendWorkflowLog(rec, now, rec.error ? `${status}：${rec.error}` : status);
    if (this.persist(live) && hasCompletedScheduledWorkers(rec)) {
      const records = rec.graph?.definition.nodes.some(node => node.type === 'workflow') ? this.records(rec.workspaceId, live.root) : [rec];
      if (this.mergeScheduledWorkerSessions(rec.workspaceId, [rec], records)) this.saveTriggerState(rec.workspaceId);
    }
    this.live.delete(rec.runId);
    if (!rec.parentRunId) this.pruneRuns(rec.workspaceId, live.root);
    live.resolveSettled(rec);
  }

  /** 取消或超限时先收口子流程，再收口父流程。 */
  private finishStopped(live: LiveRun, status: 'cancelled' | 'failed', error: string): void {
    for (const child of [...this.live.values()]) {
      if (child.rec.parentRunId === live.rec.runId) this.finishStopped(child, status, `父工作流${status === 'cancelled' ? '已取消' : '失败'}`);
    }
    live.rec.error = error;
    this.settle(live, status);
    if (status === 'failed' && !live.rec.parentRunId) this.emit(live, 'failed', `失败：${error}`);
  }

  private markInterrupted(root: string, rec: WorkflowRunRecord, why: string, notify: boolean): void {
    const now = this.now();
    rec.status = 'interrupted';
    rec.error = why;
    rec.endedAt = now;
    rec.updatedAt = now;
    delete rec.pendingAsk;
    delete rec.waiting;
    appendWorkflowLog(rec, now, `interrupted：${why}`);
    try { writeRunRecord(root, rec); }
    catch (err) {
      rec.status = 'failed';
      rec.error = `运行记录保存失败，未续跑：${err instanceof Error ? err.message : String(err)}`;
      this.failedWrites.set(rec.runId, rec);
      this.persistFailure(root, rec);
    }
    this.deps.onChange?.(rec.workspaceId);
    if (notify) {
      this.deps.emit(rec.workspaceId, {
        runId: rec.runId,
        name: rec.name,
        trigger: rec.status === 'failed' ? 'failed' : 'interrupted',
        detail: formatWorkflowEventDetail(rec.name, rec.runId, rec.error!)
      });
    }
  }

  /** 应用关闭期间与停机前已等人的时间都不计入存活时长（updatedAt 视为最后存活时刻） */
  private excludeDowntime(rec: WorkflowRunRecord, now: number): void {
    if (rec.humanWaitSince !== undefined) {
      rec.humanWaitMs += Math.max(0, rec.updatedAt - rec.humanWaitSince);
      rec.humanWaitSince = now;
    }
    rec.humanWaitMs += Math.max(0, now - rec.updatedAt);
  }

  private checkBudgets(): void {
    this.retryFailureRecords();
    const now = this.now();
    for (const live of [...this.live.values()]) {
      const graph = live.rec.graph;
      if (graph && live.graphEngine) {
        if (!live.graphWatch && !live.graphCancelling && !live.graphRevisionBusy &&
            ['paused', 'blocked'].includes(graph.status) && now - graph.startedAt > graph.definition.budget.maxDurationMs) {
          void live.graphEngine.expire().then(() => this.driveGraph(live), error => {
            if (!live.stopped) this.finishStopped(live, 'failed', error instanceof Error ? error.message : String(error));
          });
        }
      }
    }
  }

  private requireLive(ws: string, runId: string): LiveRun {
    const live = this.live.get(runId);
    if (!live || live.rec.workspaceId !== ws) throw new WorkflowError(`run ${runId} 不在运行（workflow.get 看状态）`);
    return live;
  }

  private records(ws: string, root: string, saved = listRunRecords(root)): WorkflowRunRecord[] {
    const records = new Map(saved.map(r => [r.runId, r]));
    for (const l of this.live.values()) if (l.rec.workspaceId === ws) records.set(l.rec.runId, l.rec);
    for (const r of this.failedWrites.values()) if (r.workspaceId === ws) records.set(r.runId, r);
    return [...records.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  private persistFailure(root: string, rec: WorkflowRunRecord): void {
    try { writeRunFailure(root, rec); }
    catch (err) {
      console.error('[workflow] 故障记录也无法保存；磁盘恢复前不可保证重启状态', rec.runId, err);
      if (!rec.error?.includes('故障记录也无法保存')) {
        rec.error += '；故障记录也无法保存，请修复磁盘后再关闭应用，否则旧记录可能在重启时续跑';
      }
    }
  }

  private retryFailureRecords(): void {
    for (const rec of this.failedWrites.values()) {
      const root = this.deps.workspaceRoot(rec.workspaceId);
      if (root) this.persistFailure(root, rec);
    }
  }

  /** A failed checkpoint is terminal. Never execute the next side effect on an unrecorded state. */
  private persist(live: LiveRun, rollbackOnFailure?: () => void): boolean {
    if (live.persistenceFailed) {
      rollbackOnFailure?.();
      this.persistFailure(live.root, live.rec);
      this.deps.onChange?.(live.rec.workspaceId);
      return false;
    }
    try {
      writeRunRecord(live.root, live.rec);
    } catch (err) {
      rollbackOnFailure?.();
      console.error('[workflow] run 记录落盘失败', live.rec.runId, err);
      live.persistenceFailed = true;
      this.failedWrites.set(live.rec.runId, live.rec);
      for (const entry of live.inFlight) {
        entry.cancelRequested = true;
        entry.lateCloseSessions = true;
        try { entry.cancelled = entry.cancel?.() === true; }
        catch (error) { console.error('[workflow] 故障后撤销派活失败', error); }
      }
      // The recursive terminal save uses the independent failure record above.
      this.finishStopped(live, 'failed', `运行记录保存失败，已停止：${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    this.deps.onChange?.(live.rec.workspaceId);
    return true;
  }

  private emit(live: LiveRun, trigger: WorkflowEventTrigger, text: string): void {
    try {
      this.deps.emit(live.rec.workspaceId, {
        runId: live.rec.runId,
        name: live.rec.name,
        trigger,
        ...(trigger === 'ask' && live.rec.pendingAsk ? { askId: live.rec.pendingAsk.askId } : {}),
        detail: formatWorkflowEventDetail(live.rec.name, live.rec.runId, text)
      });
    } catch (err) {
      console.error('[workflow] 进度事件发送失败（忽略）', err);
    }
  }

  private touch(live: LiveRun): void {
    if (live.stopped) throw new WorkflowError(live.rec.error ?? 'run 已结束');
    const rec = live.rec;
    rec.status = live.waiters.size || rec.pendingAsk ? 'waiting' : 'running';
    if (!live.waiters.size && !rec.pendingAsk) delete rec.waiting;
    rec.updatedAt = this.now();
    if (!this.persist(live)) throw new WorkflowError(live.rec.error!);
  }

  // ------------------------------------------------------------------
  // Graph operation adapters
  // ------------------------------------------------------------------

  private async dispatchWorker(live: LiveRun, input: Omit<WorkflowDelegateRequest, 'creationKey' | 'runId'>,
    key: string, signal: AbortSignal, pickReuse?: () => string | undefined): Promise<WorkflowDelegateResult> {
    const prior = live.rec.memo[key];
    const pending = isObj(prior) && prior[WORKFLOW_MEMO_PENDING] === true;
    if (key in live.rec.memo && !pending) return prior as WorkflowDelegateResult;
    const ws = live.rec.workspaceId;
    const creationKey = workflowDelegateTaskId(live.rec.runId, key);
    const reuseSessionId = pending ? typeof prior.reuseSessionId === 'string' ? prior.reuseSessionId : undefined : pickReuse?.();
    if (!pending) {
      if (live.rec.delegates >= live.rec.maxDelegates) throw new WorkflowError(`已达到派活上限 ${live.rec.maxDelegates}`);
      live.rec.delegates += 1;
    }
    live.rec.memo[key] = { [WORKFLOW_MEMO_PENDING]: true, taskId: creationKey, ...(reuseSessionId ? { reuseSessionId } : {}) };
    live.rec.waiting = '派活拉起中';
    this.touch(live);
    // 登记 in-flight 归属：取消时先试撤销排队项；撤不掉的迟到返回/迟到失败后按选项补偿并记账
    const entry: InFlightDelegate = { key, creationKey, reuseSessionId };
    live.inFlight.add(entry);
    let result: WorkflowDelegateResult;
    try {
      // delegate owns creation-key reuse and must finish durable initial mail before success.
      result = await this.deps.delegate(ws, { ...input, creationKey, runId: live.rec.runId, ...(reuseSessionId ? { reuseSessionId } : {}) }, {
        signal,
        registerCancel: (fn) => {
          entry.cancel = fn;
          // 交接窗口（r1-W3）：cancel 可能发生在 delegateTask 在途、回调登记之前——
          // 登记时消费已请求的取消，能撤销的立即撤销（promise 将以取消错误 reject）
          if (entry.cancelRequested && !entry.cancelled && fn()) entry.cancelled = true;
        }
      });
      if (reuseSessionId && result.sessionId !== reuseSessionId) throw new WorkflowError(t('宿主未能继续上次的定时会话。'));
      if (reuseSessionId) result = { ...result, reusedSession: true };
    } catch (err) {
      live.inFlight.delete(entry);
      const lateSessionId = (err as { sessionId?: unknown } | null)?.sessionId;
      const failedWithSession = typeof lateSessionId === 'string' && lateSessionId ? lateSessionId : undefined;
      if (!live.stopped) {
        // run 还在：占位回退、计数回退，脚本侧报错；但出口已建出且保留的会话记入
        // sessions 归属（审计可见，r2-W1——不再丢资源标识）
        if (failedWithSession) {
          live.rec.sessions = pushUnique(live.rec.sessions, failedWithSession);
          appendWorkflowLog(live.rec, this.now(), `派活失败但会话已建出（保留）：${failedWithSession}`);
        }
        delete live.rec.memo[key];
        if (!pending) live.rec.delegates -= 1;
      } else if (entry.cancelled) {
        // run 已取消且排队项已撤销：没有创建任何资源，清占位与计数保持记录一致
        delete live.rec.memo[key];
        if (!pending) live.rec.delegates = Math.max(0, live.rec.delegates - 1);
        appendWorkflowLog(live.rec, this.now(), `取消时撤销排队派活 ${creationKey}`);
        this.persistRecord(live);
      } else {
        // 迟到失败（run 已结束）：出口可能已建出资源再抛错（生产形态：GUI 会话建出后
        // send 失败 throw 保留会话）——带 sessionId 的结构化失败按迟到结果补偿记账
        // （closeSessions:true 补关，false 保留但记入 sessions）；无资源失败也清占位，
        // 不留孤儿与永 pending 的 memo（r1-W3）。结构化标识经 queue/bridge 贯穿不丢（r2-W1）
        if (failedWithSession) {
          void this.settleLateDelegate(live, entry, { sessionId: failedWithSession,
            ...(failedWithSession === reuseSessionId ? { reusedSession: true } : {}) }, '失败');
        } else {
          delete live.rec.memo[key];
          if (!pending) live.rec.delegates = Math.max(0, live.rec.delegates - 1);
          appendWorkflowLog(
            live.rec,
            this.now(),
            `派活迟到失败（run 已${live.rec.status}，未建出资源）：${err instanceof Error ? err.message : String(err)}`
          );
          this.persistRecord(live);
        }
      }
      throw err;
    } finally {
      if (!live.stopped) {
        delete live.rec.waiting;
        this.touch(live);
      }
    }
    live.inFlight.delete(entry);
    if (live.stopped) {
      // 迟到返回：资源已创建，不能丢弃——记账并按取消选项补关会话
      void this.settleLateDelegate(live, entry, result);
      throw new WorkflowError('run 已结束');
    }
    this.recordDelegate(live, key, result, '');
    return result;
  }

  private recordDelegate(live: LiveRun, key: string, result: WorkflowDelegateResult, note: string): void {
    const rec = live.rec;
    rec.memo[key] = result;
    rec.sessions = pushUnique(rec.sessions, result.sessionId);
    rec.tasks = pushUnique(rec.tasks, result.taskId);
    const exp = this.now() + WORKFLOW_LIMITS.ownedTtlMs;
    if (result.sessionId) this.owned.set(result.sessionId, exp);
    if (result.taskId) this.owned.set(result.taskId, exp);
    const action = result.reusedSession ? '继续定时会话' : '派活';
    appendWorkflowLog(rec, this.now(), `${action} → ${result.sessionName ?? result.sessionId ?? '?'}${result.taskId ? `（任务 ${result.taskId}）` : ''}${note}`);
    this.touch(live);
  }

  /** Cancellation follows the same archive precondition as interactive session deletion. */
  private async deleteSession(workspaceId: string, sessionId: string, initiatedBy: 'human' | 'agent' = 'agent'): Promise<void> {
    if (initiatedBy === 'human') {
      if (!this.deps.deleteSessionAsHuman) throw new Error('人工会话删除入口不可用');
      return this.deps.deleteSessionAsHuman(workspaceId, sessionId);
    }
    const archive = await this.deps.executeTool(workspaceId, 'sessions.setArchived', { sessionIds: [sessionId], archived: true });
    const archived = archive.result as { updated?: string[]; failed?: Array<{ id: string; error?: string }> } | undefined;
    if (!archive.ok || !archived?.updated?.includes(sessionId)) {
      throw new Error(archive.error ?? archived?.failed?.find(item => item.id === sessionId)?.error ?? '会话归档未确认，未删除');
    }
    const response = await this.deps.executeTool(workspaceId, 'sessions.delete', { sessionIds: [sessionId] });
    const result = response.result as { closed?: Array<{ id: string }>; failed?: Array<{ id: string; error?: string }> } | undefined;
    if (!response.ok || !result?.closed?.some(item => item.id === sessionId)) {
      throw new Error(response.error ?? result?.failed?.find(item => item.id === sessionId)?.error ?? '会话删除未确认');
    }
  }

  /** Settle late resources once, retaining failures without changing the run's terminal state. */
  private async settleLateDelegate(
    live: LiveRun,
    entry: InFlightDelegate,
    result: WorkflowDelegateResult,
    failed?: '失败'
  ): Promise<void> {
    if (entry.settled) return;
    entry.settled = true;
    live.inFlight.delete(entry);
    const rec = live.rec;
    rec.memo[entry.key] = result;
    rec.sessions = pushUnique(rec.sessions, result.sessionId);
    rec.tasks = pushUnique(rec.tasks, result.taskId);
    const exp = this.now() + WORKFLOW_LIMITS.ownedTtlMs;
    if (result.sessionId) this.owned.set(result.sessionId, exp);
    if (result.taskId) this.owned.set(result.taskId, exp);
    appendWorkflowLog(
      rec,
      this.now(),
      `派活迟到${failed ? '失败（会话已建出）' : '返回'} → ${result.sessionName ?? result.sessionId ?? result.taskId ?? '?'}（run 已${rec.status}）`
    );
    if (entry.lateCloseSessions && result.sessionId && result.sessionId !== entry.reuseSessionId) {
      try {
        await this.deleteSession(rec.workspaceId, result.sessionId, entry.lateCloseInitiatedBy);
        appendWorkflowLog(
          rec,
          this.now(),
          `已补偿关闭迟到会话 ${result.sessionId}`
        );
      } catch (err) {
        appendWorkflowLog(rec, this.now(), `迟到会话 ${result.sessionId} 关闭失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    rec.updatedAt = this.now();
    this.persistRecord(live);
  }

  /** 迟到回调落记录：不改状态/等待字段（终态不被迟到结果覆写），只更新时间并写盘 */
  private persistRecord(live: LiveRun): void {
    this.persist(live);
  }

  private waitForEvent(live: LiveRun, rawMatch: unknown, rawOpts: unknown, key: string, signal: AbortSignal,
    accept?: (event: PolicyEventView) => boolean, deadline?: number, completionProbe?: () => PolicyEventView | undefined): Promise<unknown> {
    const { match, errors } = parseWaitMatch(rawMatch);
    if (!match) throw new WorkflowError(`等待事件的匹配条件不合法：${errors.join('；')}`);
    const opts = isObj(rawOpts) ? rawOpts : {};
    const timeoutMs = deadline !== undefined ? deadline - this.now() :
      typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
        ? Math.min(opts.timeoutMs, WORKFLOW_LIMITS.waitMaxTimeoutMs)
        : undefined;
    signal?.throwIfAborted();
    if (key in live.rec.memo) return Promise.resolve(live.rec.memo[key]);
    const observed = completionProbe?.();
    if (observed) {
      live.rec.memo[key] = observed;
      this.touch(live);
      return Promise.resolve(observed);
    }
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      const result = { timedOut: true };
      live.rec.memo[key] = result;
      this.touch(live);
      return Promise.resolve(result);
    }
    const ws = live.rec.workspaceId;
    const sessionId = waitMatchSessionId(match);
    if (sessionId && this.deps.sessionPhase) {
      const phase = this.deps.sessionPhase(ws, sessionId);
      if (phase && phaseSnapshotSatisfies(match, { id: sessionId, phase })) {
        const hit: PolicyEventView & { snapshot: true } = { kind: 'phase', sessionId, trigger: phase, snapshot: true };
        if (!accept || accept(hit)) {
          live.rec.memo[key] = hit;
          this.touch(live);
          return Promise.resolve(hit);
        }
      }
    }
    return new Promise((resolve, reject) => {
      let probeTimer: ReturnType<typeof setInterval> | undefined;
      const release = () => {
        if (waiter.timer) clearTimeout(waiter.timer);
        if (probeTimer) clearInterval(probeTimer);
        signal?.removeEventListener('abort', waiter.cancel);
      };
      const waiter: Waiter = {
        match,
        accept,
        cancel: () => {
          live.waiters.delete(waiter);
          release();
          reject(new WorkflowError('工作流已停止'));
        },
        resolve: (v) => {
          if (!live.waiters.delete(waiter)) return;
          release();
          if (live.stopped) return;
          live.rec.memo[key] = v;
          try { this.touch(live); resolve(v); }
          catch (err) { reject(err); }
        }
      };
      if (timeoutMs !== undefined) {
        waiter.timer = setTimeout(() => waiter.resolve({ timedOut: true }), timeoutMs);
        (waiter.timer as NodeJS.Timeout).unref?.();
      }
      if (completionProbe) {
        probeTimer = setInterval(() => {
          const observed = completionProbe();
          if (observed) waiter.resolve(observed);
        }, WORKER_OUTPUT_STATUS_PROBE_MS);
        probeTimer.unref?.();
      }
      live.waiters.add(waiter);
      signal?.addEventListener('abort', waiter.cancel, { once: true });
      live.rec.waiting = `等事件 ${describeWaitMatch(match)}${timeoutMs ? `（最长 ${Math.round(timeoutMs / 60_000)} 分钟）` : ''}`;
      this.touch(live);
    });
  }

  private askForDecision(live: LiveRun, rawQuestion: unknown, rawOpts: unknown, key: string, signal: AbortSignal, deadline?: number): Promise<unknown> {
    const question = typeof rawQuestion === 'string' ? rawQuestion.trim().slice(0, WORKFLOW_LIMITS.questionMax) : '';
    if (!question) throw new WorkflowError('决策节点需要问题文本');
    const opts = isObj(rawOpts) ? rawOpts : {};
    const to = opts.to === 'human' ? 'human' : 'scheduler';
    const options = Array.isArray(opts.options)
      ? opts.options.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, WORKFLOW_LIMITS.optionsMax)
      : undefined;
    const multi = opts.multi === true;
    signal?.throwIfAborted();
    if (key in live.rec.memo) return Promise.resolve(live.rec.memo[key]);
    if (live.ask) throw new WorkflowError('同一工作流正在等待另一个决策');
    const now = this.now();
    if (deadline !== undefined && now >= deadline) {
      if (live.rec.pendingAsk?.key === key) {
        delete live.rec.pendingAsk;
        if (live.rec.humanWaitSince !== undefined) live.rec.humanWaitMs += Math.max(0, now - live.rec.humanWaitSince);
        delete live.rec.humanWaitSince;
        this.touch(live);
      }
      throw new WorkflowGraphError('approval_expired');
    }
    const prev = live.rec.pendingAsk;
    const askId = prev && prev.key === key ? prev.askId : shortId('ask');
    live.rec.pendingAsk = {
      askId,
      key,
      to,
      question,
      ...(options?.length ? { options } : {}),
      ...(multi ? { multi: true } : {}),
      since: prev && prev.key === key ? prev.since : now
    };
    if (to === 'human' && live.rec.humanWaitSince === undefined) live.rec.humanWaitSince = now;
    live.rec.waiting = to === 'human' ? '等用户答复' : '等调度答复';
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const release = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      };
      const rejectAsk = (error: Error) => {
        release();
        if (!live.stopped && live.ask?.askId === askId) {
          live.ask = undefined;
          delete live.rec.pendingAsk;
          if (live.rec.humanWaitSince !== undefined) live.rec.humanWaitMs += Math.max(0, this.now() - live.rec.humanWaitSince);
          delete live.rec.humanWaitSince;
          delete live.rec.waiting;
          this.persistRecord(live);
        }
        reject(error);
      };
      const cancel = () => rejectAsk(new WorkflowError('工作流已停止'));
      if (deadline !== undefined) timer = setTimeout(() => rejectAsk(new WorkflowGraphError('approval_expired')), deadline - now);
      live.ask = { askId, resolve: value => { release(); resolve(value); }, cancel, deadline };
      signal?.addEventListener('abort', cancel, { once: true });
      this.touch(live);
      const optBit = options?.length ? `（选项：${options.join(' / ')}${multi ? '，可多选' : ''}）` : '';
      if (to === 'human') {
        this.emit(
          live,
          'ask_human',
          `在等用户答复：${question}${optBit}（已亮在工作流面板并桌面通知；用户在对话里提起时可用 workflow.askHuman {runId:"${live.rec.runId}"} 代为弹卡，不要替用户答）`
        );
        try {
          this.deps.notifyHuman?.(live.rec.workspaceId, { runId: live.rec.runId, name: live.rec.name, question });
        } catch (err) {
          console.error('[workflow] 问人通知失败（忽略）', err);
        }
      } else {
        this.emit(
          live,
          'ask',
          `问你：${question}${optBit}。判断后用 workflow.reply {runId:"${live.rec.runId}", askId:"${askId}", answer} 答复`
        );
      }
    });
  }

  private resolveAsk(live: LiveRun, rawAnswer: unknown): void {
    const pa = live.rec.pendingAsk;
    const pending = live.ask;
    if (!pa || !pending) throw new WorkflowError('没有待答问题');
    if (pending.deadline !== undefined && this.now() >= pending.deadline) {
      throw new WorkflowError(workflowGraphErrorMessage(undefined, 'approval_expired'));
    }
    if (pa.key.startsWith('graph:ask:')) {
      const approved = workflowApprovalBoolean(rawAnswer);
      if (approved === undefined || (typeof rawAnswer === 'string' && !pa.options?.includes(rawAnswer))) {
        throw new WorkflowError(t('请选择批准或拒绝'));
      }
      rawAnswer = approved;
    }
    if (pa.key.startsWith('graph:decision:') && pa.options?.length) {
      const matches = (value: unknown) => typeof value === 'string' && pa.options!.includes(value);
      const valid = pa.multi ? Array.isArray(rawAnswer) && rawAnswer.length > 0 && rawAnswer.every(matches) : matches(rawAnswer);
      if (!valid) throw new WorkflowError('请从节点配置的选项中作答');
    }
    const answer =
      typeof rawAnswer === 'string'
        ? rawAnswer.slice(0, WORKFLOW_LIMITS.answerMax)
        : clipJson(rawAnswer ?? null, WORKFLOW_LIMITS.answerMax);
    const now = this.now();
    live.rec.memo[pa.key] = answer;
    if (live.rec.humanWaitSince !== undefined) {
      live.rec.humanWaitMs += Math.max(0, now - live.rec.humanWaitSince);
      delete live.rec.humanWaitSince;
    }
    const displayAnswer = pa.key.startsWith('graph:ask:') ? t(answer === true ? '批准' : '拒绝')
      : typeof answer === 'string' ? answer : stableStringify(answer);
    appendWorkflowLog(live.rec, now, `${pa.to === 'human' ? '用户' : '调度'}答复：${displayAnswer}`);
    delete live.rec.pendingAsk;
    live.ask = undefined;
    this.touch(live);
    pending.resolve(answer);
  }

  /** External commands enter an authenticated Job/group before user code can start. */
  private async spawnCommand(live: LiveRun, cmd: string, args: string[], opts: WorkflowGraphNodeConfig,
    graphStep: string, signal: AbortSignal): Promise<unknown> {
    appendWorkflowLog(live.rec, this.now(), workflowRunCommandLog(cmd, args));
    this.persist(live);
    const cwd = opts.cwd ? this.resolveInside(live, opts.cwd) : live.root;
    const timeoutMs = Math.min(
      typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : WORKFLOW_LIMITS.runDefaultTimeoutMs,
      WORKFLOW_LIMITS.runMaxTimeoutMs
    );
    let stdout = '', stderr = '', timedOut = false, killedByStop = false;
    const cap = (buffer: string, chunk: Buffer): string => (buffer + chunk.toString('utf8')).slice(-WORKFLOW_LIMITS.runOutputMax);
    const ownerPending = startOwnedCommand({ command: cmd, args, cwd, shell: false,
      assertCurrent: () => { if (live.stopped || timedOut || killedByStop || this.admission.signal.aborted || signal.aborted) throw new WorkflowError('工作流已停止'); },
      stdout: chunk => { stdout = cap(stdout, chunk); }, stderr: chunk => { stderr = cap(stderr, chunk); }
    });
    const owned: OwnedChild = {
      graphStep,
      close: async () => {
        let owner;
        try { owner = await ownerPending; }
        catch (error) {
          if (error instanceof BackgroundPtyStartupCleanupError) await error.close();
          // Other startup errors are returned only after successful cleanup.
          this.commands.delete(owned); return;
        }
        await owner.close();
        this.commands.delete(owned);
      },
      killTree: reason => {
        if (killedByStop) return;
        killedByStop = true;
        appendWorkflowLog(live.rec, this.now(), `停止本 run 的外部命令（${reason}）`);
        void owned.close().catch(error => console.error('[workflow] command close failed', error));
      }
    };
    this.commands.add(owned); live.children.add(owned);
    this.commandRuns.set(owned, live.rec.runId);
    const stopStep = () => owned.killTree('图节点已停止');
    signal.addEventListener('abort', stopStep, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      void owned.close().catch(error => console.error('[workflow] timed command close failed', error));
    }, timeoutMs);
    timer.unref?.();
    try {
      const owner = await ownerPending;
      try {
        const code = await owner.completed;
        this.commands.delete(owned);
        return { code, stdout, stderr, ...(timedOut ? { timedOut: true } : {}), ...(killedByStop ? { killedByRunStop: true } : {}) };
      } catch (error) {
        // Cancellation can reject completion, but still requires the actual container close.
        await owner.close(); this.commands.delete(owned);
        if (error instanceof BackgroundPtyCleanupError) return { code: error.commandExitCode, stdout, stderr };
        if (timedOut || killedByStop) return { code: -1, stdout, stderr, ...(timedOut ? { timedOut: true } : {}), ...(killedByStop ? { killedByRunStop: true } : {}) };
        throw error;
      }
    } catch (error) {
      // Startup rejection already includes its attempted resource cleanup. Keep
      // the owner record on failure so shutdown retries, rather than forgetting it.
      if (!(error instanceof BackgroundPtyStartupCleanupError)) {
        // A startup failure with successful cleanup owns no process to retry.
        try { await ownerPending; } catch {
          this.commands.delete(owned);
          return { code: -1, stdout, stderr: `${stderr}${error instanceof Error ? error.message : String(error)}`, ...(timedOut ? { timedOut: true } : {}), ...(killedByStop ? { killedByRunStop: true } : {}) };
        }
      }
      throw new WorkflowError(`外部命令或资源回收失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stopStep);
      live.children.delete(owned);
    }
  }

  private async invokeTool(live: LiveRun, rawName: unknown, rawArgs: unknown, signal = live.controller.signal): Promise<unknown> {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name) throw new WorkflowError('工具节点需要工具名');
    if (isBlockedWorkflowTool(name)) {
      throw new WorkflowError(`工具节点不能调用 ${name}，启动另一个工作流请使用子工作流节点`);
    }
    const r = await this.deps.executeTool(live.rec.workspaceId, name, isObj(rawArgs) ? rawArgs : {}, signal);
    if (!r.ok) throw new WorkflowError(r.error || `${name} 调用失败`);
    return r.result ?? null;
  }

  private resolveInside(live: LiveRun, rel: string): string {
    const abs = path.resolve(live.root, rel);
    const checkPath = (root: string, target: string): void => {
      const relNorm = path.relative(root, target).replace(/\\/g, '/');
      if (relNorm.startsWith('..') || path.isAbsolute(relNorm)) throw new WorkflowError(`路径越出工作区：${rel}`);
      if (isDeniedWorkspacePath(relNorm)) throw new WorkflowError(`不允许访问 ${relNorm}`);
    };
    checkPath(live.root, abs);
    if (fs.existsSync(abs)) {
      const target = fs.realpathSync(abs);
      checkPath(fs.realpathSync(live.root), target);
      return target;
    }
    return abs;
  }

  private readWorkspaceFile(live: LiveRun, rawPath: unknown): string | null {
    const rel = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!rel) throw new WorkflowError('读取文件节点需要工作区相对路径');
    const abs = this.resolveInside(live, rel);
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      return null;
    }
    if (!st.isFile()) throw new WorkflowError(`${rel} 不是文件`);
    const max = WORKFLOW_LIMITS.readMaxBytes;
    if (st.size <= max) return fs.readFileSync(abs, 'utf8');
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(max);
      fs.readSync(fd, buf, 0, max, 0);
      return `${buf.toString('utf8')}\n…（已截断，文件共 ${st.size} 字节）`;
    } finally {
      fs.closeSync(fd);
    }
  }

  private matchWorkspaceFiles(live: LiveRun, rawPattern: unknown): string[] {
    const pattern = typeof rawPattern === 'string' ? rawPattern.trim() : '';
    if (!pattern) throw new WorkflowError('匹配文件节点需要路径模式');
    const re = globToRegExp(pattern);
    const out: string[] = [];
    const walk = (dir: string, rel: string): void => {
      if (out.length >= WORKFLOW_LIMITS.globMaxResults) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (isDeniedWorkspacePath(r)) continue;
        if (e.isDirectory()) {
          if (GLOB_SKIP_DIRS.has(e.name)) continue;
          walk(path.join(dir, e.name), r);
        } else if (e.isFile() && re.test(r)) {
          out.push(r);
          if (out.length >= WORKFLOW_LIMITS.globMaxResults) return;
        }
      }
    };
    walk(live.root, '');
    return out.sort();
  }

  private async callChildGraph(live: LiveRun, callNodeId: string, name: string, args: Record<string, unknown>,
    key: string, signal: AbortSignal): Promise<unknown> {
    const memo = live.rec.memo[key];
    if (isObj(memo) && memo[CALL_MEMO_DONE] === true) return memo.result ?? null;
    let childSettled: Promise<WorkflowRunRecord> | undefined;
    if (isObj(memo) && typeof memo[CALL_MEMO_CHILD] === 'string') {
      childSettled = this.resumeChild(live, memo[CALL_MEMO_CHILD] as string);
    }
    if (!childSettled) {
      // Record the stable link before launching so a crash cannot strand the child.
      const childRunId = `wf-${workflowFingerprint(live.rec.runId, key)}`;
      live.rec.memo[key] = { [CALL_MEMO_CHILD]: childRunId };
      if (!this.persist(live)) throw new WorkflowError(live.rec.error);
      let ancestor = live;
      while (ancestor.rec.parentRunId) {
        const parent = this.live.get(ancestor.rec.parentRunId);
        if (!parent) break;
        ancestor = parent;
      }
      const child = await this.startRun(live.rec.workspaceId, name, args, {
        parent: live, childRunId, signal, trigger: ancestor.rec.trigger, scheduledWorkerCall: callNodeId
      });
      childSettled = this.live.get(child.runId)?.settled ?? Promise.resolve(child);
    }
    live.rec.waiting = `等子工作流 ${name}`;
    this.touch(live);
    const done = await childSettled;
    signal.throwIfAborted();
    if (live.stopped) throw new WorkflowError('run 已结束');
    if (done.status !== 'completed') {
      throw new WorkflowError(`子工作流 ${name}（${done.runId}）${done.status}${done.error ? `：${done.error}` : ''}`);
    }
    live.rec.memo[key] = { [CALL_MEMO_CHILD]: done.runId, [CALL_MEMO_DONE]: true, result: done.result ?? null };
    delete live.rec.waiting;
    this.touch(live);
    return done.result ?? null;
  }

  /**
   * 续跑父 run 时接上停机前的子 run：仍活着直接等；记录未结束则同指纹重跑（重跑前
   * 同样重查当前信任，撤销/改过未确认则标记中断）；已结束直接用结局
   */
  private resumeChild(parent: LiveRun, runId: string): Promise<WorkflowRunRecord> | undefined {
    const liveChild = this.live.get(runId);
    if (liveChild?.rec.parentRunId === parent.rec.runId && liveChild.rec.workspaceId === parent.rec.workspaceId) return liveChild.settled;
    const state = readRunRecordState(parent.root, runId);
    if (state.status === 'missing') return undefined;
    if (state.status !== 'found') throw new WorkflowError(t('子工作流运行记录 {{runId}} 无法读取或已损坏，已停止续跑', { runId }));
    const rec = state.record;
    if (rec.parentRunId !== parent.rec.runId || rec.workspaceId !== parent.rec.workspaceId) throw new WorkflowError('子工作流运行归属与记录不符');
    if (!isWorkflowRunActive(rec.status)) return Promise.resolve(rec);
    if (this.deps.trustState(rec.workspaceId, rec.name, rec.fingerprint) !== 'trusted') {
      this.markInterrupted(parent.root, rec, '子工作流图版本已撤销信任，未续跑', false);
      return Promise.resolve(rec);
    }
    this.excludeDowntime(rec, this.now());
    rec.resumes += 1;
    return this.launchGraph(parent.root, rec, rec.graph.definition).settled;
  }
}
