import React, { useId, useRef, useState } from 'react';
import { getResolvedLocale, t } from '../../../shared/i18n';
import type { WorkflowDefinitionDetails, WorkflowDefinitionTrustOperation, WorkflowDefinitionUpdate } from '../../../shared/workflow';
import type { WorkflowGraphWorkerRouting } from '../../../shared/workflowGraph';
import { AppConfirmDialog } from '../components/AppConfirmDialog';
import { CustomSelect, type SelectOption } from '../components/CustomSelect';
import { ErrorTipDetails } from '../components/ErrorTip';
import { ContextMenu, type ContextMenuPoint } from '../components/ContextMenu';
import { IconChevronRight, IconClock, IconCopy, IconLayers, IconMore, IconPlay, IconShield, IconSliders } from '../components/icons';
import { WorkflowDrafts, useConfigurationDraft, type ConfigurationDraft } from './workflowDefinitionDraft';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { parseInputDraft, WorkflowInputFields, type WorkflowInputDraft } from './WorkflowInputFields';
import { conditionLabel, graphNodeType, WorkflowGraphCanvas } from './WorkflowGraphCanvas';
import { encodeWorkflowSchedule, workflowScheduleDraft, WorkflowScheduleFields, type WorkflowScheduleError } from './WorkflowScheduleFields';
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

function runDate(at: number): string {
  return new Intl.DateTimeFormat(getResolvedLocale(), { dateStyle: 'short', timeStyle: 'medium' }).format(at);
}

