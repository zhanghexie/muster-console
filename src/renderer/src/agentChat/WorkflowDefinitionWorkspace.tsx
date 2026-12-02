import React, { useId, useRef, useState } from 'react';
import { getResolvedLocale, t } from '../../../shared/i18n';
import { isWorkflowRunActive, type WorkflowDefinitionDetails, type WorkflowDefinitionTrustOperation, type WorkflowDefinitionUpdate, type WorkflowNavigationRun } from '../../../shared/workflow';
import type { WorkflowGraphWorkerRouting } from '../../../shared/workflowGraph';
import { AppConfirmDialog } from '../components/AppConfirmDialog';
import { CustomSelect, type SelectOption } from '../components/CustomSelect';
import { ErrorTipDetails } from '../components/ErrorTip';
import { IconChevronRight, IconTrash } from '../components/icons';
import { StatusBadge } from '../components/StatusBadge';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { parseInputDraft, WorkflowInputFields, type WorkflowInputDraft } from './WorkflowInputFields';
import { graphNodeType, WorkflowGraphCanvas } from './WorkflowGraphCanvas';
import { encodeWorkflowSchedule, workflowScheduleDraft, WorkflowScheduleFields, type WorkflowScheduleDraft, type WorkflowScheduleError } from './WorkflowScheduleFields';
import { WorkflowSideCard } from './WorkflowSideCard';
import { WorkflowWorkerRoutingField } from './WorkflowWorkerRoutingField';
import './WorkflowWorkspaceLayout.css';
import './WorkflowDefinitionWorkspace.css';

type Definition = NonNullable<WorkflowDefinitionDetails['definition']>;
type Mutation = (task: () => Promise<unknown>) => void;
type NodeEdits = NonNullable<WorkflowDefinitionUpdate['nodeEdits']>;
type RoleEdits = NonNullable<WorkflowDefinitionUpdate['roleEdits']>;
type TrustReview = { definition: Definition; operations: WorkflowDefinitionTrustOperation[] };
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

function runStatus(run: WorkflowNavigationRun): string {
  if (run.needsInput) return t('待你答复');
  if (run.graphStatus === 'blocked') return t('已阻塞');
  const labels = { running: t('运行中'), waiting: t('等待中'), completed: t('已完成'), failed: t('失败'), cancelled: t('已取消'), interrupted: t('已中断') };
  return labels[run.status];
}

function runDate(at: number): string {
  return new Intl.DateTimeFormat(getResolvedLocale(), { dateStyle: 'short', timeStyle: 'medium' }).format(at);
}

function focusInvalidInput(form: HTMLFormElement, name: string): void {
  const label = Array.from(form.querySelectorAll<HTMLLabelElement>('label[data-workflow-input]'))
    .find(element => element.dataset.workflowInput === name);
  label?.control?.focus();
}

function configuredRouting(draft: { routing?: WorkflowGraphWorkerRouting | null } | undefined, saved?: WorkflowGraphWorkerRouting) {
  return draft?.routing === null ? undefined : draft?.routing ?? saved;
}

function WorkflowTrustScope({ review: { definition, operations } }: { review: TrustReview }): React.JSX.Element {
  return <div className="workflow-trust-scope">
    <p>{definition.description || definition.name}</p>
    <p>{t('定义版本')} <code>{definition.fingerprint}</code></p>
    <p>{t('信任仅对这个版本生效。已启用的定时或事件触发可自动派发 Worker，并执行定义中的步骤。')}</p>
    {definition.schedule && <p>{t('定时规则')} <code>{definition.schedule}</code></p>}
    {definition.on && <p>{t('事件触发')} <code>{definition.on}</code></p>}
    {operations.length > 0 && <ul>
      {operations.map(operation => {
        const target = operation.type === 'command' ? operation.command : operation.type === 'tool' ? operation.tool : operation.workflow;
        const argumentsValue = operation.type === 'command' ? operation.args : operation.params;
        return <li key={operation.nodeId}>
          <strong>{operation.name}</strong> · {graphNodeType(operation.type)} <code>{target}</code>
          {argumentsValue !== undefined && <pre>{JSON.stringify(argumentsValue, null, 2)}</pre>}
          {operation.type === 'command' && operation.cwd && <p>{t('工作目录')} <code>{operation.cwd}</code></p>}
          {operation.bindings && <p>{t('运行时参数绑定')} <code>{JSON.stringify(operation.bindings)}</code></p>}
        </li>;
      })}
    </ul>}
    {operations.some(operation => operation.type === 'workflow') && <p>{t('子工作流需各自通过信任校验。')}</p>}
  </div>;
}

