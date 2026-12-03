import { t } from './i18n';

const messages = {
  condition_input_missing: 'Condition input is missing',
  condition_no_match: 'Condition did not match an outgoing edge',
  dependency_unsatisfied: 'Dependency delivery condition cannot be satisfied',
  approval_rejected: 'Approval rejected',
  approval_expired: 'Approval expired; a new decision is required',
  retry_node_unavailable: 'Only settled failed nodes can be retried',
  retry_running: 'Wait for in-flight nodes to settle before retrying',
  retry_attempt_limit: 'Node attempt budget exceeded',
  retry_delivered_downstream: 'Retry would invalidate delivered downstream outputs; create a new run',
  pause_unavailable: 'Only a running or waiting workflow can be paused',
  resume_unavailable: 'Only a paused workflow can be resumed',
  resume_identity_mismatch: 'Resume definition or run identity mismatch',
  resume_snapshot_invalid: 'Invalid graph resume snapshot',
  resume_node_mismatch: 'Invalid resume node identity',
  operation_adapter_unavailable: 'Native workflow operation adapter is unavailable',
  execution_inactive: 'Execution is no longer active',
  expansion_adapter_unavailable: 'Expansion adapter is unavailable',
  expansion_invalid_node: 'Only registered expansion nodes may commit a subgraph',
  expansion_native_operation: 'Untrusted expansion cannot introduce native operation nodes',
  expansion_key_required: 'Expansion key is required',
  expansion_key_conflict: 'Expansion key content conflict',
  expansion_routing_override: 'Untrusted expansion cannot introduce Worker routing overrides',
  expansion_revision_conflict: 'Expansion revision conflict',
  expansion_budget_exceeded: 'Expansion budget exceeded',
  expansion_depth_exceeded: 'Expansion depth exceeded',
  expansion_existing_dependencies: 'Expansion cannot modify existing node dependencies',
  expansion_invalid_definition: 'The expansion plan failed graph validation',
  expansion_proposal_missing: '动态扩展需要一份明确的结构化计划，可通过来源路径指定',
} as const;

export type WorkflowGraphErrorCode = keyof typeof messages;

export class WorkflowGraphError extends Error {
  constructor(readonly code: WorkflowGraphErrorCode, detail?: string) { super(detail ?? messages[code]); }
}

const legacyCodes = new Map<string, WorkflowGraphErrorCode>(Object.entries(messages)
  .map(([code, message]) => [message, code as WorkflowGraphErrorCode]));
legacyCodes.set('审批已过期，需要新的决策', 'approval_expired');
legacyCodes.set('Only settled failed or blocked nodes can be retried', 'retry_node_unavailable');

export function legacyWorkflowGraphErrorCode(message?: string): WorkflowGraphErrorCode | undefined {
  return message === undefined ? undefined : legacyCodes.get(message);
}

export function isWorkflowGraphErrorCode(value: unknown): value is WorkflowGraphErrorCode {
  return typeof value === 'string' && Object.hasOwn(messages, value);
}

export function workflowGraphErrorMessage(error?: string, code?: WorkflowGraphErrorCode): string | undefined {
  switch (code ?? legacyWorkflowGraphErrorCode(error)) {
    case 'condition_input_missing': return t('找不到条件判断需要的输入');
    case 'condition_no_match': return t('没有匹配的后续分支，请检查条件和连线');
    case 'dependency_unsatisfied': return t('依赖的交付条件未满足，请检查上游节点');
    case 'approval_rejected': return t('已拒绝');
    case 'approval_expired': return t('审批已过期，需要新的决策');
    case 'retry_node_unavailable': return t('请选择可重试的失败节点');
    case 'retry_running': return t('还有节点正在执行，请等它们结束后再重试');
    case 'retry_attempt_limit': return t('此节点已达到尝试次数上限');
    case 'retry_delivered_downstream': return t('下游节点已经成功交付，请启动一次新运行');
    case 'pause_unavailable': return t('只能暂停正在执行或等待答复的运行');
    case 'resume_unavailable': return t('只能恢复已暂停的运行');
    case 'resume_identity_mismatch': return t('恢复时读取的定义或运行标识不符');
    case 'resume_snapshot_invalid': return t('无法恢复此运行，检查点无效');
    case 'resume_node_mismatch': return t('恢复检查点中的节点标识无效');
    case 'operation_adapter_unavailable': return t('此宿主无法执行原生工作流步骤');
    case 'execution_inactive': return t('此节点尝试已经停止');
    case 'expansion_adapter_unavailable': return t('此宿主无法执行动态扩展');
    case 'expansion_invalid_node': return t('只有声明的扩展节点可以提交子图');
    case 'expansion_native_operation': return t('扩展计划无法新增命令、工具或其他原生步骤');
    case 'expansion_key_required': return t('扩展计划需要有效的标识');
    case 'expansion_key_conflict': return t('这个扩展标识已有不同的计划');
    case 'expansion_routing_override': return t('扩展计划只能使用定义中已有的 Worker 路由');
    case 'expansion_revision_conflict': return t('执行图已更新，扩展计划需要基于当前版本');
    case 'expansion_budget_exceeded': return t('扩展超过次数或节点数量上限');
    case 'expansion_depth_exceeded': return t('扩展超过嵌套深度上限');
    case 'expansion_existing_dependencies': return t('扩展计划无法修改既有节点的依赖');
    case 'expansion_invalid_definition': return error && error !== messages.expansion_invalid_definition
      ? t('扩展计划未通过图校验：{{detail}}', { detail: error }) : t('扩展计划未通过图校验');
    case 'expansion_proposal_missing': return t('动态扩展需要一份明确的结构化计划，可通过来源路径指定');
    default: return error;
  }
}

export function workflowActionErrorMessage(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  return workflowGraphErrorMessage(message) ?? message;
}
