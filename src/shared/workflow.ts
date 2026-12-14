/** Graph workflow runtime contracts and pure helpers. */
import { matchPolicyRule, parsePolicyMatch, type PolicyEventView, type PolicyMatch } from './subscriptionPolicy';
import type { CursorAskQuestionMapped } from './cursorAskQuestion';
import type { TaskSchedule } from './types';
import { parseWorkflowGraphSnapshot, type WorkflowGraphDefinition, type WorkflowGraphEdge, type WorkflowGraphNode, type WorkflowGraphRole, type WorkflowGraphSnapshot, type WorkflowGraphWorkerRouting, type WorkflowScheduleSessionMode } from './workflowGraph';
import { waitingWorkflowApprovals, workflowApprovalAskKey } from './workflowApprovalReview';
import type { WorkflowRunReport } from './workflowReport';

export { WORKFLOWS_DIR } from './workflowCommand';
export type { WorkflowScheduleSessionMode } from './workflowGraph';
export const WORKFLOW_RUNS_DIR = '.muster/scheduler/workflow-runs';
export const WORKFLOW_TRIGGER_STATE_FILE = '.muster/scheduler/workflow-triggers.json';
/** 扩展信任表里工作流条目的键前缀（与扩展 id 共用 extensionTrust[ws] 命名空间） */
export const WORKFLOW_TRUST_PREFIX = 'workflow:';

export const WORKFLOW_LIMITS = {
  /** 每工作区同时运行的顶层 run 上限（子工作流不计） */
  maxActiveRuns: 3,
  /** 子工作流嵌套层数上限（顶层为 0） */
  maxDepth: 3,
  defaultMaxDelegates: 10,
  ceilingMaxDelegates: 30,
  defaultMaxHours: 24,
  ceilingMaxHours: 72,
  logMax: 200,
  logTextMax: 500,
  readMaxBytes: 256 * 1024,
  globMaxResults: 500,
  runOutputMax: 64 * 1024,
  runDefaultTimeoutMs: 10 * 60_000,
  runMaxTimeoutMs: 60 * 60_000,
  waitMaxTimeoutMs: 7 * 86_400_000,
  questionMax: 2000,
  answerMax: 4000,
  optionsMax: 12,
  resultMaxChars: 16 * 1024,
  stateMaxChars: 256 * 1024,
  /** 每工作区保留的已结束顶层 run 条数 */
  runRetainCount: 50,
  /** 已结束超过这么久的 run 记录删除 */
  runRetainMs: 30 * 86_400_000,
  /** 事件触发默认冷却（分钟） */
  defaultCooldownMin: 10,
  /** 定时触发 every 的最小间隔（分钟） */
  minScheduleEveryMin: 5,
  /** 工作流自己派出的会话/任务在这么久内产生的事件不触发工作流（防连锁） */
  ownedTtlMs: 12 * 3_600_000
} as const;

export const WORKFLOW_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export type WorkflowDelegateRequest = {
  task: string;
  isolate: boolean;
  name?: string;
  creationKey: string;
  runId: string;
  graphId: string;
  nodeId: string;
  attemptId: string;
  roleId?: string;
  routing?: WorkflowGraphWorkerRouting;
  workerOutputProtocol?: 'explicit-v1';
  reuseScheduledSessions?: boolean;
  reuseSessionId?: string;
};

/** 工具节点禁止通过工具入口启动新 run；子工作流使用 call 节点。 */
export const WORKFLOW_TOOL_DENYLIST: readonly string[] = ['workflow.run', 'workflow.start'];

/** 归一化工具名后判断是否为「启动工作流」入口：覆盖下划线/大小写别名与任意宿主/MCP 前缀。 */
export function isBlockedWorkflowTool(rawName: string): boolean {
  const normalized = rawName.trim().toLowerCase().replace(/_/g, '.').replace(/\.+/g, '.');
  const tail = normalized.split('.').slice(-2).join('.');
  return WORKFLOW_TOOL_DENYLIST.includes(tail);
}

// ---------------------------------------------------------------------------
// 图定义的调度摘要
// ---------------------------------------------------------------------------

export interface WorkflowArgSpec {
  name: string;
  optional: boolean;
}

export interface WorkflowDef {
  name: string;
  description: string;
  args: WorkflowArgSpec[];
  maxDelegates: number;
  maxHours: number;
  /** 定时触发（graph.triggers.schedule） */
  schedule?: TaskSchedule;
  /** 事件触发（graph.triggers.on） */
  on?: PolicyMatch;
  /** 事件触发冷却（分钟） */
  cooldownMin: number;
}

// ---------------------------------------------------------------------------
// 触发（graph.triggers.schedule / on）
// ---------------------------------------------------------------------------

const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function normHHMM(s: string): string | null {
  const m = HHMM_RE.exec(s.trim());
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null;
}

