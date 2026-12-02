/**
 * 工作流定义发现与 run 记录持久化。
 * 定义：`.muster/workflows/<name>/graph.json`（进仓，人和调度都能写）。
 * run 记录：`.muster/scheduler/workflow-runs/<runId>.json`（本机状态，scheduler/ 已被 gitignore）。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeJsonAtomicSync } from '../atomicJson';
import { assertWorkflowGraph, workflowGraphInputs, type WorkflowGraphDefinition, type WorkflowGraphNode, type WorkflowGraphRole } from '../../shared/workflowGraph';
import { optionObject } from '../../shared/workerTargetConfig';
import { WORKFLOW_GRAPH_FILE as GRAPH_FILE } from '../../shared/workflowCommand';
import {
  parseWorkflowSchedule,
  parseWorkflowOn,
  parseWorkflowRunRecord,
  parseWorkflowTriggerState,
  WORKFLOW_NAME_RE,
  WORKFLOW_RUNS_DIR,
  WORKFLOW_TRIGGER_STATE_FILE,
  WORKFLOWS_DIR,
  WORKFLOW_LIMITS,
  stableStringify,
  workflowDefinitionEditableNode,
  type WorkflowDef,
  type WorkflowDefinitionNodeEdit,
  type WorkflowDefinitionRoleEdit,
  type WorkflowDefinitionUpdate,
  type WorkflowRunRecord,
  type WorkflowTriggerState
} from '../../shared/workflow';

function relToAbs(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'));
}

export function workflowsDir(root: string): string {
  return relToAbs(root, WORKFLOWS_DIR);
}

export function workflowRunsDir(root: string): string {
  return relToAbs(root, WORKFLOW_RUNS_DIR);
}

/** Independent failure record: overrides an older runnable checkpoint after a failed write. */
function workflowFailuresDir(root: string): string {
  return path.join(path.dirname(workflowRunsDir(root)), 'workflow-failures');
}

export function writeRunFailure(root: string, rec: WorkflowRunRecord): void {
  writeJsonAtomicSync(path.join(workflowFailuresDir(root), `${rec.runId}.json`), rec);
}

interface LoadedWorkflowGraph {
  definition: WorkflowGraphDefinition;
  versionId: string;
}

export interface LoadedWorkflow {
  name: string;
  dir: string;
  graphPath: string;
  def?: WorkflowDef;
  graph?: LoadedWorkflowGraph;
  /** graph.json 的内容指纹（sha256 前 16 位）；文件缺失时为空串 */
  fingerprint: string;
  errors: string[];
  warnings: string[];
}

export function workflowFingerprint(namespace: string, content: string): string {
  return createHash('sha256').update(namespace).update('\0').update(content).digest('hex').slice(0, 16);
}

const MAX_GRAPH_BYTES = 512 * 1024;

export function readWorkflowGraph(file: string, name: string): LoadedWorkflowGraph {
  const entry = fs.lstatSync(file);
  if (!entry.isFile()) throw new Error('工作流定义必须是普通文件');
  if (entry.size > MAX_GRAPH_BYTES) throw new Error('工作流定义超过 512 KB');
  const definition: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  assertWorkflowGraph(definition);
  if (definition.id !== name) throw new Error('工作流 ID 必须与目录名一致');
  return { definition, versionId: workflowFingerprint('graph.v1', stableStringify(definition)) };
}

