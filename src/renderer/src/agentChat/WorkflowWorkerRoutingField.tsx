import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowGraphWorkerRouting } from '../../../shared/workflowGraph';
import type { WorkerTargetConfig } from '../../../shared/workerRouting';
import { CustomSelect, type SelectOption } from '../components/CustomSelect';
import { WorkerTargetDialog, type WorkerTargetDialogRequest } from '../components/workerRouting/WorkerTargetDialog';
import { workerRoutingScope, workerRoutingScopeKey } from '../components/workerRouting/workerRoutingScope';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { workflowRoutingLabel, workflowTargetLabel } from './workflowRoutingLabel';

const EXACT = 'exact';
const INHERIT = 'inherit';
const tierValue = (id: string): string => `tier:${id}`;

function explicitTarget(route: WorkflowGraphWorkerRouting | undefined): WorkerTargetConfig | undefined {
  if (!route) return undefined;
  if ('target' in route) return route.target;
  if ('model' in route) return { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui', model: route.model };
  return undefined;
}

export function WorkflowWorkerRoutingField({ workspaceId, value, inherited, inheritLabel, disabled = false, visible = true, onChange }: {
  workspaceId: string;
  value?: WorkflowGraphWorkerRouting;
  inherited?: WorkflowGraphWorkerRouting;
  inheritLabel: string;
  disabled?: boolean;
  visible?: boolean;
  onChange: (value: WorkflowGraphWorkerRouting | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const [tierRevision, setTierRevision] = useState(0);
  const [request, setRequest] = useState<WorkerTargetDialogRequest | null>(null);
  useIpcEvent('workspaces:changed', visible ? () => setWorkspaceRevision(revision => revision + 1) : null);
  useIpcEvent('workerRouting:changed', visible ? event => {
    if (event.kind === 'global' || event.kind === 'workspace' && event.workspaceId === workspaceId) setTierRevision(revision => revision + 1);
  } : null);
  const workspaces = useAsyncQuery(visible ? [workspaceId, workspaceRevision] : null, async () => {
    const snapshot = await window.api.workspaces.list();
    return { workspaceId, scope: workerRoutingScope(snapshot?.workspaces.find(entry => entry.id === workspaceId)) };
  });
  const scope = workspaces.data?.workspaceId === workspaceId ? workspaces.data?.scope : undefined;
  const scopeKey = workerRoutingScopeKey(scope);
  const tiers = useAsyncQuery(visible ? [workspaceId, tierRevision] : null, async () => ({
    workspaceId, rows: await window.api.workerRouting.tiers(workspaceId)
  }));
  const tierRows = (tiers.data?.workspaceId === workspaceId ? tiers.data?.rows : undefined) ?? [];
  const effective = value ?? inherited;
  const targetRef = effective && 'targetRef' in effective ? effective.targetRef : undefined;
  const legacy = useAsyncQuery(visible && scope && targetRef ? [scopeKey, targetRef] : null, async () => ({
    scopeKey, targetRef, reference: await window.api.workerRouting.validate({ scope: scope!, targetRef: targetRef! })
  }));
  const legacyTarget = legacy.data?.targetRef === targetRef && legacy.data?.scopeKey === scopeKey ? legacy.data?.reference.config : undefined;
  const selectedOption = !value ? INHERIT : 'tier' in value ? tierValue(value.tier) : EXACT;
  const effectiveTier = effective && 'tier' in effective ? tierRows.find(row => row.tierId === effective.tier) : undefined;
  const resolved = explicitTarget(effective) ?? legacyTarget;
  const pickerReady = !!scope && !workspaces.loading && visible && !disabled;
  const active = pickerReady && request && workerRoutingScopeKey(request.scope) === scopeKey ? request : null;
  if (request && !active) setRequest(null);

  const options: SelectOption[] = [
    { value: INHERIT, label: inheritLabel },
    ...tierRows.map(tier => ({ value: tierValue(tier.tierId), label: t('档位 {{tier}}', { tier: tier.name }), description: tier.description })),
    { value: EXACT, label: t('指定 Harness 和模型'), disabled: !pickerReady }
  ];
  if (value && 'tier' in value && !tierRows.some(row => row.tierId === value.tier)) {
    options.splice(1, 0, { value: selectedOption, label: t('档位 {{tier}}', { tier: value.tier }), disabled: true });
  }

  const open = () => {
    if (!scope || !pickerReady) return;
    setRequest({ scope, initial: resolved, editing: selectedOption === EXACT, stale: !!targetRef && !legacy.loading && !!legacy.error });
  };
  const close = () => {
    setRequest(null);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const summary = value && 'tier' in value ? undefined
    : resolved ? workflowTargetLabel(resolved) : effectiveTier?.name ?? (effective && workflowRoutingLabel(effective));
  return <div className="workflow-definition-field">
    <label htmlFor={id}>{t('Worker 路由')}</label>
    <CustomSelect id={id} ariaLabel={t('Worker 路由')} value={selectedOption} options={options} disabled={disabled} menuEnabled={visible}
      ariaDescribedBy={summary ? `${id}-detail` : undefined} onChange={next => {
        if (next === EXACT) open();
        else if (next === INHERIT) onChange(null);
        else onChange({ tier: next.slice('tier:'.length) });
      }} />
    {summary && <small id={`${id}-detail`}>{summary}</small>}
    {!workspaces.loading && !scope && <small>{t('工作区来源不可用，无法选择 Harness。')}</small>}
    {tiers.error != null && !tiers.loading && <small role="status">{t('无法读取可用档位')}</small>}
    {targetRef && !legacy.loading && legacy.error != null && <small role="status">{t('此模型引用已失效，请重新选择。')}</small>}
    {selectedOption === EXACT && <div><button type="button" className="btn tiny" disabled={!pickerReady} onClick={open}>
      {t('更换 Harness 和模型')}</button></div>}
    <WorkerTargetDialog request={active} title={t('选择 Harness 和模型')} onClose={close} onSelect={(_reference, _label, target) => {
      if (!active) return;
      onChange({ target });
      close();
    }} />
  </div>;
}