/** `daily 02:00` / `weekly 1,3,5 09:30`（0=周日）/ `every 30m` · `every 2h` */
export function parseWorkflowSchedule(raw: string): { schedule?: TaskSchedule; error?: string } {
  const parts = raw.trim().split(/\s+/);
  const kind = parts[0]?.toLowerCase();
  const hint = '写法：daily 02:00 / weekly 1,3,5 09:30（0=周日）/ every 30m / every 2h';
  if (kind === 'daily' && parts.length === 2) {
    const time = normHHMM(parts[1]!);
    return time ? { schedule: { kind: 'daily', time } } : { error: `时间「${parts[1]}」不是 HH:mm。${hint}` };
  }
  if (kind === 'weekly' && parts.length === 3) {
    const days = parts[1]!.split(',').map((d) => Number(d.trim()));
    const time = normHHMM(parts[2]!);
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return { error: `星期「${parts[1]}」须是 0–6 的逗号列表。${hint}` };
    if (!time) return { error: `时间「${parts[2]}」不是 HH:mm。${hint}` };
    return { schedule: { kind: 'weekly', time, weekdays: [...new Set(days)].sort() } };
  }
  if (kind === 'every' && parts.length === 2) {
    const m = /^(\d+)(m|h)$/i.exec(parts[1]!);
    if (!m) return { error: `间隔「${parts[1]}」须形如 30m / 2h。${hint}` };
    const minutes = Number(m[1]) * (m[2]!.toLowerCase() === 'h' ? 60 : 1);
    if (!Number.isSafeInteger(minutes * 60_000)) return { error: '定时间隔过大' };
    if (minutes < WORKFLOW_LIMITS.minScheduleEveryMin) return { error: `间隔至少 ${WORKFLOW_LIMITS.minScheduleEveryMin} 分钟` };
    return { schedule: { kind: 'interval', intervalMinutes: minutes } };
  }
  return { error: `无法识别「${raw.trim()}」。${hint}` };
}

export function describeWorkflowSchedule(s: TaskSchedule): string {
  if (s.kind === 'daily') return `每天 ${s.time}`;
  if (s.kind === 'weekly') return `每周 ${s.weekdays.join(',')} ${s.time}`;
  if (s.kind === 'interval') return s.intervalMinutes % 60 === 0 ? `每 ${s.intervalMinutes / 60} 小时` : `每 ${s.intervalMinutes} 分钟`;
  return `一次 ${s.at}`;
}

/** 事件触发 JSON，语法同等待事件条件；kind 必填且不能是 workflow（防连锁） */
export function parseWorkflowOn(raw: string): { match?: PolicyMatch; error?: string } {
  let o: unknown;
  try {
    o = JSON.parse(raw.trim());
  } catch {
    return { error: '须是一行 JSON，如 {"kind":"phase","trigger":"needs_you"}' };
  }
  const { match, errors } = parseWaitMatch(o);
  if (!match) return { error: errors.join('；') };
  const kinds = Array.isArray(match.kind) ? match.kind : [match.kind];
  if (kinds.some((k) => String(k).toLowerCase() === 'workflow')) return { error: '不能由 workflow 事件触发（防工作流互相连锁）' };
  return { match };
}

// ---------------------------------------------------------------------------
// run 记录
// ---------------------------------------------------------------------------

export const WORKFLOW_RUN_STATUSES = ['running', 'waiting', 'completed', 'failed', 'cancelled', 'interrupted'] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export function isWorkflowRunActive(status: WorkflowRunStatus): boolean {
  return status === 'running' || status === 'waiting';
}

export interface WorkflowPendingAsk {
  askId: string;
  /** 记账键：答复写进 memo[key]，重跑时同一步直接拿到 */
  key: string;
  to: 'scheduler' | 'human';
  question: string;
  options?: string[];
  multi?: boolean;
  since: number;
}

export interface WorkflowLogEntry {
  ts: number;
  text: string;
}