export function loadWorkflow(root: string, name: string): LoadedWorkflow {
  const dir = path.join(workflowsDir(root), name);
  const graphPath = path.join(dir, GRAPH_FILE);
  const base: LoadedWorkflow = { name, dir, graphPath, fingerprint: '', errors: [], warnings: [] };
  if (!WORKFLOW_NAME_RE.test(name)) {
    return { ...base, errors: [`工作流名「${name}」不合法（小写字母、数字、连字符）`] };
  }
  if (fs.existsSync(graphPath)) {
    try {
      const graph = readWorkflowGraph(graphPath, name);
      const { definition } = graph;
      const args = (definition.inputs ?? []).map(input => ({ name: input.name, optional: !input.required || input.default !== undefined }));
      const required = args.filter(input => !input.optional).map(input => input.name);
      const warnings: string[] = [];
      let schedule: WorkflowDef['schedule'];
      let on: WorkflowDef['on'];
      const triggers = definition.triggers;
      if (triggers?.schedule?.trim()) {
        const parsed = parseWorkflowSchedule(triggers.schedule);
        if (parsed.error) warnings.push(`schedule 未生效：${parsed.error}`);
        else if (required.length) warnings.push(`schedule 未生效：定时触发不带参数，但声明了必填参数 ${required.join(', ')}`);
        else schedule = parsed.schedule;
      }
      if (triggers?.on) {
        const parsed = parseWorkflowOn(JSON.stringify(triggers.on));
        if (parsed.error) warnings.push(`on 未生效：${parsed.error}`);
        else if (required.some(name => name !== 'event')) {
          warnings.push(`on 未生效：事件触发只传 event 参数，但声明了必填参数 ${required.filter(name => name !== 'event').join(', ')}`);
        } else on = parsed.match;
      }
      let cooldownMin: number = WORKFLOW_LIMITS.defaultCooldownMin;
      if (triggers?.cooldownMinutes !== undefined) {
        const value = triggers.cooldownMinutes;
        if (Number.isFinite(value) && value >= 1) cooldownMin = Math.floor(value);
        else warnings.push(`cooldownMinutes=${value} 不是 ≥1 的分钟数，按默认 ${WORKFLOW_LIMITS.defaultCooldownMin}`);
      }
      return {
        ...base, graph, fingerprint: graph.versionId, warnings,
        def: {
          name, description: definition.name,
          args,
          maxDelegates: WORKFLOW_LIMITS.ceilingMaxDelegates,
          maxHours: definition.budget.maxDurationMs / 3_600_000,
          ...(schedule ? { schedule } : {}),
          ...(on ? { on } : {}),
          cooldownMin
        }
      };
    } catch (error) {
      return { ...base, errors: [error instanceof Error ? error.message : String(error)] };
    }
  }
  return { ...base, errors: [`找不到 ${WORKFLOWS_DIR}/${name}/${GRAPH_FILE}`] };
}