function focusInvalidInput(form: HTMLElement, name: string): void {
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

type Pane = 'general' | 'objects' | null;
type SettingsFocus = string | { input: string };

function DefinitionConfiguration({
  definition, details, workspaceId, open, visible, busy, error, mutate, cardId, editorId,
  targets, target, selectObject, onOpen, onClose, onDelete, onStart, onReview, onRevoke, starting, trust, drafts, children
}: {
  definition: Definition;
  details: WorkflowDefinitionDetails;
  workspaceId: string;
  open: Pane;
  drafts: WorkflowDrafts;
  trust: string;
  starting: boolean;
  onStart: (details: WorkflowDefinitionDetails) => void;
  onReview: () => void;
  onRevoke: () => void;
  visible: boolean;
  busy: boolean;
  error: string;
  mutate: Mutation;
  cardId: string;
  editorId: string;
  targets: SelectOption[];
  target: SelectOption | undefined;
  selectObject: (value: string) => void;
  onOpen: (pane: Pane) => void;
  onClose: () => void;
  onDelete: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const prefix = useId();
  const base = { fingerprint: definition.fingerprint, displayName: definition.description || definition.name, schedule: details.schedule };
  const clean: ConfigurationDraft = { ...base, inputs: {} };
  const [draft, setDraft] = useConfigurationDraft(drafts, workspaceId, definition.name, details);
  const [nameError, setNameError] = useState(false);
  const [copyMessage, setCopyMessage] = useState('');
  const pendingField = useRef<SettingsFocus | null>(null);
  const [, requestFocus] = useState(0);
  const showSettings = (field: SettingsFocus) => {
    pendingField.current = field;
    requestFocus(value => value + 1);
    onOpen('general');
  };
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
  const reset = () => { setDraft(null); setNameError(false); setErrors({}); setScheduleError(null); setInvalidObject(''); pendingPromptFocus.current = ''; };
  const save = (andStart: boolean) => {
    if (!draft || disabled || draft.fingerprint !== base.fingerprint) return;
    if (!draft.displayName.trim()) { setNameError(true); showSettings('name'); return; }
    const invalidNode = Object.entries(draft.nodeEdits ?? {}).find(([, edit]) =>
      edit.task?.trim() === '' || edit.question?.trim() === '');
    const invalidRole = Object.entries(draft.roleEdits ?? {}).find(([, edit]) => edit.responsibility?.trim() === '');
    const invalid = invalidNode ? `node:${invalidNode[0]}` : invalidRole ? `role:${invalidRole[0]}` : '';
    setInvalidObject(invalid);
    if (invalid) {
      if (open === 'objects' && invalid === targetValue && promptRef.current) promptRef.current.focus();
      else { selectPrompt(invalid); onOpen('objects'); }
      return;
    }

    let schedule = draft.schedule.trim();
    if (draft.scheduleDraft) {
      const encoded = encodeWorkflowSchedule(draft.scheduleDraft);
      if ('field' in encoded) {
        setScheduleError(encoded);
        showSettings(encoded.field);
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
    if (invalidInput) { showSettings({ input: invalidInput }); return; }
    mutate(async () => {
      const updated = await window.api.workflow.updateDefinition(workspaceId, definition.name, {
        fingerprint: draft.fingerprint, displayName: draft.displayName.trim(), schedule, inputDefaults,
        ...(schedule && draft.scheduleSessionMode ? { scheduleSessionMode: draft.scheduleSessionMode } : {}),
        ...(draft.nodeEdits ? { nodeEdits: draft.nodeEdits } : {}),
        ...(draft.roleEdits ? { roleEdits: draft.roleEdits } : {})
      });
      // A normalized no-op (e.g. 3.0 → 3) returns false. A fingerprint conflict rejects instead.
      reset();
      if (andStart) {
        const fresh = await window.api.workflow.definitionDetails(workspaceId, definition.name);
        if (!fresh?.definition || fresh.definition.errors?.length || (fresh.definition.fingerprint !== draft.fingerprint) !== updated)
          throw new Error(t('工作流定义已变化，请刷新后重试'));
        onStart(fresh);
      }
    });
  };
  const settingsId = `${prefix}-name-error`;
  const needsRefresh = !!draft && values.fingerprint !== base.fingerprint;
  const [menu, setMenu] = useState<ContextMenuPoint | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [chooseVersion, setChooseVersion] = useState(false);
  const [discard, setDiscard] = useState(false);
  const trusted = definition.trust === 'trusted';
  const scheduleLabel = [definition.schedule, definition.on && t('事件触发')].filter(Boolean).join(' · ') || t('手动触发');
  const triggerLabel = hasTrigger && definition.triggersDisabled ? t('触发已停用')
    : hasTrigger && !trusted ? t('未生效') : '';
  // Preserve the visible tab while WorkflowSideCard finishes its exit.
  const lastPane = useRef<Pane>('general');
  if (open) lastPane.current = open;
  const objectMode = lastPane.current === 'objects';
  const inspection = isNodePanel ? details.topology?.nodes.find(item => `node:${item.id}` === targetValue) : undefined;
  const predicate = inspection?.predicate;
  const joinRule = inspection?.policy && {
    'all-success': t('全部成功'), 'all-settled': t('全部结束'), 'first-success': t('首个成功'),
    quorum: t('至少 {{n}} 项成功', { n: inspection.quorum ?? 0 })
  }[inspection.policy];
  const connected = isNodePanel && details.topology ? details.topology.edges.filter(edge =>
    `node:${edge.to}` === targetValue || `node:${edge.from}` === targetValue) : [];
  return <form className="workflow-definition-form" aria-label={t('配置')} noValidate onSubmit={event => {
    event.preventDefault();
    if (event.target === event.currentTarget) save(false);
  }}>
    <header className="workflow-definition-header">
      <div className="workflow-definition-identity">
        <h2><button type="button" title={base.displayName} onClick={() => showSettings('name')}>{base.displayName}</button></h2>
        <div className="workflow-definition-summary">
          <button type="button" disabled={disabled} onClick={onReview} aria-haspopup="dialog" className={trusted ? 'is-trusted' : 'is-untrusted'}>
            <IconShield size={14}/>{trust}
          </button>
          <button type="button" onClick={() => showSettings('frequency')} title={scheduleLabel}>
            <IconClock size={14}/><span>{scheduleLabel}</span>{triggerLabel && <small className="workflow-definition-warning">{triggerLabel}</small>}
          </button>
          {!!details.inputs.length && <button type="button" onClick={() => showSettings('inputs')}>
            <IconLayers size={14}/>{t('默认参数 {{n}} 项', { n: details.inputs.length })}
          </button>}
        </div>
      </div>
      <div className="workflow-definition-actions">
        <button className="btn tiny" type="button" aria-haspopup="dialog" aria-expanded={!!open}
          aria-controls={open ? cardId : undefined} onClick={() => open ? onClose() : onOpen('general')}>
          <IconSliders size={14}/>{t('配置')}
        </button>
        <button type="button" className="bg-btn ghost" ref={menuButton} aria-haspopup="menu" aria-expanded={!!menu}
          disabled={busy} aria-label={t('更多操作')} onClick={event => {
            const anchor = event.currentTarget;
            const rect = anchor.getBoundingClientRect();
            setMenu(menu ? null : { anchor, x: rect.left, y: rect.bottom });
          }}><IconMore size={16}/></button>
        {menu && visible && <ContextMenu {...menu} excludeCloseRef={menuButton} onClose={() => setMenu(null)}
          items={[...(trusted ? [{ id: 'revoke', label: t('撤销信任') }, { id: 'line', separator: true }] : []),
            { id: 'delete', label: t('删除工作流'), danger: true }]}
          onSelect={id => { setMenu(null); if (id === 'delete') onDelete(); else if (id === 'revoke') onRevoke(); }} />}
        {!trusted && <button type="button" className="btn tiny" disabled={disabled} aria-haspopup="dialog" onClick={onReview}>{t('信任')}</button>}
        <button className={draft ? 'btn' : 'btn primary'} type="button" disabled={disabled} aria-busy={starting || undefined}
          onClick={() => draft ? setChooseVersion(true) : onStart(details)}>
          <IconPlay size={14}/>{t(starting ? '正在启动' : '启动运行')}
        </button>
      </div>
    </header>
    {draft && <div className="workflow-definition-actions workflow-definition-pending">
      <span className="workflow-definition-warning" role="status">{needsRefresh
        ? t('配置版本已变化，请放弃当前修改后再编辑。') : t('尚未保存 · 新版本需重新信任')}</span>
      <button type="button" className="bg-btn ghost" disabled={busy} onClick={() => setDiscard(true)}>{t('放弃修改')}</button>
      <button type="submit" className="btn primary tiny" disabled={disabled || needsRefresh}>{t('保存全部')}</button>
    </div>}
    {(error || definition.errors?.length || definition.warnings?.length || missingStructure) ?
      <div className="workflow-definition-save-messages">
        {error && <p className="workflow-definition-error" role="alert" title={error}>{error}</p>}
        {(definition.errors ?? []).map(message => <ErrorTipDetails key={message} message={message} />)}
        {(definition.warnings ?? []).map(message => <p className="workflow-definition-warning" key={message}>{message}</p>)}
        {missingStructure && <p className="workflow-definition-muted" role="status">{t('缺少工作流结构和节点配置数据，请更新应用后重新打开。')}</p>}
      </div> : null}
    <AppConfirmDialog open={discard && visible} containFocus title={t('放弃所有未保存的修改？')} danger focusCancel
      confirmLabel={t('放弃修改')} onCancel={() => setDiscard(false)} onConfirm={() => { reset(); setDiscard(false); }} />
    <AppConfirmDialog open={chooseVersion && visible} containFocus title={t('选择运行版本')} detail={t('使用已保存版本时，将保留当前草稿。')}
      confirmLabel={t('保存全部并继续')} confirmDisabled={needsRefresh || disabled || !draft} focusCancel
      alternate={{ label: t('使用已保存版本'), onClick: () => { setChooseVersion(false); onStart(details); } }}
      onCancel={() => setChooseVersion(false)} onConfirm={() => { setChooseVersion(false); save(true); }} />
    <div className="workflow-workspace-body">
      {children}
      <WorkflowSideCard open={!!open} visible={visible} title={t('工作流设置')} id={cardId} closeLabel={t('关闭配置')} onClose={onClose}
        label={objectMode ? t('节点与角色') : t('工作流设置')} contentKey={objectMode ? targetValue : 'general'}
        className={objectMode && (worker || role || question) ? 'workflow-definition-inspector is-wide' : 'workflow-definition-inspector'}
        heading={<div className="workflow-definition-tabs">
          <button type="button" aria-pressed={!objectMode} onClick={() => onOpen('general')}>{t('工作流')}</button>
          {!!targets.length && <button type="button" aria-pressed={objectMode} onClick={() => onOpen('objects')}>{t('节点与角色')}</button>}
        </div>}>
        {objectMode ? targetValue && <div id={editorId} role={isNodePanel ? 'tabpanel' : undefined}
          aria-label={isNodePanel ? target?.label : undefined} className="workflow-definition-fields workflow-definition-execution">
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
                menuEnabled={!!open && visible} onChange={value => { setRoleOrigin(undefined); selectObject(value); }} />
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
            </div> : predicate || joinRule ? <section className="workflow-definition-links">
              <h3>{predicate ? t('判断条件') : t('汇合规则')}</h3>
              {predicate ? <code>{predicate.path} = {JSON.stringify(predicate.equals)}</code> : <span>{joinRule}</span>}
            </section> : <p className="workflow-definition-muted" role="status">{t('此节点没有可编辑的设置')}</p>}
            {(worker || role) && <WorkflowWorkerRoutingField key={targetValue} workspaceId={workspaceId} visible={!!open && visible} disabled={disabled}
              value={worker ? configuredRouting(nodeEdit, worker.routing) : configuredRouting(roleEdit, role?.routing)}
              inherited={configuredRouting(assignedRoleEdit, assignedRole?.routing)}
              inheritLabel={assignedRole ? t('继承角色 {{role}}', { role: assignedRole.name }) : defaultRoutingLabel}
              onChange={routing => { if (worker) editNode(worker.id, { routing }); else if (role) editRole(role.id, { routing }); }} />}
            {worker && <label className="workflow-definition-isolation">
              <input className="s-switch" type="checkbox" name={`${prefix}-isolate`} checked={nodeEdit?.isolate ?? worker.isolate} disabled={disabled}
                onChange={event => editNode(worker.id, { isolate: event.target.checked })} />
              <span>{t('使用隔离工作树')}</span>
            </label>}
            {(['from', 'to'] as const).map(direction => {
              const links = connected.filter(edge => `node:${edge[direction]}` === targetValue);
              if (!links.length) return null;
              return <section className="workflow-definition-links" key={direction}>
                <h3>{direction === 'to' ? t('上游依赖') : t('后续分支')}</h3>
                {links.map((edge, index) => {
                  const id = direction === 'to' ? edge.from : edge.to;
                  const label = conditionLabel(edge);
                  return <button key={index} type="button" className="bg-btn ghost" onClick={() => selectObject(`node:${id}`)}>
                    {label && <small>{label}</small>}<span>{details.topology?.nodes.find(item => item.id === id)?.name ?? id}</span><IconChevronRight size={14}/>
                  </button>;
                })}
              </section>;
            })}
        </div> : <section className="workflow-definition-settings" aria-label={t('工作流设置')} ref={element => {
          if (!element || !pendingField.current) return;
          const field = pendingField.current;
          pendingField.current = null;
          queueMicrotask(() => {
            if (!element.isConnected || element.closest('[inert]')) return;
            if (typeof field === 'object') { focusInvalidInput(element, field.input); return; }
            const control = field === 'name' ? element.querySelector<HTMLInputElement>('[name="displayName"]')
              : field === 'inputs' ? element.querySelector<HTMLElement>('[data-defaults] input, [data-defaults] textarea, [data-defaults] [role=combobox], [data-defaults] select')
              : element.ownerDocument.getElementById(`${schedulePrefix}-${field}`);
            const target = control?.querySelector<HTMLElement>('button[aria-pressed=true],button') ?? control;
            target?.focus();
            if (target instanceof HTMLInputElement && field === 'name') target.select();
          });
        }}>
          <WorkflowScheduleFields prefix={schedulePrefix} value={scheduleDraft}
            sessionMode={values.scheduleSessionMode ?? details.scheduleSessionMode ?? 'new'} disabled={disabled} visible={!!open && visible}
            error={scheduleError} onChange={scheduleDraft => {
              setDraft(current => ({ ...(current ?? clean), scheduleDraft }));
              setScheduleError(null);
            }} onSessionModeChange={scheduleSessionMode => setDraft(current => ({ ...(current ?? clean), scheduleSessionMode }))} />
          {hasTrigger && <div className="workflow-definition-trigger">
            {definition.on && <p>{t('事件：{{s}}（冷却 {{m}} 分钟）', { s: definition.on, m: definition.cooldownMin ?? 0 })}</p>}
            {definition.triggersDisabled ? <p className="workflow-definition-warning">{t('触发已停用：不会按定时/事件自动运行，可随时启用')}</p>
              : definition.trust !== 'trusted' && <p className="workflow-definition-warning">{t('触发未生效：点「信任」后才会按定时/事件自动运行')}</p>}
            {definition.nextDueAt !== undefined && <p>{t('下次：{{time}}', { time: runDate(definition.nextDueAt) })}</p>}
            {definition.lastFiredAt !== undefined && <p>{t('上次触发：{{time}}', { time: runDate(definition.lastFiredAt) })}</p>}
            {definition.lastSkip && <p className="workflow-definition-warning">{t('{{time}} 跳过：{{reason}}', { time: runDate(definition.lastSkip.at), reason: definition.lastSkip.reason })}</p>}
            <small>{t('启停立即影响已保存版本')}</small>
            <button type="button" className="btn tiny" disabled={disabled}
              onClick={() => mutate(() => window.api.workflow.setTriggers(workspaceId, definition.name, !!definition.triggersDisabled))}>
              {definition.triggersDisabled ? t('启用触发') : t('停用触发')}
            </button>
          </div>}

          {details.inputs.length > 0 && <fieldset data-defaults=""><legend>{t('默认参数')}</legend>
            <WorkflowInputFields inputs={details.inputs} mode="default" values={values.inputs} errors={errors} busy={disabled}
              onChange={(name, value) => {
                setDraft({ ...values, inputs: { ...values.inputs, [name]: value } });
                setErrors(current => ({ ...current, [name]: '' }));
              }} />
          </fieldset>}
          <fieldset className="workflow-definition-fields">
            <legend>{t('基本信息')}</legend>
            <div className="workflow-definition-field"><label htmlFor={`${prefix}-name`}>{t('显示名称')}</label>
              <input id={`${prefix}-name`} name="displayName" value={values.displayName} disabled={disabled} required
                aria-invalid={nameError || undefined} aria-describedby={nameError ? settingsId : undefined}
                onChange={event => { setNameError(false); setDraft({ ...values, displayName: event.target.value }); }} />
              {nameError && <small id={settingsId} className="workflow-definition-error" role="alert">{t('内容不能为空')}</small>}
            </div>
            <div className="workflow-definition-id"><code>{definition.name}</code>
              <button type="button" className="bg-btn ghost" aria-label={t('复制工作流 ID')} onClick={async () => {
                try { await navigator.clipboard.writeText(definition.name); setCopyMessage(t('已复制')); }
                catch (cause) { setCopyMessage(errorText(cause)); }
              }}><IconCopy size={14}/></button>
              {copyMessage && <small role="status">{copyMessage}</small>}
            </div>
          </fieldset>
        </section>}
      </WorkflowSideCard>
    </div>
  </form>;
}

export function WorkflowDefinitionWorkspace({ workspaceId, workflowId, drafts, visible = true, refreshKey = 0, onOpenRun }: {
  workspaceId: string;
  workflowId: string;
  drafts?: WorkflowDrafts;
  visible?: boolean;
  refreshKey?: number;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element {
  const [localDrafts] = useState(() => new WorkflowDrafts());
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);
  useIpcEvent('workflow:changed', payload => { if (payload?.workspaceId === workspaceId) reload(); });
  const query = useAsyncQuery([workspaceId, workflowId, revision, refreshKey], async () => ({
    workspaceId, workflowId, details: await window.api.workflow.definitionDetails(workspaceId, workflowId)
  }));
  const received = query.data?.workspaceId === workspaceId && query.data.workflowId === workflowId ? query.data.details : undefined;
  return <section className="workflow-definition-workspace" aria-label={t('工作流配置')} data-testid="workflow-definition-workspace">
    {query.error != null && !query.loading && <p role="alert" className="workflow-definition-error">{errorText(query.error)}</p>}
    {received === undefined && query.loading && <p role="status">{t('加载中…')}</p>}
    {received === null && !query.loading && <p>{t('工作流定义不可用')}</p>}
    {received && <DefinitionWorkspaceContent key={`${workspaceId}/${workflowId}`} workspaceId={workspaceId} workflowId={workflowId}
      details={received} drafts={drafts ?? localDrafts} visible={visible} reload={reload} onOpenRun={onOpenRun} />}
  </section>;
}

function DefinitionWorkspaceContent({ workspaceId, workflowId, drafts, details, visible, reload, onOpenRun }: {
  workspaceId: string;
  workflowId: string;
  details: WorkflowDefinitionDetails;
  drafts: WorkflowDrafts;
  visible: boolean;
  reload: () => void;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element {
  const { definition, runs, topology } = details;
  const displayName = definition?.description || runs[0]?.name || workflowId;
  const formId = useId();
  const trustFormId = useId();
  const configId = useId();
  const editorId = useId();
  const operation = useRef(false);
  const [pendingOperation, setPendingOperation] = useState<'start' | 'update' | null>(null);
  const busy = pendingOperation !== null;
  // The host can ask for version approval inside the workbench while start is pending.
  // Close the parameter dialog to release its inert lock, keeping the draft for a retry.
  const starting = pendingOperation === 'start';
  const [error, setError] = useState('');
  const [configurationError, setConfigurationError] = useState('');
  const [configurationOpen, setConfigurationOpen] = useState<Pane>(null);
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
  const trust = definition?.trust === 'trusted' ? t('已信任') : definition?.trust === 'changed' ? t('已修改，待确认') : t('未信任');
  const staleTrustReview = !!trustReview && definition?.fingerprint !== trustReview.definition.fingerprint;
  const transact = async (task: () => Promise<unknown>, report: (message: string) => void, kind: 'start' | 'update' = 'update') => {
    if (operation.current) return;
    operation.current = true;
    setPendingOperation(kind); report('');
    try { await task(); reload(); }
    catch (cause) { report(errorText(cause)); }
    finally { operation.current = false; setPendingOperation(null); }
  };
  const mutate: Mutation = task => { void transact(task, setError); };
  const confirmTrust = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trustReview || staleTrustReview) return;
    if (trustReview.definition.trust === 'trusted') { setTrustReview(null); return; }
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
    }, setStartError, 'start');
  };
  const confirm = (title: string, detail: string, action: () => Promise<unknown>) => {
    setConfirmationError(''); setConfirmation({ title, detail, action });
  };
  const canvas = topology && <WorkflowGraphCanvas topology={topology} configurationId={editorId} inspector={configurationOpen}
    inspectorWidth={configurationOpen === 'objects' && (selected?.value.startsWith('role:') ||
      details.nodes?.some(item => item.id === selectedNodeId)) ? 460 : 360} selectedId={selectedNodeId}
    onSelect={id => { setSelectedObject(`node:${id}`); setConfigurationOpen('objects'); }}
    onNavigate={id => setSelectedObject(`node:${id}`)} zoom={zoom} onZoom={setZoom} />;
  return <>
    {!definition && <header className="workflow-definition-header"><h2>{displayName}</h2></header>}
    {error && <p role="alert" className="workflow-definition-error">{error}</p>}
    {!definition && !topology && <p className="workflow-definition-muted">{t('工作流定义不可用')}</p>}
    {definition ? <DefinitionConfiguration definition={definition} details={details} workspaceId={workspaceId} visible={visible}
        open={configurationOpen} busy={busy} error={configurationError} mutate={task => { void transact(task, setConfigurationError); }}
        cardId={configId} editorId={editorId} targets={targets} target={selected} selectObject={setSelectedObject}
        drafts={drafts} trust={trust} starting={starting} onOpen={setConfigurationOpen} onClose={() => setConfigurationOpen(null)}
        onReview={() => { setTrustError(''); setTrustReview({ definition, operations: details.trustOperations ?? [] }); }}
        onRevoke={() => mutate(() => window.api.workflow.revokeTrust(workspaceId, workflowId))}
        onStart={current => {
          if (!current.definition) return;
          setStartErrors({}); setStartError('');
          setStart({ fingerprint: current.definition.fingerprint, inputs: current.inputs, values: {} });
        }}
        onDelete={() => confirm(t('确认删除'), `${displayName}\n${t('目录将移到回收站')}`, async () => {
          await window.api.workflow.delete(workspaceId, workflowId);
          drafts.write(JSON.stringify([workspaceId, workflowId]), null);
        })}>
      {canvas}
    </DefinitionConfiguration> : canvas && <div className="workflow-workspace-body">{canvas}</div>}
    <AppConfirmDialog open={visible && !!confirmation} containFocus title={confirmation?.title ?? ''} detail={confirmation?.detail}
      content={confirmationError && <p role="alert" className="workflow-definition-error">{confirmationError}</p>}
      danger focusCancel busy={busy} onCancel={() => setConfirmation(null)} onConfirm={() => {
        if (confirmation) void transact(async () => { await confirmation.action(); setConfirmation(null); }, setConfirmationError);
      }} />
    <AppConfirmDialog open={visible && !!trustReview} className="workflow-trust-dialog" title={t('信任工作流版本')}
      hideCancel={trustReview?.definition.trust === 'trusted'}
      confirmLabel={trustReview?.definition.trust === 'trusted' ? t('关闭') : t('确认信任')} formId={trustFormId} focusCancel danger busy={busy} confirmDisabled={staleTrustReview}
      onCancel={() => setTrustReview(null)} content={trustReview && <form id={trustFormId} className="workflow-trust-form" onSubmit={confirmTrust}>
        <WorkflowTrustScope review={trustReview} />
        {(staleTrustReview || trustError) && <p role="alert" className="workflow-definition-error">
          {staleTrustReview ? t('工作流定义已变化，请刷新后重试') : trustError}
        </p>}
      </form>} />
    <AppConfirmDialog open={visible && !!start && !starting} className="workflow-definition-start-dialog" title={t('启动运行')} confirmLabel={t('确认启动')}
      formId={formId} busy={busy} onCancel={() => setStart(null)} content={start && <form id={formId} aria-label={t('运行参数')} onSubmit={startRun}>
        {start.inputs.length > 0 && <p className="workflow-definition-muted">{t('本次参数仅用于这次运行，不会修改默认值。')}</p>}
        {start.inputs.length > 0 && <WorkflowInputFields inputs={start.inputs} mode="run" values={start.values} errors={startErrors} busy={busy}
          onChange={(name, value) => {
            setStart({ ...start, values: { ...start.values, [name]: value } });
            setStartErrors(current => ({ ...current, [name]: '' }));
          }} />}
        {startError && <p role="alert" className="workflow-definition-error">{startError}</p>}
      </form>} />
  </>;
}