export interface WorkflowNavigationRun {
  runId: string;
  workflowId: string;
  name: string;
  status: WorkflowRunStatus;
  graphStatus?: WorkflowGraphSnapshot['status'];
  trigger?: WorkflowRunTrigger;
  startedAt: number;
  endedAt?: number;
  needsInput: boolean;
  preview?: WorkflowRunReport['preview'];
  completedNodes?: number;
  totalNodes?: number;
}
export interface WorkflowNavigationDefinition {
  workflowId: string;
  name: string;
  available: boolean;
  activeCount: number;
  blockedCount?: number;
  pausedCount?: number;
  needsInput: boolean;
}
export interface WorkflowNavigation {
  definitions: WorkflowNavigationDefinition[];
  runs: WorkflowNavigationRun[];
  sessionOwners: Record<string, string>;
}
export function workflowNavigation(records: WorkflowRunRecord[], workspaceId: string,
  known: Pick<WorkflowNavigationDefinition, 'workflowId' | 'name'>[] = []): WorkflowNavigation {
  const scoped = records.filter((r) => r.workspaceId === workspaceId);
  const byId = new Map(scoped.map((r) => [r.runId, r]));
  const runs: WorkflowNavigationRun[] = scoped.filter((r) => !r.parentRunId).map((r) => ({
    runId: r.runId, workflowId: r.name, name: r.graph?.definition.name ?? r.name, status: r.status, startedAt: r.startedAt,
    ...(r.graph ? { graphStatus: r.graph.status } : {}),
    ...(r.trigger !== undefined ? { trigger: r.trigger } : {}),
    ...(r.endedAt !== undefined ? { endedAt: r.endedAt } : {}), needsInput: false
  }));
  const top = new Map(runs.map((r) => [r.runId, r]));
  const blockedRuns = new Set<string>();
  const sessionOwners: Record<string, string> = {};
  for (const record of scoped.sort((a, b) => b.startedAt - a.startedAt || b.updatedAt - a.updatedAt || a.runId.localeCompare(b.runId))) {
    let owner = record;
    const seen = new Set<string>();
    while (owner.parentRunId && !seen.has(owner.runId)) {
      seen.add(owner.runId);
      const parent = byId.get(owner.parentRunId);
      if (!parent) break;
      owner = parent;
    }
    for (const sessionId of record.sessions ?? []) {
      if (!Object.hasOwn(sessionOwners, sessionId)) Object.defineProperty(sessionOwners, sessionId, { value: owner.runId, enumerable: true });
    }
    const run = top.get(owner.runId);
    if (run && record.pendingAsk?.to === 'human' && isWorkflowRunActive(record.status)) run.needsInput = true;
    if (run && record.graph?.status === 'blocked' && isWorkflowRunActive(record.status)) blockedRuns.add(run.runId);
  }
  runs.sort((a, b) => b.startedAt - a.startedAt || a.runId.localeCompare(b.runId));
  const definitions = new Map<string, WorkflowNavigationDefinition>(known.map(entry => [entry.workflowId, {
    ...entry, available: true, activeCount: 0, needsInput: false,
  }]));
  for (const run of runs) {
    let definition = definitions.get(run.workflowId);
    if (!definition) {
      definition = { workflowId: run.workflowId, name: run.name, available: false, activeCount: 0, needsInput: false };
      definitions.set(run.workflowId, definition);
    }
    if (isWorkflowRunActive(run.status)) {
      definition.activeCount++;
      if (run.graphStatus === 'paused') definition.pausedCount = (definition.pausedCount ?? 0) + 1;
      else if (blockedRuns.has(run.runId)) definition.blockedCount = (definition.blockedCount ?? 0) + 1;
    }
    definition.needsInput ||= run.needsInput;
  }
  return { definitions: [...definitions.values()].sort((a, b) => a.name.localeCompare(b.name) || a.workflowId.localeCompare(b.workflowId)), runs, sessionOwners };
}

/** How this run obtained permission for the exact definition it starts. */
export type WorkflowExecutionAuthorization =
  | { source: 'existing-trust'; fingerprint: string }
  | { source: 'user-confirmed'; fingerprint: string; approvalId: string };

export interface WorkflowRunRecord {
  version: 1;
  runId: string;
  name: string;
  workspaceId: string;
  parentRunId?: string;
  depth: number;
  status: WorkflowRunStatus;
  args: Record<string, unknown>;
  /** 启动时 graph.json 的内容指纹；续跑时不一致则标记中断 */
  fingerprint: string;
  /** Historical runs can predate the launch authorization receipt. */
  authorization?: WorkflowExecutionAuthorization;
  maxDelegates: number;
  maxHours: number;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  /** 当前在等什么（一行描述，给 workflow.get 与面板看） */
  waiting?: string;
  pendingAsk?: WorkflowPendingAsk;
  log: WorkflowLogEntry[];
  /** 自动记账：记账键 → 该步结果 */
  memo: Record<string, unknown>;
  delegates: number;
  /** 等人答复累计毫秒（不计入存活时长） */
  humanWaitMs: number;
  humanWaitSince?: number;
  /** 进程重启后被续跑的次数 */
  resumes: number;
  /** 怎么起的：人/调度手动、定时、事件 */
  trigger?: WorkflowRunTrigger;
  /** 本 run 派出的会话 id（取消时可一并关闭；其事件不触发工作流） */
  sessions?: string[];
  /** 本 run 派活落表的任务 id */
  tasks?: string[];
  result?: unknown;
  error?: string;
  graph?: WorkflowGraphSnapshot;
  /** Old runs without a marker finish with their original Worker reply contract. */
  workerOutputProtocol?: 'explicit-v1';
}

export type WorkflowRunTrigger = 'manual' | 'schedule' | 'event';

function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === 'string' && !!x);
  return out.length ? out : undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, dflt: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : dflt;
}

export function parseWorkflowExecutionAuthorization(value: unknown, fingerprint: string): WorkflowExecutionAuthorization | undefined {
  if (!isObj(value) || !/^[a-f0-9]{16}$/.test(fingerprint) || value.fingerprint !== fingerprint) return;
  if (value.source === 'existing-trust') return { source: value.source, fingerprint };
  if (value.source === 'user-confirmed' && typeof value.approvalId === 'string' && /^[a-z0-9-]{1,80}$/i.test(value.approvalId)) {
    return { source: value.source, fingerprint, approvalId: value.approvalId };
  }
}