/** 扫描工作流目录：每个含 graph.json 的子目录一条（坏定义也列出，带 errors） */
export function listWorkflows(root: string): LoadedWorkflow[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(workflowsDir(root), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(workflowsDir(root), e.name, GRAPH_FILE)))
    .map((e) => loadWorkflow(root, e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Cheap change detection for external definition edits, including newly created workflow folders. */
export async function workflowCatalogSignature(root: string): Promise<string> {
  const directory = workflowsDir(root);
  const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => []);
  const present = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async entry => {
    const file = path.join(directory, entry.name, GRAPH_FILE);
    const info = await fs.promises.lstat(file, { bigint: true }).catch(() => null);
    return info ? `${entry.name}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : null;
  }));
  return present.filter(entry => entry !== null).sort().join('\n');
}

function applyDefinitionEdits<Item extends { id: string }, Edit>(
  items: Item[], edits: Record<string, Edit>, kind: string, apply: (item: Item, edit: Edit) => Item
): Item[] {
  if (!optionObject(edits)) throw new Error(`工作流${kind}配置不合法`);
  const remaining = new Map(Object.entries(edits));
  const updated = items.map(item => {
    if (!remaining.has(item.id)) return item;
    const edit = remaining.get(item.id)!;
    remaining.delete(item.id);
    if (!optionObject(edit)) throw new Error(`工作流${kind}配置不合法：${item.id}`);
    return apply(item, edit);
  });
  if (remaining.size) throw new Error(`找不到工作流${kind}：${[...remaining.keys()].join('、')}`);
  return updated;
}

function requiredPrompt(value: unknown, label: string, max?: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`);
  if (max !== undefined && value.trim().length > max) throw new Error(`${label}超过 ${max} 字符`);
  return value;
}

function applyRoutingEdit(item: WorkflowGraphNode | WorkflowGraphRole, edit: WorkflowDefinitionNodeEdit | WorkflowDefinitionRoleEdit): void {
  if (!Object.hasOwn(edit, 'routing')) return;
  if (edit.routing === null) delete item.routing;
  else if (edit.routing === undefined) throw new Error(`工作流路由不合法：${item.id}`);
  else item.routing = edit.routing;
}

function applyNodeEdit(node: WorkflowGraphNode, edit: WorkflowDefinitionNodeEdit): WorkflowGraphNode {
  const editable = workflowDefinitionEditableNode(node);
  if (!editable) throw new Error(`工作流节点不支持编辑：${node.id}`);
  const worker = editable.type === 'agent' || editable.type === 'repeat';
  const allowed = worker ? ['task', 'isolate', 'routing'] : ['question'];
  if (Object.keys(edit).some(key => !allowed.includes(key))) throw new Error(`工作流节点配置不合法：${node.id}`);
  const next = { ...node };
  if (Object.hasOwn(edit, 'task')) next.task = requiredPrompt(edit.task, `节点 ${node.id} 的提示词`);
  if (Object.hasOwn(edit, 'isolate')) {
    if (typeof edit.isolate !== 'boolean') throw new Error(`工作流节点隔离配置不合法：${node.id}`);
    next.isolate = edit.isolate;
  }
  if (Object.hasOwn(edit, 'question')) {
    next.config = { ...node.config, question: requiredPrompt(edit.question, `节点 ${node.id} 的问题`, WORKFLOW_LIMITS.questionMax) };
  }
  applyRoutingEdit(next, edit);
  return next;
}

function applyRoleEdit(role: WorkflowGraphRole, edit: WorkflowDefinitionRoleEdit): WorkflowGraphRole {
  if (Object.keys(edit).some(key => key !== 'responsibility' && key !== 'routing')) throw new Error(`工作流角色配置不合法：${role.id}`);
  const next = { ...role };
  if (Object.hasOwn(edit, 'responsibility')) next.responsibility = requiredPrompt(edit.responsibility, `角色 ${role.id} 的职责`);
  applyRoutingEdit(next, edit);
  return next;
}

/** Change only the user-facing configuration of an existing declaration. */
export function updateWorkflowDefinition(root: string, name: string, edit: WorkflowDefinitionUpdate): boolean {
  if (!WORKFLOW_NAME_RE.test(name)) throw new Error('工作流名不合法');
  if (!edit || typeof edit.fingerprint !== 'string' || !edit.fingerprint || typeof edit.displayName !== 'string' || !edit.displayName.trim() ||
      typeof edit.schedule !== 'string' || !edit.inputDefaults || typeof edit.inputDefaults !== 'object' || Array.isArray(edit.inputDefaults) ||
      (edit.scheduleSessionMode !== undefined && edit.scheduleSessionMode !== 'new' && edit.scheduleSessionMode !== 'reuse') ||
      Object.keys(edit).some(key => !['fingerprint', 'displayName', 'schedule', 'scheduleSessionMode', 'inputDefaults', 'nodeEdits', 'roleEdits'].includes(key))) {
    throw new Error('工作流配置不合法');
  }
  const graphPath = path.join(workflowsDir(root), name, GRAPH_FILE);
  if (!fs.existsSync(graphPath)) throw new Error('工作流定义已变化，请刷新后重试');
  const expected = path.join(workflowsDir(fs.realpathSync(root)), name, GRAPH_FILE);
  function verifyPath(): void {
    if (path.relative(expected, fs.realpathSync(graphPath))) throw new Error('工作流定义必须位于当前工作区目录');
  }
  verifyPath();
  const wf = loadWorkflow(root, name);
  if (!wf.graph || wf.fingerprint !== edit.fingerprint) throw new Error('工作流定义已变化，请刷新后重试');
  const current = wf.graph.definition;
  const definition = { ...current, name: edit.displayName.trim() };
  if (edit.nodeEdits !== undefined) definition.nodes = applyDefinitionEdits(current.nodes, edit.nodeEdits, '节点', applyNodeEdit);
  if (edit.roleEdits !== undefined) {
    const roles = applyDefinitionEdits(current.roles ?? [], edit.roleEdits, '角色', applyRoleEdit);
    if (current.roles || roles.length) definition.roles = roles;
  }
  const changes = new Map(Object.entries(edit.inputDefaults));
  if (changes.size) {
    definition.inputs = (current.inputs ?? []).map(input => {
      if (!changes.has(input.name)) return input;
      const change = changes.get(input.name);
      changes.delete(input.name);
      if (!change || typeof change !== 'object' || Array.isArray(change) || Object.keys(change).length !== 1) throw new Error(`默认值配置不合法：${input.name}`);
      const next = { ...input };
      if ('remove' in change && change.remove === true) {
        delete next.default;
      } else if ('value' in change) {
        const serialized = JSON.stringify(change.value);
        if (serialized === undefined || !isDeepStrictEqual(change.value, JSON.parse(serialized))) throw new Error(`默认值必须是有效 JSON：${input.name}`);
        next.default = change.value;
        workflowGraphInputs({ ...current, inputs: [next] }, {});
      } else {
        throw new Error(`默认值配置不合法：${input.name}`);
      }
      return next;
    });
    if (changes.size) throw new Error(`找不到工作流输入：${[...changes.keys()].join('、')}`);
  }
  const schedule = edit.schedule.trim();
  const scheduleChanged = schedule !== (current.triggers?.schedule?.trim() ?? '');
  const currentSessionMode = current.triggers?.scheduleSessionMode;
  const sessionModeChanged = schedule ? edit.scheduleSessionMode !== undefined && edit.scheduleSessionMode !== (currentSessionMode ?? 'new')
    : currentSessionMode !== undefined;
  const required = (definition.inputs ?? []).filter(input => input.required && input.default === undefined).map(input => input.name);
  if (schedule && (scheduleChanged || sessionModeChanged)) {
    const parsed = parseWorkflowSchedule(schedule);
    if (parsed.error) throw new Error(parsed.error);
  }
  // Preserve a pre-existing schedule warning during unrelated edits. A valid
  // timer still requires defaults after the current configuration change.
  if (schedule && (scheduleChanged || sessionModeChanged || wf.def?.schedule) && required.length) {
    throw new Error(`定时触发须提供必填输入的默认值：${required.join('、')}`);
  }
  if (wf.def?.on && required.some(input => input !== 'event')) throw new Error('事件触发须保留必填输入的默认值，event 由触发事件提供');
  if (scheduleChanged || sessionModeChanged) {
    const triggers = { ...current.triggers };
    if (schedule) {
      triggers.schedule = schedule;
      if (sessionModeChanged) triggers.scheduleSessionMode = edit.scheduleSessionMode;
    } else {
      delete triggers.schedule;
      delete triggers.scheduleSessionMode;
    }
    if (Object.keys(triggers).length) definition.triggers = triggers;
    else delete definition.triggers;
  }
  assertWorkflowGraph(definition);
  const next = stableStringify(definition);
  if (workflowFingerprint('graph.v1', next) === wf.fingerprint) return false;
  if (Buffer.byteLength(JSON.stringify(definition, null, 2)) + 1 > MAX_GRAPH_BYTES) throw new Error('工作流定义超过 512 KB');
  writeJsonAtomicSync(graphPath, definition, 2, () => {
    verifyPath();
    if (readWorkflowGraph(graphPath, name).versionId !== edit.fingerprint) throw new Error('工作流定义已变化，请刷新后重试');
  });
  return true;
}

export function writeRunRecord(root: string, rec: WorkflowRunRecord): void {
  writeJsonAtomicSync(path.join(workflowRunsDir(root), `${rec.runId}.json`), rec);
}

type RunRecord = NonNullable<ReturnType<typeof parseWorkflowRunRecord>>;
type RunRecordState = { status: 'found'; record: RunRecord } | {
  status: 'corrupt'; runId: string; workspaceId?: string; parentRunId?: string;
} | { status: 'missing' | 'legacy' };

function readRunFile(dir: string, runId: string, failureOverride: boolean): RunRecordState {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, `${runId}.json`), 'utf8'));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'corrupt', runId };
  }
  const record = parseWorkflowRunRecord(raw);
  if (record?.runId === runId && (!failureOverride || record.status === 'failed')) return { status: 'found', record };
  if (optionObject(raw) && raw.runId === runId && typeof raw.workspaceId === 'string' && raw.workspaceId) {
    // Old script-only records remain outside the graph product. A malformed provided graph is damaged.
    if (!failureOverride && raw.version === 1 && typeof raw.name === 'string' &&
      !Object.hasOwn(raw, 'graph') && !Object.hasOwn(raw, 'workerOutputProtocol')) return { status: 'legacy' };
    return { status: 'corrupt', runId, workspaceId: raw.workspaceId,
      ...(typeof raw.parentRunId === 'string' ? { parentRunId: raw.parentRunId } : {}) };
  }
  return { status: 'corrupt', runId };
}