function DefinitionConfiguration({
  definition, details, workspaceId, open, visible, busy, error, mutate, cardId, editorId,
  targets, target, selectObject, onClose, onDelete
}: {
  definition: Definition;
  details: WorkflowDefinitionDetails;
  workspaceId: string;
  open: boolean;
  visible: boolean;
  busy: boolean;
  error: string;
  mutate: Mutation;
  cardId: string;
  editorId: string;
  targets: SelectOption[];
  target: SelectOption | undefined;
  selectObject: (value: string) => void;
  onClose: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  const prefix = useId();
  const base = { fingerprint: definition.fingerprint, displayName: definition.description || definition.name, schedule: details.schedule };
  type ConfigurationDraft = typeof base & {
    inputs: WorkflowInputDraft;
    scheduleDraft?: WorkflowScheduleDraft;
    scheduleSessionMode?: WorkflowDefinitionUpdate['scheduleSessionMode'];
    nodeEdits?: NodeEdits;
    roleEdits?: RoleEdits;
  };
  const clean: ConfigurationDraft = { ...base, inputs: {} };
  const [draft, setDraft] = useState<ConfigurationDraft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [scheduleError, setScheduleError] = useState<WorkflowScheduleError | null>(null);
  const [invalidObject, setInvalidObject] = useState('');
  const [roleOrigin, setRoleOrigin] = useState<{ nodeId: string; roleId: string }>();
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingPromptFocus = useRef('');
  const values = draft ?? clean;
  const schedulePrefix = `${prefix}-schedule`;
  const scheduleDraft = values.scheduleDraft ?? workflowScheduleDraft(values.schedule);
  const nodes = details.nodes ?? [];
  const roles = details.roles ?? [];
  const targetValue = target?.value;
  const node = nodes.find(item => `node:${item.id}` === targetValue);
  const role = roles.find(item => `role:${item.id}` === targetValue);
  const isNodePanel = !!details.topology && targetValue?.startsWith('node:');
  const worker = node && 'task' in node ? node : undefined;
  const question = node && 'question' in node ? node : undefined;
  const nodeEdit = node && values.nodeEdits && Object.hasOwn(values.nodeEdits, node.id) ? values.nodeEdits[node.id] : undefined;
  const roleEdit = role && values.roleEdits && Object.hasOwn(values.roleEdits, role.id) ? values.roleEdits[role.id] : undefined;
  const assignedRole = worker?.roleId ? roles.find(item => item.id === worker.roleId) : undefined;
  const assignedRoleEdit = assignedRole && values.roleEdits && Object.hasOwn(values.roleEdits, assignedRole.id)
    ? values.roleEdits[assignedRole.id] : undefined;
  const returnNode = role && roleOrigin?.roleId === role.id ? nodes.find(item => item.id === roleOrigin.nodeId) : undefined;
  const missingStructure = !!definition.graphArchitecture && !definition.errors?.length
    && details.topology === undefined && details.nodes === undefined && details.roles === undefined;
  const defaultRoutingLabel = t('使用工作台默认配置');
  const promptLabel = worker ? t('任务提示词') : question ? t(question.type === 'approval' ? '审批问题' : '调度问题') : t('角色职责');
  const prompt = worker ? nodeEdit?.task ?? worker.task : question ? nodeEdit?.question ?? question.question : roleEdit?.responsibility ?? role?.responsibility ?? '';
  const promptInvalid = !!targetValue && targetValue === invalidObject;
  const editNode = (id: string, patch: NodeEdits[string]) => setDraft(current => ({
    ...(current ?? clean), nodeEdits: { ...current?.nodeEdits, [id]: { ...current?.nodeEdits?.[id], ...patch } }
  }));
  const editRole = (id: string, patch: RoleEdits[string]) => setDraft(current => ({
    ...(current ?? clean), roleEdits: { ...current?.roleEdits, [id]: { ...current?.roleEdits?.[id], ...patch } }
  }));
  const disabled = busy || !!definition.errors?.length;
  const hasTrigger = !!(definition.schedule || definition.on);
  const selectPrompt = (value: string) => {
    pendingPromptFocus.current = value;
    selectObject(value);
  };
  const reset = () => { setDraft(null); setErrors({}); setScheduleError(null); setInvalidObject(''); pendingPromptFocus.current = ''; };
  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || disabled || draft.fingerprint !== base.fingerprint) return;
    const invalidNode = Object.entries(draft.nodeEdits ?? {}).find(([, edit]) =>
      edit.task?.trim() === '' || edit.question?.trim() === '');
    const invalidRole = Object.entries(draft.roleEdits ?? {}).find(([, edit]) => edit.responsibility?.trim() === '');
    const invalid = invalidNode ? `node:${invalidNode[0]}` : invalidRole ? `role:${invalidRole[0]}` : '';
    setInvalidObject(invalid);
    if (invalid) {
      if (invalid === targetValue) promptRef.current?.focus();
      else selectPrompt(invalid);
      return;
    }
    const form = event.currentTarget;
    let schedule = draft.schedule.trim();
    if (draft.scheduleDraft) {
      const encoded = encodeWorkflowSchedule(draft.scheduleDraft);
      if ('field' in encoded) {
        setScheduleError(encoded);
        form.ownerDocument.getElementById(`${schedulePrefix}-${encoded.field}`)?.focus();
        return;
      }
      schedule = encoded.schedule;
    }
    const nextErrors: Record<string, string> = Object.create(null);
    const inputDefaults: Record<string, { value: unknown } | { remove: true }> = Object.create(null);
    for (const input of details.inputs) {
      if (!Object.hasOwn(draft.inputs, input.name)) continue;
      const raw = draft.inputs[input.name];
      try { inputDefaults[input.name] = raw === null ? { remove: true } : { value: parseInputDraft(input, raw) }; }
      catch (error) { nextErrors[input.name] = errorText(error); }
    }
    setErrors(nextErrors);
    const [invalidInput] = Object.keys(nextErrors);
    if (invalidInput) { focusInvalidInput(form, invalidInput); return; }
    mutate(async () => {
      await window.api.workflow.updateDefinition(workspaceId, definition.name, {
        fingerprint: draft.fingerprint, displayName: draft.displayName.trim(), schedule, inputDefaults,
        ...(schedule && draft.scheduleSessionMode ? { scheduleSessionMode: draft.scheduleSessionMode } : {}),
        ...(draft.nodeEdits ? { nodeEdits: draft.nodeEdits } : {}),
        ...(draft.roleEdits ? { roleEdits: draft.roleEdits } : {})
      });
      reset();
    });
  };
  const formId = `${prefix}-form`;
  const needsRefresh = !!draft && values.fingerprint !== base.fingerprint;
  return <WorkflowSideCard open={open} visible={visible} title={t('配置')} id={cardId} closeLabel={t('关闭配置')} onClose={onClose}
    footer={<>
      {(error || needsRefresh) && <div className="workflow-definition-card-messages">
        {error && <p className="workflow-definition-error" role="alert" title={error}>{error}</p>}
        {needsRefresh && <p className="workflow-definition-warning" role="status">{t('配置版本已变化，请放弃当前修改后再编辑。')}</p>}
      </div>}
      <div className="workflow-definition-card-footer">
        <button type="button" className="btn tiny" disabled={busy} onClick={onDelete}>{t('删除工作流')}</button>
        <div className="workflow-definition-actions">
          {draft && <button type="button" className="btn tiny" disabled={busy} onClick={reset}>{t('放弃修改')}</button>}
          <button type="submit" form={formId} className="btn primary tiny" disabled={disabled || !draft || needsRefresh}>{t('保存配置')}</button>
        </div>
      </div>
    </>}>
    <form id={formId} className="workflow-definition-form" aria-label={t('配置')} onSubmit={save}>
      {(definition.errors ?? []).map(error => <ErrorTipDetails key={error} message={error} />)}
      {(definition.warnings ?? []).map(warning => <p className="workflow-definition-warning" key={warning}>{warning}</p>)}
      {missingStructure && <p className="workflow-definition-muted" role="status">{t('缺少工作流结构和节点配置数据，请更新应用后重新打开。')}</p>}
      {targetValue && <div id={editorId} role={isNodePanel ? 'tabpanel' : undefined} aria-label={isNodePanel ? target?.label : undefined}>
        <fieldset className="workflow-definition-setting-group">
          <legend>{t('节点与角色')}</legend>
          <div className="workflow-definition-fields workflow-definition-setting-fields workflow-definition-execution">
            <div className="workflow-definition-field">
              <div className="workflow-definition-label-row">
                <label htmlFor={`${prefix}-object`}>{t('编辑对象')}</label>
                {worker && assignedRole && <button className="btn tiny" type="button" disabled={disabled} onClick={() => {
                  setRoleOrigin({ nodeId: worker.id, roleId: assignedRole.id });
                  selectPrompt(`role:${assignedRole.id}`);
                }}>{t('配置角色 {{role}}', { role: assignedRole.name })}</button>}
                {returnNode && <button className="btn tiny" type="button" disabled={disabled} onClick={() => {
                  setRoleOrigin(undefined);
                  selectPrompt(`node:${returnNode.id}`);
                }}>{t('返回节点 {{node}}', { node: returnNode.name })}</button>}
              </div>
              <CustomSelect id={`${prefix}-object`} ariaLabel={t('编辑对象')} value={targetValue} options={targets} disabled={disabled}
                menuEnabled={open && visible} onChange={value => { setRoleOrigin(undefined); selectObject(value); }} />
            </div>
            {(worker || question || role) ? <div className="workflow-definition-field">
              <label htmlFor={`${prefix}-prompt`}>{promptLabel}</label>
              <textarea key={targetValue} id={`${prefix}-prompt`} name={`${prefix}-prompt`} value={prompt} rows={6} disabled={disabled}
                aria-required="true" aria-invalid={promptInvalid || undefined} aria-describedby={promptInvalid ? `${prefix}-prompt-error` : undefined}
                ref={element => {
                  promptRef.current = element;
                  if (element && pendingPromptFocus.current === targetValue) {
                    pendingPromptFocus.current = '';
                    element.focus();
                  }
                }} onChange={event => {
                  const value = event.target.value;
                  if (worker) editNode(worker.id, { task: value });
                  else if (question) editNode(question.id, { question: value });
                  else if (role) editRole(role.id, { responsibility: value });
                  if (promptInvalid) setInvalidObject('');
                }} />
              {promptInvalid && <small id={`${prefix}-prompt-error`} role="alert" className="workflow-definition-error">{t('内容不能为空')}</small>}
            </div> : <p className="workflow-definition-muted" role="status">{t('此节点没有可编辑的设置')}</p>}
            {(worker || role) && <WorkflowWorkerRoutingField key={targetValue} workspaceId={workspaceId} visible={open && visible} disabled={disabled}
              value={worker ? configuredRouting(nodeEdit, worker.routing) : configuredRouting(roleEdit, role?.routing)}
              inherited={configuredRouting(assignedRoleEdit, assignedRole?.routing)}
              inheritLabel={assignedRole ? t('继承角色 {{role}}', { role: assignedRole.name }) : defaultRoutingLabel}
              onChange={routing => { if (worker) editNode(worker.id, { routing }); else if (role) editRole(role.id, { routing }); }} />}
            {worker && <label className="workflow-definition-isolation">
              <input className="s-switch" type="checkbox" name={`${prefix}-isolate`} checked={nodeEdit?.isolate ?? worker.isolate} disabled={disabled}
                onChange={event => editNode(worker.id, { isolate: event.target.checked })} />
              <span>{t('使用隔离工作树')}</span>
            </label>}
          </div>
        </fieldset>
      </div>}
      <fieldset className="workflow-definition-setting-group">
        <legend>{t('工作流设置')}</legend>
        <div className="workflow-definition-fields workflow-definition-setting-fields">
          <div className="workflow-definition-field"><label htmlFor={`${prefix}-name`}>{t('显示名称')}</label>
            <input id={`${prefix}-name`} value={values.displayName} disabled={disabled} required onChange={event => setDraft({ ...values, displayName: event.target.value })} /></div>
          <WorkflowScheduleFields prefix={schedulePrefix} value={scheduleDraft}
            sessionMode={values.scheduleSessionMode ?? details.scheduleSessionMode ?? 'new'} disabled={disabled} visible={open && visible}
            error={scheduleError} onChange={scheduleDraft => {
              setDraft(current => ({ ...(current ?? clean), scheduleDraft }));
              setScheduleError(null);
            }} onSessionModeChange={scheduleSessionMode => setDraft(current => ({ ...(current ?? clean), scheduleSessionMode }))} />
          {details.inputs.length > 0 && <fieldset><legend>{t('默认参数')}</legend>
            <WorkflowInputFields inputs={details.inputs} mode="default" values={values.inputs} errors={errors} busy={disabled}
              onChange={(name, value) => {
                setDraft({ ...values, inputs: { ...values.inputs, [name]: value } });
                setErrors(current => ({ ...current, [name]: '' }));
              }} />
          </fieldset>}
          {hasTrigger && <div className="workflow-definition-trigger">
            {definition.on && <p>{t('事件：{{s}}（冷却 {{m}} 分钟）', { s: definition.on, m: definition.cooldownMin ?? 0 })}</p>}
            {definition.triggersDisabled ? <p className="workflow-definition-warning">{t('触发已停用：不会按定时/事件自动运行，可随时启用')}</p>
              : definition.trust !== 'trusted' && <p className="workflow-definition-warning">{t('触发未生效：点「信任」后才会按定时/事件自动运行')}</p>}
            {definition.nextDueAt !== undefined && <p>{t('下次：{{time}}', { time: runDate(definition.nextDueAt) })}</p>}
            {definition.lastFiredAt !== undefined && <p>{t('上次触发：{{time}}', { time: runDate(definition.lastFiredAt) })}</p>}
            {definition.lastSkip && <p className="workflow-definition-warning">{t('{{time}} 跳过：{{reason}}', { time: runDate(definition.lastSkip.at), reason: definition.lastSkip.reason })}</p>}
            <button type="button" className="btn tiny" disabled={disabled}
              onClick={() => mutate(() => window.api.workflow.setTriggers(workspaceId, definition.name, !!definition.triggersDisabled))}>
              {definition.triggersDisabled ? t('启用触发') : t('停用触发')}
            </button>
          </div>}
        </div>
      </fieldset>
    </form>
  </WorkflowSideCard>;
}