/** 读盘宽容解析：关键字段缺失返回 null（坏记录跳过，不挡其它 run） */
export function parseWorkflowRunRecord(raw: unknown): (WorkflowRunRecord & { graph: WorkflowGraphSnapshot }) | null {
  let o: unknown = raw;
  if (typeof raw === 'string') {
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isObj(o)) return null;
  const runId = typeof o.runId === 'string' ? o.runId : '';
  const name = typeof o.name === 'string' ? o.name : '';
  const workspaceId = typeof o.workspaceId === 'string' ? o.workspaceId : '';
  const status = o.status as WorkflowRunStatus;
  if (!runId || !name || !workspaceId || !(WORKFLOW_RUN_STATUSES as readonly string[]).includes(status)) return null;
  if (o.workerOutputProtocol !== undefined && o.workerOutputProtocol !== 'explicit-v1') return null;
  const pa = isObj(o.pendingAsk) ? o.pendingAsk : undefined;
  const pendingAsk: WorkflowPendingAsk | undefined =
    pa && typeof pa.askId === 'string' && typeof pa.key === 'string' && typeof pa.question === 'string'
      ? {
          askId: pa.askId,
          key: pa.key,
          to: pa.to === 'human' ? 'human' : 'scheduler',
          question: pa.question,
          ...(Array.isArray(pa.options) ? { options: pa.options.filter((x): x is string => typeof x === 'string') } : {}),
          ...(pa.multi === true ? { multi: true } : {}),
          since: num(pa.since, Date.now())
        }
      : undefined;
  const startedAt = num(o.startedAt, 0);
  const graph = parseWorkflowGraphSnapshot(o.graph, runId);
  if (!graph) return null;
  const fingerprint = typeof o.fingerprint === 'string' ? o.fingerprint : '';
  const authorization = parseWorkflowExecutionAuthorization(o.authorization, fingerprint);
  return {
    version: 1,
    runId,
    name,
    workspaceId,
    ...(typeof o.parentRunId === 'string' && o.parentRunId ? { parentRunId: o.parentRunId } : {}),
    depth: num(o.depth, 0),
    status,
    args: isObj(o.args) ? o.args : {},
    fingerprint,
    ...(authorization ? { authorization } : {}),
    maxDelegates: num(o.maxDelegates, WORKFLOW_LIMITS.defaultMaxDelegates),
    maxHours: num(o.maxHours, WORKFLOW_LIMITS.defaultMaxHours),
    startedAt,
    updatedAt: num(o.updatedAt, startedAt),
    ...(typeof o.endedAt === 'number' ? { endedAt: o.endedAt } : {}),
    ...(typeof o.waiting === 'string' && o.waiting ? { waiting: o.waiting } : {}),
    ...(pendingAsk ? { pendingAsk } : {}),
    log: Array.isArray(o.log)
      ? o.log.filter((e): e is WorkflowLogEntry => isObj(e) && typeof e.text === 'string' && typeof e.ts === 'number')
      : [],
    memo: isObj(o.memo) ? o.memo : {},
    delegates: num(o.delegates, 0),
    humanWaitMs: num(o.humanWaitMs, 0),
    ...(typeof o.humanWaitSince === 'number' ? { humanWaitSince: o.humanWaitSince } : {}),
    resumes: num(o.resumes, 0),
    ...(o.trigger === 'manual' || o.trigger === 'schedule' || o.trigger === 'event' ? { trigger: o.trigger } : {}),
    ...(strList(o.sessions) ? { sessions: strList(o.sessions) } : {}),
    ...(strList(o.tasks) ? { tasks: strList(o.tasks) } : {}),
    ...('result' in o ? { result: o.result } : {}),
    ...(typeof o.error === 'string' ? { error: o.error } : {}),
    ...(o.workerOutputProtocol ? { workerOutputProtocol: o.workerOutputProtocol } : {}),
    graph
  };
}

/** 命令节点的日志行只记程序名与参数段数：run 日志会持久化并回传调度模型，参数里可能有密钥 */
export function workflowRunCommandLog(cmd: string, args: readonly string[]): string {
  const parts = args.length ? [cmd.trim(), ...args] : cmd.trim().split(/\s+/);
  const program = parts[0] ?? '';
  const rest = parts.length - 1;
  return rest > 0 ? `命令：${program}（${rest} 段参数不落日志）` : `命令：${program}`;
}

export function appendWorkflowLog(rec: WorkflowRunRecord, ts: number, text: string): void {
  const t = String(text).replace(/\s+/g, ' ').trim().slice(0, WORKFLOW_LIMITS.logTextMax);
  if (!t) return;
  rec.log.push({ ts, text: t });
  if (rec.log.length > WORKFLOW_LIMITS.logMax) rec.log.splice(0, rec.log.length - WORKFLOW_LIMITS.logMax);
}

// ---------------------------------------------------------------------------
// 自动记账键
// ---------------------------------------------------------------------------