export function readRunRecordState(root: string, runId: string): RunRecordState {
  if (!/^[\w-]+$/.test(runId)) return { status: 'missing' };
  const failed = readRunFile(workflowFailuresDir(root), runId, true);
  // An unreadable failure override cannot safely expose the older runnable checkpoint.
  return failed.status === 'missing' ? readRunFile(workflowRunsDir(root), runId, false) : failed;
}

export function readRunRecord(root: string, runId: string): RunRecord | null {
  const state = readRunRecordState(root, runId);
  return state.status === 'found' ? state.record : null;
}

export function listRunRecordStates(root: string): { records: WorkflowRunRecord[]; damaged: Map<string, Extract<RunRecordState, { status: 'corrupt' }>> } {
  const names = new Set<string>();
  for (const dir of [workflowRunsDir(root), workflowFailuresDir(root)]) {
    try {
      for (const name of fs.readdirSync(dir)) if (name.endsWith('.json')) names.add(name);
    } catch { /* a new workspace may not have either directory */ }
  }
  const out: WorkflowRunRecord[] = [];
  const damaged = new Map<string, Extract<RunRecordState, { status: 'corrupt' }>>();
  for (const n of names) {
    const state = readRunRecordState(root, n.slice(0, -5));
    if (state.status === 'found') out.push(state.record);
    else if (state.status === 'corrupt') damaged.set(state.runId, state);
  }
  return { records: out.sort((a, b) => b.startedAt - a.startedAt), damaged };
}