export function WorkflowDefinitionWorkspace({ workspaceId, workflowId, visible = true, refreshKey = 0, onOpenRun }: {
  workspaceId: string;
  workflowId: string;
  visible?: boolean;
  refreshKey?: number;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element {
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);
  useIpcEvent('workflow:changed', payload => { if (payload?.workspaceId === workspaceId) reload(); });
  const query = useAsyncQuery([workspaceId, workflowId, revision, refreshKey], async () => ({
    workspaceId, workflowId, details: await window.api.workflow.definitionDetails(workspaceId, workflowId)
  }));
  const received = query.data?.workspaceId === workspaceId && query.data.workflowId === workflowId ? query.data.details : undefined;
  return <section className="workflow-definition-workspace" aria-label={t('工作流配置和运行记录')} data-testid="workflow-definition-workspace">
    {query.error != null && !query.loading && <p role="alert" className="workflow-definition-error">{errorText(query.error)}</p>}
    {received === undefined && query.loading && <p role="status">{t('加载中…')}</p>}
    {received === null && !query.loading && <p>{t('工作流定义不可用')}</p>}
    {received && <DefinitionWorkspaceContent key={`${workspaceId}/${workflowId}`} workspaceId={workspaceId} workflowId={workflowId}
      details={received} visible={visible} reload={reload} onOpenRun={onOpenRun} />}
  </section>;
}

function DefinitionWorkspaceContent({ workspaceId, workflowId, details, visible, reload, onOpenRun }: {
  workspaceId: string;
  workflowId: string;
  details: WorkflowDefinitionDetails;
  visible: boolean;
  reload: () => void;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element {
  const { definition, runs, topology } = details;
  const displayName = definition?.description || runs[0]?.name || workflowId;
  const formId = useId();
  const trustFormId = useId();
  const historyId = useId();
  const configId = useId();
  const editorId = useId();
  const operation = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [configurationError, setConfigurationError] = useState('');
  const [configurationOpen, setConfigurationOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<{ title: string; detail: string; action: () => Promise<unknown> } | null>(null);
  const [confirmationError, setConfirmationError] = useState('');
  const [trustReview, setTrustReview] = useState<TrustReview | null>(null);
  const [trustError, setTrustError] = useState('');
  const [start, setStart] = useState<{ fingerprint: string; inputs: WorkflowDefinitionDetails['inputs']; values: WorkflowInputDraft } | null>(null);
  const [startErrors, setStartErrors] = useState<Record<string, string>>({});
  const [startError, setStartError] = useState('');
  const [selectedObject, setSelectedObject] = useState('');
  const [zoom, setZoom] = useState(1);
  const targets = [
    ...(topology?.nodes ?? details.nodes ?? []).map(node => ({ value: `node:${node.id}`, label: node.name, group: t('节点'), description: graphNodeType(node.type) })),
    ...(details.roles ?? []).map(role => ({ value: `role:${role.id}`, label: role.name, group: t('角色') }))
  ];
  const firstEditableNode = details.nodes?.find(node => node.type === 'agent' || node.type === 'repeat') ?? details.nodes?.[0];
  const selected = targets.find(option => option.value === selectedObject)
    ?? targets.find(option => option.value === `node:${firstEditableNode?.id}`)
    ?? targets[0];
  const selectedNodeId = selected?.value.startsWith('node:') ? selected.value.slice('node:'.length) : '';
  const activeRuns = runs.filter(run => isWorkflowRunActive(run.status));
  const finishedRuns = runs.filter(run => !isWorkflowRunActive(run.status));
  const trust = definition?.trust === 'trusted' ? t('已信任') : definition?.trust === 'changed' ? t('已修改，待确认') : t('未信任');
  const staleTrustReview = !!trustReview && definition?.fingerprint !== trustReview.definition.fingerprint;
  const transact = async (task: () => Promise<unknown>, report: (message: string) => void) => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true); report('');
    try { await task(); reload(); }
    catch (cause) { report(errorText(cause)); }
    finally { operation.current = false; setBusy(false); }
  };
  const mutate: Mutation = task => { void transact(task, setError); };
  const confirmTrust = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trustReview || staleTrustReview) return;
    void transact(async () => {
      const trusted = await window.api.workflow.trust(workspaceId, workflowId, trustReview.definition.fingerprint);
      if (!trusted) throw new Error(t('工作流定义已变化，请刷新后重试'));
      setTrustReview(null);
    }, setTrustError);
  };
  const startRun = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!start) return;
    const values: Record<string, unknown> = Object.create(null);
    const errors: Record<string, string> = Object.create(null);
    for (const input of start.inputs) {
      const raw = Object.hasOwn(start.values, input.name) ? start.values[input.name] : null;
      try {
        const value = raw == null ? undefined : parseInputDraft(input, raw);
        if (input.required && input.default === undefined && (value == null || (typeof value === 'string' && !value.trim()))) {
          throw new Error(t('请填写此参数'));
        }
        if (value !== undefined) values[input.name] = value;
      } catch (cause) { errors[input.name] = errorText(cause); }
    }
    setStartErrors(errors);
    const [invalid] = Object.keys(errors);
    if (invalid) { focusInvalidInput(event.currentTarget, invalid); return; }
    void transact(async () => {
      const runId = await window.api.workflow.start(workspaceId, workflowId, values, start.fingerprint);
      if (runId) { setStart(null); onOpenRun(runId); }
    }, setStartError);
  };
  const confirm = (title: string, detail: string, action: () => Promise<unknown>) => {
    setConfirmationError(''); setConfirmation({ title, detail, action });
  };
  const removeRuns = (ids: string[], title: string, detail: string) => confirm(title, detail, () => window.api.workflow.clearRuns(workspaceId, ids));
  return <>
    <header className="workflow-definition-header">
      <div className="workflow-definition-identity"><h2 title={displayName}>{displayName}</h2><code>{workflowId}</code></div>
      {definition && <div className="workflow-definition-actions">
        <StatusBadge label={trust} />
        <button className="btn tiny" type="button" aria-haspopup="dialog" aria-expanded={configurationOpen}
          aria-controls={configurationOpen ? configId : undefined} onClick={() => setConfigurationOpen(value => !value)}>{t('配置')}</button>
        <button className="btn tiny" type="button" disabled={busy || !!definition.errors?.length}
          aria-haspopup={definition.trust === 'trusted' ? undefined : 'dialog'} onClick={() => {
            if (definition.trust === 'trusted') mutate(() => window.api.workflow.revokeTrust(workspaceId, workflowId));
            else {
              setTrustError('');
              setTrustReview({ definition, operations: details.trustOperations ?? [] });
            }
          }}>
          {definition.trust === 'trusted' ? t('撤销信任') : t('信任')}
        </button>
        <button className="btn primary" type="button" disabled={busy || !!definition.errors?.length} onClick={() => {
          setStartErrors({}); setStartError(''); setStart({ fingerprint: definition.fingerprint, inputs: details.inputs, values: {} });
        }}>{t('启动运行')}</button>
      </div>}
    </header>
    {error && <p role="alert" className="workflow-definition-error">{error}</p>}
    {!definition && !topology && <p className="workflow-definition-muted">{t('工作流定义不可用')}</p>}
    <div className="workflow-workspace-body">
      <div className={`workflow-workspace-stack workflow-definition-layout${topology ? '' : ' is-history-only'}`}>
        {topology && <WorkflowGraphCanvas topology={topology} configurationId={editorId} selectedId={selectedNodeId}
          onSelect={id => { setSelectedObject(`node:${id}`); setConfigurationOpen(true); }}
          onNavigate={id => setSelectedObject(`node:${id}`)} zoom={zoom} onZoom={setZoom} />}
        <section className="workflow-workspace-bottom workflow-definition-history" aria-labelledby={historyId}>
          <div className="workflow-workspace-bottom-header">
            <h3 id={historyId}>{t('运行记录')}</h3>
            {finishedRuns.length > 0 && <button type="button" className="btn tiny" disabled={busy}
              onClick={() => removeRuns(finishedRuns.map(run => run.runId), t('清空历史'), t('删除此工作流已结束的运行记录'))}>{t('清空历史')}</button>}
          </div>
          <div className="workflow-workspace-scroll workflow-definition-history-scroll" tabIndex={runs.length > 0 ? 0 : undefined} role="group" aria-labelledby={historyId}>
            {runs.length === 0 ? <p className="workflow-definition-muted">{t('尚无运行记录')}</p> : <ul className="workflow-definition-runs">
              {[...activeRuns, ...finishedRuns].map(run => {
                const date = runDate(run.startedAt);
                const status = runStatus(run);
                return <li key={run.runId}>
                  <button type="button" className="workflow-definition-run" title={run.runId}
                    aria-label={t('查看运行 {{date}} · {{status}}', { date, status })} onClick={() => onOpenRun(run.runId)}>
                    <time dateTime={new Date(run.startedAt).toISOString()}>{date}</time>
                    <StatusBadge label={status} attention={run.needsInput} className={`workflow-run-status is-${run.status}`} />
                    <IconChevronRight size={14} />
                  </button>
                  {!isWorkflowRunActive(run.status) && <button type="button" className="btn icon-btn" disabled={busy}
                    aria-label={t('删除运行 {{date}}', { date })} onClick={() => removeRuns([run.runId], t('删除记录'), date)}><IconTrash size={14} /></button>}
                </li>;
              })}
            </ul>}
          </div>
        </section>
      </div>
      {definition && <DefinitionConfiguration definition={definition} details={details} workspaceId={workspaceId} visible={visible}
        open={configurationOpen} busy={busy} error={configurationError} mutate={task => { void transact(task, setConfigurationError); }}
        cardId={configId} editorId={editorId} targets={targets} target={selected} selectObject={setSelectedObject}
        onClose={() => setConfigurationOpen(false)}
        onDelete={() => confirm(t('确认删除'), `${displayName}\n${t('目录将移到回收站')}`, () => window.api.workflow.delete(workspaceId, workflowId))} />}
    </div>
    <AppConfirmDialog open={visible && !!confirmation} title={confirmation?.title ?? ''} detail={confirmation?.detail}
      content={confirmationError && <p role="alert" className="workflow-definition-error">{confirmationError}</p>}
      danger focusCancel busy={busy} onCancel={() => setConfirmation(null)} onConfirm={() => {
        if (confirmation) void transact(async () => { await confirmation.action(); setConfirmation(null); }, setConfirmationError);
      }} />
    <AppConfirmDialog open={visible && !!trustReview} className="workflow-trust-dialog" title={t('信任工作流版本')}
      confirmLabel={t('确认信任')} formId={trustFormId} focusCancel danger busy={busy} confirmDisabled={staleTrustReview}
      onCancel={() => setTrustReview(null)} content={trustReview && <form id={trustFormId} className="workflow-trust-form" onSubmit={confirmTrust}>
        <WorkflowTrustScope review={trustReview} />
        {(staleTrustReview || trustError) && <p role="alert" className="workflow-definition-error">
          {staleTrustReview ? t('工作流定义已变化，请刷新后重试') : trustError}
        </p>}
      </form>} />
    <AppConfirmDialog open={visible && !!start} className="workflow-definition-start-dialog" title={t('启动运行')} confirmLabel={t('确认启动')}
      formId={formId} busy={busy} onCancel={() => setStart(null)} content={start && <form id={formId} aria-label={t('运行参数')} onSubmit={startRun}>
        {start.inputs.length > 0 && <WorkflowInputFields inputs={start.inputs} mode="run" values={start.values} errors={startErrors} busy={busy}
          onChange={(name, value) => {
            setStart({ ...start, values: { ...start.values, [name]: value } });
            setStartErrors(current => ({ ...current, [name]: '' }));
          }} />}
        {startError && <p role="alert" className="workflow-definition-error">{startError}</p>}
      </form>} />
  </>;
}