/** 键序稳定的 JSON（对象键排序），同内容不同键序得同一串 */
export function stableStringify(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}

/** FNV-1a 32 位（记账键只需区分同一 run 内的步骤，不做安全用途） */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** delegate 记账占位：已发出派活但结果未落盘（崩溃重跑时据此按会话创建标识找回，不重复派） */
export const WORKFLOW_MEMO_PENDING = '__pending';

/** 派活的确定性创建标识：同一 run 同一步重跑得同一个 id，会话元数据里查得到即说明已派过 */
export function workflowDelegateTaskId(runId: string, memoKey: string): string {
  return `wf-${fnv1a(`${runId}\n${memoKey}`)}${fnv1a(`${memoKey}\n${runId}`)}`;
}

/**
 * 运行记录保留：已结束的顶层 run 按结束时间保留最近 keep 条，且结束超过 maxAgeMs 的删除；
 * 子 run 跟随父 run（父仍活跃的不删；父被删或已不在时按同样的时长规则）。返回要删的 runId。
 */
export function selectWorkflowRunsToPrune(
  records: WorkflowRunRecord[],
  now: number,
  opts: { keep?: number; maxAgeMs?: number } = {}
): string[] {
  const keep = opts.keep ?? WORKFLOW_LIMITS.runRetainCount;
  const maxAgeMs = opts.maxAgeMs ?? WORKFLOW_LIMITS.runRetainMs;
  const byId = new Map(records.map((r) => [r.runId, r]));
  const endedAt = (r: WorkflowRunRecord): number => r.endedAt ?? r.updatedAt;
  const prune = new Set<string>();
  const top = records
    .filter((r) => !r.parentRunId && !isWorkflowRunActive(r.status))
    .sort((a, b) => endedAt(b) - endedAt(a));
  top.forEach((r, i) => {
    if (i >= keep || now - endedAt(r) > maxAgeMs) prune.add(r.runId);
  });
  for (const r of records) {
    if (!r.parentRunId || isWorkflowRunActive(r.status)) continue;
    const parent = byId.get(r.parentRunId);
    if (parent && isWorkflowRunActive(parent.status)) continue;
    if ((parent && prune.has(parent.runId)) || (!parent && now - endedAt(r) > maxAgeMs)) prune.add(r.runId);
  }
  return [...prune];
}

function workflowClockEnd(rec: WorkflowRunRecord, now: number): number {
  return isWorkflowRunActive(rec.status) ? now : rec.endedAt ?? rec.updatedAt;
}

/** Budget clock: approval, pauses and downtime are part of elapsed wall time. */
export function workflowElapsedMs(rec: WorkflowRunRecord, now: number): number {
  return Math.max(0, workflowClockEnd(rec, now) - rec.startedAt);
}

/** Active time excludes human answers and credited downtime. */
export function workflowActiveMs(rec: WorkflowRunRecord, now: number): number {
  const end = workflowClockEnd(rec, now);
  const waiting = rec.humanWaitSince !== undefined ? Math.max(0, end - rec.humanWaitSince) : 0;
  return Math.max(0, end - rec.startedAt - rec.humanWaitMs - waiting);
}

// ---------------------------------------------------------------------------
// waitFor
// ---------------------------------------------------------------------------

export function parseWaitMatch(raw: unknown): { match?: PolicyMatch; errors: string[] } {
  const errors: string[] = [];
  const match = parsePolicyMatch(raw, 'waitFor', errors);
  if (!match) return { errors };
  if (!match.kind) return { errors: ['waitFor 的 match 必须写 kind（如 phase / fact）'] };
  return { match, errors };
}

export function matchWaitEvent(match: PolicyMatch, view: PolicyEventView): boolean {
  return matchPolicyRule(match, view);
}

function oneOf(v: string | string[] | undefined): string[] | undefined {
  if (v === undefined) return undefined;
  return (Array.isArray(v) ? v : [v]).map((x) => x.trim().toLowerCase());
}

/** 先查现状（会话相位）：match 为 kind 含 phase + 单个 sessionId + trigger，会话当前相位已命中就不用等 */
export function phaseSnapshotSatisfies(match: PolicyMatch, session: { id: string; phase: string }): boolean {
  const kinds = oneOf(match.kind as string | string[] | undefined);
  const ids = oneOf(match.sessionId);
  const trig = oneOf(match.trigger);
  if (!kinds?.includes('phase') || !ids || !trig) return false;
  return ids.includes(session.id.toLowerCase()) && trig.includes(session.phase.toLowerCase());
}

/** match 指向的单个会话 id（相位快照用） */
export function waitMatchSessionId(match: PolicyMatch): string | undefined {
  const ids = match.sessionId === undefined ? [] : Array.isArray(match.sessionId) ? match.sessionId : [match.sessionId];
  return ids.length === 1 ? ids[0] : undefined;
}