export function listRunRecords(root: string): WorkflowRunRecord[] {
  return listRunRecordStates(root).records;
}

export function deleteRunRecord(root: string, runId: string): void {
  if (!/^[\w-]+$/.test(runId)) return;
  // Remove the stale runnable checkpoint before its failure override.
  for (const dir of [workflowRunsDir(root), workflowFailuresDir(root)]) {
    try {
      fs.unlinkSync(path.join(dir, `${runId}.json`));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

export function readTriggerState(root: string): WorkflowTriggerState {
  const file = relToAbs(root, WORKFLOW_TRIGGER_STATE_FILE);
  try {
    // X3-F11：JSON.parse 提到读侧，损坏（坏 JSON）与 fs 错误都能在这一个 catch 留诊断
    // 线索（parseWorkflowTriggerState 会静默吞掉坏 JSON 回 {}）；ENOENT=新工作区正常态
    return parseWorkflowTriggerState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(
        `[workflow] 触发状态文件损坏/不可读，按空触发状态起步：${file}`,
        err instanceof Error ? err.message : err
      );
    }
    return {};
  }
}

export function writeTriggerState(root: string, state: WorkflowTriggerState): void {
  writeJsonAtomicSync(relToAbs(root, WORKFLOW_TRIGGER_STATE_FILE), state);
}
