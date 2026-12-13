import type { WorkflowRunRecord } from './workflow';
import type { TurnChangedFile } from './turnChanges';
import { graphEdgeSelected, type WorkflowGraphNodeType, type WorkflowGraphSnapshot } from './workflowGraph';
import { t } from './i18n';

export interface WorkflowTurnEvidence {
  sessionId: string;
  messageId: string;
  reply?: string;
  finished: boolean;
  files?: Pick<TurnChangedFile, 'path' | 'kind' | 'diffOmitted'>[];
  commands?: { id: string; command: string; status: string; output?: string }[];
}

export interface WorkflowRunReport {
  preview?: { node?: string; text: string };
  turns: Record<string, WorkflowTurnEvidence[]>;
}

function excerpt(value: string, limit: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function workflowOutputExcerpt(output: unknown): string | undefined {
  if (typeof output === 'string') {
    const structured = workflowStructuredOutput(output);
    return structured ? workflowOutputExcerpt(structured) : excerpt(output, 200) || undefined;
  }
  if (!output || typeof output !== 'object' || Array.isArray(output)) return undefined;
  const record = output as Record<string, unknown>;
  for (const key of ['summary', 'verdict', 'conclusion', 'text', 'message', 'result']) {
    const value = record[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    const structured = workflowStructuredOutput(value);
    const text = structured ? workflowOutputExcerpt(structured) : excerpt(value, 200);
    if (text) return text;
  }
  return undefined;
}

export function workflowStructuredOutput(text: string): Record<string, unknown> | unknown[] | undefined {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^(```|~~~)(?:json)?\s*\r?\n([\s\S]*?)\r?\n\1$/i);
  const source = (fenced?.[2] ?? trimmed).trim();
  if (!source.startsWith('{') && !source.startsWith('[')) return undefined;
  try { return JSON.parse(source); }
  catch { return undefined; }
}

export function workflowCommandOutput(output: unknown) {
  if (!output || typeof output !== 'object' || !('code' in output) || typeof output.code !== 'number') return undefined;
  const code = output.code;
  const readStream = (name: 'stdout' | 'stderr'): string | undefined => {
    const value = (output as Record<string, unknown>)[name];
    return typeof value === 'string' && value.trim() ? value.trimEnd() : undefined;
  };
  const problem = 'timedOut' in output && output.timedOut === true ? t('命令超时')
    : 'killedByRunStop' in output && output.killedByRunStop === true ? t('命令已停止')
    : code !== 0 ? t('退出码 {{code}}', { code }) : undefined;
  return { code, stdout: readStream('stdout'), stderr: readStream('stderr'), problem };
}

export function workflowNodeOutcome(type: WorkflowGraphNodeType, output: unknown): string | undefined {
  if (output === undefined) return undefined;
  const fields = output && typeof output === 'object' && !Array.isArray(output) ? output as Record<string, unknown> : undefined;
  switch (type) {
    case 'condition': return typeof fields?.matched === 'boolean' ? t(fields.matched ? '条件满足' : '条件不满足') : undefined;
    case 'wait': return t(fields?.timedOut === true ? '等待超时' : '已收到事件');
    case 'approval': {
      const approved = typeof output === 'boolean' ? output : fields?.approved;
      return typeof approved === 'boolean' ? t(approved ? '已批准' : '已拒绝') : undefined;
    }
    case 'join': return fields ? t('已汇合 {{n}} 个上游步骤', { n: Object.keys(fields).length }) : undefined;
    case 'repeat': return Array.isArray(output) ? t('已执行 {{n}} 轮', { n: output.length }) : undefined;
    case 'command': {
      const command = workflowCommandOutput(output);
      if (!command) return undefined;
      const stream = command.problem ? command.stderr ?? command.stdout : command.stdout ?? command.stderr;
      return [command.problem, stream && excerpt(stream, 200)].filter(Boolean).join(' · ') || undefined;
    }
    default: return undefined;
  }
}

export function workflowReportPreview(record: Pick<WorkflowRunRecord, 'graph' | 'pendingAsk' | 'error'>,
  summary: (nodeId: string) => string | undefined = () => undefined): WorkflowRunReport['preview'] {
  if (record.pendingAsk?.question) return { text: excerpt(record.pendingAsk.question, 200) };
  const graph = record.graph;
  if (!graph) return record.error ? { text: excerpt(record.error, 200) } : undefined;
  const nodes = graph.definition.nodes;
  const errorNode = nodes.find(node => graph.nodes[node.id]?.status === 'failed' && graph.nodes[node.id]?.error);
  if (errorNode && ['failed', 'blocked'].includes(graph.status)) {
    return { node: errorNode.name, text: excerpt(graph.nodes[errorNode.id].error!, 200) };
  }
  if (record.error) return { text: excerpt(record.error, 200) };
  const candidates = nodes.filter(node => graph.nodes[node.id]?.status === 'succeeded' &&
    ['agent', 'repeat', 'command', 'tool', 'read', 'glob'].includes(node.type));
  const withDownstream = new Set(graph.definition.edges.filter(edge => graph.nodes[edge.to]?.status === 'succeeded' &&
    graph.nodes[edge.from] && graphEdgeSelected(edge, graph.nodes[edge.from])).map(edge => edge.from));
  const coordinators = new Set(graph.definition.roles?.filter(role => role.coordinator).map(role => role.id));
  const score = (node: typeof candidates[number]) => Number(coordinators.has(node.roleId ?? '')) * 2 + Number(!withDownstream.has(node.id));
  candidates.sort((a, b) => score(b) - score(a) || (graph.nodes[b.id].endedAt ?? 0) - (graph.nodes[a.id].endedAt ?? 0));
  for (const node of candidates) {
    const output = graph.nodes[node.id].output;
    const text = workflowOutputExcerpt(summary(node.id)) || workflowOutputExcerpt(output) ||
      (node.type === 'command' ? workflowNodeOutcome(node.type, output) : undefined);
    if (text) return { node: node.name, text: excerpt(text, 200) };
  }
  const current = nodes.find(node => graph.nodes[node.id]?.status === 'blocked') ??
    nodes.find(node => graph.nodes[node.id]?.status === 'running');
  if (current) return { node: current.name, text: t(graph.nodes[current.id].status === 'blocked' ? '已阻塞' : '运行中') };
  return undefined;
}

export function workflowRunCounts(graph: WorkflowGraphSnapshot) {
  const statuses = Object.values(graph.nodes).map(node => node.status);
  return { done: statuses.filter(status => status === 'succeeded').length, total: graph.definition.nodes.length };
}