export function describeWaitMatch(match: PolicyMatch): string {
  return Object.entries(match)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v)}`)
    .join(' ');
}

// ---------------------------------------------------------------------------
// 问人
// ---------------------------------------------------------------------------

export function buildHumanAskMapped(name: string, ask: WorkflowPendingAsk): CursorAskQuestionMapped {
  return {
    questions: [
      {
        id: 'answer',
        question: ask.question,
        header: `工作流 ${name}`,
        ...(ask.options?.length ? { options: ask.options.map((label) => ({ label })) } : {}),
        ...(ask.multi ? { multiSelect: true } : {})
      }
    ]
  };
}

/** 问题卡作答 → 决策节点拿到的答案：单选为字符串，multi 为字符串数组；自定义作答并入。
 *  空选（含 multi）一律算未作答，与工作流面板禁止空提交一致。 */
export function humanAnswerFromOutcome(
  outcome: { kind: 'answered'; answers: Array<{ id: string; selected: string[]; custom?: string }> } | { kind: 'aborted' },
  ask: WorkflowPendingAsk
): { ok: true; answer: string | string[] } | { ok: false } {
  if (outcome.kind !== 'answered') return { ok: false };
  const a = outcome.answers.find((x) => x.id === 'answer') ?? outcome.answers[0];
  if (!a) return { ok: false };
  const picked = [...a.selected];
  const custom = a.custom?.trim();
  if (custom) picked.push(custom);
  if (!picked.length) return { ok: false };
  return { ok: true, answer: ask.multi ? picked : picked[0]! };
}

// ---------------------------------------------------------------------------
// 给调度看的 run 概览
// ---------------------------------------------------------------------------

export function describeWorkflowRun(rec: WorkflowRunRecord, now: number, opts: { logTail?: number } = {}): Record<string, unknown> {
  const tail = opts.logTail ?? 10;
  const activeMs = workflowActiveMs(rec, now);
  return {
    runId: rec.runId,
    name: rec.name,
    status: rec.status,
    ...(rec.authorization ? { authorization: rec.authorization } : {}),
    ...(rec.graph ? { graphStatus: rec.graph.status } : {}),
    ...(rec.parentRunId ? { parentRunId: rec.parentRunId } : {}),
    ...(rec.trigger && rec.trigger !== 'manual' ? { trigger: rec.trigger } : {}),
    ...(rec.waiting ? { waiting: rec.waiting } : {}),
    ...(rec.sessions?.length ? { sessions: rec.sessions } : {}),
    ...(rec.pendingAsk
      ? {
          pendingAsk: {
            askId: rec.pendingAsk.askId,
            to: rec.pendingAsk.to,
            question: rec.pendingAsk.question,
            ...(rec.pendingAsk.options ? { options: rec.pendingAsk.options } : {}),
            ...(rec.pendingAsk.multi ? { multi: true } : {})
          }
        }
      : {}),
    args: rec.args,
    delegates: `${rec.delegates}/${rec.maxDelegates}`,
    elapsedMs: workflowElapsedMs(rec, now),
    activeMs,
    activeMinutes: Math.round(activeMs / 60_000),
    maxHours: rec.maxHours,
    startedAt: rec.startedAt,
    updatedAt: rec.updatedAt,
    ...(rec.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
    ...(rec.resumes ? { resumes: rec.resumes } : {}),
    ...(tail > 0 && rec.log.length ? { log: rec.log.slice(-tail) } : {}),
    ...('result' in rec ? { result: rec.result } : {}),
    ...(rec.error ? { error: rec.error } : {})
  };
}

// ---------------------------------------------------------------------------
// 触发状态（.muster/scheduler/workflow-triggers.json）
// ---------------------------------------------------------------------------

export interface WorkflowTriggerEntry {
  /** 定时基准：某指纹已信任后首次看到的时刻（改内容 / 重新信任即重置，不补跑信任前的时段） */
  anchorAt?: number;
  anchorFingerprint?: string;
  lastFiredAt?: number;
  lastEventAt?: number;
  /** 已为该指纹报过 trigger_blocked（每个指纹只报一次） */
  blockedFingerprint?: string;
  lastSkip?: { at: number; reason: string };
  /** 用户在面板停用了触发（文件不动，可随时恢复） */
  disabled?: boolean;
  /** Each scheduled node's latest compatible successful Worker, independent of run history retention. */
  workerSessions?: Record<string, { sessionId: string; signature: string; finishedAt: number }>;
}

export type WorkflowTriggerState = Record<string, WorkflowTriggerEntry>;

export function parseWorkflowTriggerState(raw: unknown): WorkflowTriggerState {
  let o: unknown = raw;
  if (typeof raw === 'string') {
    try {
      o = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!isObj(o)) return {};
  const out: WorkflowTriggerState = {};
  for (const [name, v] of Object.entries(o)) {
    if (!WORKFLOW_NAME_RE.test(name) || !isObj(v)) continue;
    const e: WorkflowTriggerEntry = {};
    for (const k of ['anchorAt', 'lastFiredAt', 'lastEventAt'] as const) if (typeof v[k] === 'number') e[k] = v[k] as number;
    for (const k of ['anchorFingerprint', 'blockedFingerprint'] as const) if (typeof v[k] === 'string') e[k] = v[k] as string;
    const s = v.lastSkip;
    if (isObj(s) && typeof s.at === 'number' && typeof s.reason === 'string') e.lastSkip = { at: s.at, reason: s.reason };
    if (v.disabled === true) e.disabled = true;
    if (isObj(v.workerSessions)) {
      const sessions = Object.entries(v.workerSessions).flatMap(([key, candidate]) =>
        /^[a-f0-9]{64}$/.test(key) && isObj(candidate) && typeof candidate.sessionId === 'string' && candidate.sessionId.trim() &&
        candidate.sessionId.length <= 200 && typeof candidate.signature === 'string' && /^[a-f0-9]{64}$/.test(candidate.signature) &&
        typeof candidate.finishedAt === 'number' && Number.isFinite(candidate.finishedAt) && candidate.finishedAt >= 0
          ? [[key, { sessionId: candidate.sessionId, signature: candidate.signature, finishedAt: candidate.finishedAt }] as const] : []);
      if (sessions.length) e.workerSessions = Object.fromEntries(sessions.sort((a, b) => b[1].finishedAt - a[1].finishedAt).slice(0, 4096));
    }
    out[name] = e;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 面板视图（主进程组装，渲染层 import type）
// ---------------------------------------------------------------------------

export type WorkflowTrustState = 'trusted' | 'changed' | 'never';

export interface WorkflowOverviewItem {
  name: string;
  description?: string;
  args?: string[];
  fingerprint: string;
  trust: WorkflowTrustState;
  schedule?: string;
  on?: string;
  cooldownMin?: number;
  triggersDisabled?: boolean;
  nextDueAt?: number;
  lastFiredAt?: number;
  lastSkip?: { at: number; reason: string };
  errors?: string[];
  warnings?: string[];
  graphArchitecture?: WorkflowGraphSnapshot['definition']['architecture'];
}

export interface WorkflowDefinitionTopology {
  nodes: Array<Pick<WorkflowGraphNode, 'id' | 'name' | 'type' | 'roleId' | 'groupId'> &
    Pick<NonNullable<WorkflowGraphNode['config']>, 'predicate' | 'policy' | 'quorum'>>;
  edges: WorkflowGraphEdge[];
  roles: Pick<WorkflowGraphRole, 'id' | 'name'>[];
}

export type WorkflowDefinitionTrustOperation = { nodeId: string; name: string; bindings?: Record<string, string> } & (
  { type: 'command'; command: string; args?: string[]; cwd?: string }
  | { type: 'tool'; tool: string; params?: Record<string, unknown> }
  | { type: 'workflow'; workflow: string; params?: Record<string, unknown> }
);

export function workflowDefinitionTrustOperations(nodes: readonly WorkflowGraphNode[]): WorkflowDefinitionTrustOperation[] {
  return nodes.flatMap((node): WorkflowDefinitionTrustOperation[] => {
    const { type, config } = node;
    if (!config) return [];
    const identity = { nodeId: node.id, name: node.name, bindings: config.bindings };
    if (type === 'command' && config.command) return [{ ...identity, type, command: config.command, args: config.args, cwd: config.cwd }];
    if (type === 'tool' && config.tool) return [{ ...identity, type, tool: config.tool, params: config.params }];
    if (type === 'workflow' && config.workflow) return [{ ...identity, type, workflow: config.workflow, params: config.params }];
    return [];
  });
}

export interface WorkflowDefinitionDetails {
  definition: WorkflowOverviewItem | null;
  inputs: NonNullable<WorkflowGraphDefinition['inputs']>;
  schedule: string;
  scheduleSessionMode?: WorkflowScheduleSessionMode;
  runs: WorkflowNavigationRun[];
  topology?: WorkflowDefinitionTopology;
  nodes?: WorkflowDefinitionEditableNode[];
  roles?: WorkflowGraphRole[];
  trustOperations?: WorkflowDefinitionTrustOperation[];
}

export type WorkflowDefinitionEditableNode = {
  id: string;
  name: string;
} & ({
  type: 'agent' | 'repeat';
  task: string;
  isolate: boolean;
  roleId?: string;
  routing?: WorkflowGraphWorkerRouting;
} | {
  type: 'approval' | 'decision';
  question: string;
});

/** Only fixed questions and Worker launch fields participate in the desktop editor. */
export function workflowDefinitionEditableNode(node: WorkflowGraphNode): WorkflowDefinitionEditableNode | undefined {
  const { id, name, type } = node;
  if ((type === 'agent' || type === 'repeat') && node.task !== undefined && node.isolate !== undefined) {
    return { id, name, type, task: node.task, isolate: node.isolate,
      ...(node.roleId === undefined ? {} : { roleId: node.roleId }), ...(node.routing ? { routing: node.routing } : {}) };
  }
  if ((type === 'approval' || type === 'decision') && !node.config?.bindings?.question && node.config?.question !== undefined) {
    return { id, name, type, question: node.config.question };
  }
  return undefined;
}

export interface WorkflowDefinitionNodeEdit {
  task?: string;
  isolate?: boolean;
  routing?: WorkflowGraphWorkerRouting | null;
  question?: string;
}

export interface WorkflowDefinitionRoleEdit {
  responsibility?: string;
  routing?: WorkflowGraphWorkerRouting | null;
}

export interface WorkflowDefinitionUpdate {
  fingerprint: string;
  displayName: string;
  schedule: string;
  scheduleSessionMode?: WorkflowScheduleSessionMode;
  inputDefaults: Record<string, { value: unknown } | { remove: true }>;
  nodeEdits?: Record<string, WorkflowDefinitionNodeEdit>;
  roleEdits?: Record<string, WorkflowDefinitionRoleEdit>;
}

export interface WorkflowRunView {
  runId: string;
  name: string;
  status: WorkflowRunStatus;
  trigger?: WorkflowRunTrigger;
  parentRunId?: string;
  waiting?: string;
  pendingAsk?: {
    askId: string; to: 'scheduler' | 'human'; question: string; options?: string[]; multi?: boolean;
    nodeId?: string; attemptId?: string;
  };
  delegates: string;
  activeMinutes: number;
  elapsedMs?: number;
  activeMs?: number;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  sessions?: string[];
  log: WorkflowLogEntry[];
  result?: unknown;
  error?: string;
  graph?: WorkflowGraphSnapshot;
  graphStatus?: WorkflowGraphSnapshot['status'];
  graphVersionId?: string;
  report?: WorkflowRunReport;
}

export type WorkflowUnavailableDescendant = { runId: string; parentRunId: string; reason: 'corrupt' | 'missing' };
export type WorkflowRunDetails = {
  run: WorkflowRunView;
  descendants: WorkflowRunView[];
  unavailableDescendants?: WorkflowUnavailableDescendant[];
};
export type WorkflowRunDetailsResult = WorkflowRunDetails | { status: 'corrupt' } | null;

export interface WorkflowOverview {
  workflows: WorkflowOverviewItem[];
  active: WorkflowRunView[];
  recent: WorkflowRunView[];
}

export function workflowRunView(rec: WorkflowRunRecord, now: number, logTail = 30, includeGraph = false): WorkflowRunView {
  const pa = rec.pendingAsk;
  const approvalAttempt = includeGraph && pa?.to === 'human' && rec.graph
    ? waitingWorkflowApprovals(rec.graph).find(({ attempt }) => workflowApprovalAskKey(attempt.creationKey) === pa.key)
    : undefined;
  const activeMs = workflowActiveMs(rec, now);
  return {
    runId: rec.runId,
    name: rec.name,
    status: rec.status,
    ...(rec.trigger ? { trigger: rec.trigger } : {}),
    ...(rec.parentRunId ? { parentRunId: rec.parentRunId } : {}),
    ...(rec.waiting ? { waiting: rec.waiting } : {}),
    ...(pa
      ? {
          pendingAsk: {
            askId: pa.askId,
            to: pa.to,
            question: pa.question,
            ...(pa.options ? { options: pa.options } : {}),
            ...(pa.multi ? { multi: true } : {}),
            ...(approvalAttempt ? { nodeId: approvalAttempt.nodeId, attemptId: approvalAttempt.attempt.id } : {})
          }
        }
      : {}),
    delegates: `${rec.delegates}/${rec.maxDelegates}`,
    elapsedMs: workflowElapsedMs(rec, now),
    activeMs,
    activeMinutes: Math.round(activeMs / 60_000),
    startedAt: rec.startedAt,
    updatedAt: rec.updatedAt,
    ...(rec.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
    ...(rec.sessions?.length ? { sessions: rec.sessions } : {}),
    log: logTail > 0 ? rec.log.slice(-logTail) : [],
    ...('result' in rec ? { result: rec.result } : {}),
    ...(rec.error ? { error: rec.error } : {}),
    ...(rec.graph ? { graphStatus: rec.graph.status, graphVersionId: rec.fingerprint } : {}),
    ...(includeGraph && rec.graph ? { graph: rec.graph } : {})
  };
}

// ---------------------------------------------------------------------------
// 路径匹配
// ---------------------------------------------------------------------------

/** 简易 glob → 正则（`**` 跨目录、`*` `?` 不跨 `/`、`{a,b}` 任一）；路径分隔统一为 `/` */
export function globToRegExp(pattern: string): RegExp {
  const p = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  let inBrace = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        const slashAfter = p[i + 2] === '/';
        re += slashAfter ? '(?:.*/)?' : '.*';
        i += slashAfter ? 2 : 1;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      inBrace = true;
      re += '(?:';
    } else if (c === '}' && inBrace) {
      inBrace = false;
      re += ')';
    } else if (c === ',' && inBrace) {
      re += '|';
    } else {
      re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`, 'i');
}

export function formatWorkflowEventDetail(name: string, runId: string, text: string): string {
  return `${name}（${runId}）${text}`;
}
