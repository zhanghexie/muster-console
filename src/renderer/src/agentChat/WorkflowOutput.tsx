import React from 'react';
import { t } from '../../../shared/i18n';
import type { WorkflowGraphNodeType } from '../../../shared/workflowGraph';
import { workflowCommandOutput, workflowNodeOutcome, workflowStructuredOutput } from '../../../shared/workflowReport';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { MarkdownBody } from '../components/MarkdownBody';
import './WorkflowOutput.css';

// Resolve only the displayed field, in the current locale, including after a language change.
const fieldLabels: Record<string, () => string> = {
  matched: () => t('条件满足'),
  timedOut: () => t('等待超时'),
  approved: () => t('已批准'),
  code: () => t('退出码'),
  stdout: () => t('标准输出'),
  stderr: () => t('标准错误'),
  summary: () => t('摘要'),
  verdict: () => t('结论'),
  conclusion: () => t('结论'),
  evidence: () => t('证据'),
  blockers: () => t('阻塞项'),
  result: () => t('结果'),
  status: () => t('状态'),
  text: () => t('正文'),
  message: () => t('消息'),
  file: () => t('文件'),
  path: () => t('路径'),
  findings: () => t('发现'),
  check: () => t('检查项'),
  explanation: () => t('说明'),
};

function outputLabel(key: string): string {
  return Object.hasOwn(fieldLabels, key) ? fieldLabels[key]() : key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

function scalarOutput(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return t(value ? '是' : '否');
}

export function workflowInlineScalarOutput(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return scalarOutput(value);
  const fields = Object.entries(value).filter(([key]) => key !== 'sessionId');
  if (fields.length !== 1) return;
  const [[key, item]] = fields;
  const scalar = scalarOutput(item);
  if (scalar === undefined) return;
  return ['value', 'result'].includes(key) ? scalar : `${outputLabel(key)} ${scalar}`;
}

export function WorkflowValue({ value, label, depth = 0 }: {
  value: unknown; label?: (key: string) => string; depth?: number;
}): React.JSX.Element {
  if (typeof value === 'string') return <MarkdownBody className="workflow-node-output-text" text={value} displayOnly />;
  if (typeof value === 'boolean') return <span>{t(value ? '是' : '否')}</span>;
  if (value === null || value === undefined) return <span>{t('无')}</span>;
  if (typeof value !== 'object') return <span>{String(value)}</span>;
  if (!Object.keys(value).length) return <span>{t('无')}</span>;
  if (depth >= 4) return <AnimatedDetails summary={t('展开更多字段')}><WorkflowValue value={value} label={label} /></AnimatedDetails>;
  if (Array.isArray(value)) return <ul className="workflow-output-list">{value.map((item, index) => <li key={index}>
    <WorkflowValue value={item} label={label} depth={depth + 1} />
  </li>)}</ul>;
  return <dl className="workflow-output-fields">{Object.entries(value).map(([key, item]) => <div key={key}
    data-inline={item === null || typeof item !== 'object' && (typeof item !== 'string' || item.length <= 100 && !/[\r\n]/.test(item)) || undefined}>
    <dt>{label?.(key) ?? key}</dt><dd><WorkflowValue value={item} label={label} depth={depth + 1} /></dd>
  </div>)}</dl>;
}

export function WorkflowRawOutput({ value }: { value: unknown }): React.JSX.Element {
  return <AnimatedDetails className="workflow-output-raw" summary={t('原始数据')}>
    <pre className="workflow-node-json">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
  </AnimatedDetails>;
}

/** Small executor receipts can be read directly as a sentence. Larger results render as fields and lists. */
export function workflowOutcomeOnly(type: WorkflowGraphNodeType, value: unknown): boolean {
  if (type === 'approval' && typeof value === 'boolean') return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).length === 1 && !!workflowNodeOutcome(type, value) &&
    ((type === 'condition' && 'matched' in value) || (type === 'wait' && 'timedOut' in value) || (type === 'approval' && 'approved' in value));
}

export function WorkflowOutput({ value, type, showRaw = true }: {
  value: unknown;
  type: WorkflowGraphNodeType;
  showRaw?: boolean;
}): React.JSX.Element {
  const command = type === 'command' ? workflowCommandOutput(value) : undefined;
  if (command) return <div className="workflow-output workflow-command-output">
    {command.problem && <p className="workflow-command-problem">{command.problem}</p>}
    {command.stdout && <pre className="workflow-command-stream">{command.stdout}</pre>}
    {command.stderr && <div className="workflow-command-error-stream">
      <span>{t('标准错误')}</span><pre className="workflow-command-stream">{command.stderr}</pre>
    </div>}
    <AnimatedDetails className="workflow-output-raw" summary={t('命令详情')}>
      <dl className="workflow-output-fields"><div data-inline=""><dt>{t('退出码')}</dt><dd>{command.code}</dd></div></dl>
      {showRaw && <WorkflowRawOutput value={value} />}
    </AnimatedDetails>
  </div>;
  const structured = typeof value === 'string' ? workflowStructuredOutput(value) : undefined;
  if (typeof value === 'string' && !structured) return <WorkflowValue value={value} />;
  const fields = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const text = typeof fields?.text === 'string' ? workflowStructuredOutput(fields.text) ?? fields.text : undefined;
  const rest = fields && Object.fromEntries(Object.entries(fields).filter(([key, item]) => key !== 'sessionId' &&
    (key !== 'text' || text === undefined) && (typeof item !== 'string' || item.trim())));
  return <div className="workflow-output">
    {workflowOutcomeOnly(type, value) ? <p>{workflowNodeOutcome(type, value)}</p> : <>
      {text !== undefined && <WorkflowValue value={text} label={outputLabel} />}
      {(!rest || Object.keys(rest).length > 0 || text === undefined) && <WorkflowValue value={rest ?? structured ?? value} label={outputLabel} />}
    </>}
    {showRaw && <WorkflowRawOutput value={value} />}
  </div>;
}
