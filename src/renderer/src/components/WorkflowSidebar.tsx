import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getResolvedLocale, t } from '../../../shared/i18n';
import { isWorkflowRunActive, type WorkflowNavigationDefinition, type WorkflowNavigationRun } from '../../../shared/workflow';
import { AppConfirmDialog } from './AppConfirmDialog';
import { ContextMenu, type ContextMenuPoint } from './ContextMenu';
import { IconChevronDown, IconClock, IconWorkflow } from './icons';
import { usePresence } from './motion';
import { StatusBadge } from './StatusBadge';
import { useWorkspaceSidebarCollapsed } from '../sidebarPreferences';
import { useScopedState } from '../hooks/useScopedState';

type RunMenu = ContextMenuPoint & { workflowId: string; runId?: string };
type OpenMenu = (target: RunMenu) => void;

function menuTriggers(open: (point: ContextMenuPoint) => void): {
  onContextMenu: React.MouseEventHandler<HTMLButtonElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>;
} {
  return {
    onContextMenu: event => {
      event.preventDefault();
      open({ anchor: event.currentTarget, x: event.clientX, y: event.clientY });
    },
    onKeyDown: event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      open({ anchor: event.currentTarget, x: bounds.left, y: bounds.bottom });
    }
  };
}

function runStatus(run: WorkflowNavigationRun): string {
  if (run.needsInput) return t('待你答复');
  if (run.graphStatus === 'blocked') return t('已阻塞');
  if (run.graphStatus === 'paused') return t('已暂停');
  switch (run.status) {
    case 'running': return t('运行中');
    case 'waiting': return t('等待中');
    case 'completed': return t('已完成');
    case 'failed': return t('失败');
    case 'cancelled': return t('已取消');
    case 'interrupted': return t('已中断');
  }
}

function WorkflowBranch({ definition, runs, active, selectedRunId, onSelect, onSelectRun, openMenu }: {
  definition: WorkflowNavigationDefinition;
  runs: readonly WorkflowNavigationRun[];
  active: boolean;
  selectedRunId?: string;
  onSelect: (workflowId: string) => void;
  onSelectRun: (runId: string) => void;
  openMenu: OpenMenu;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { workflowId, name, activeCount, needsInput, available, blockedCount = 0, pausedCount = 0 } = definition;
  const [expandedOverride, setExpanded] = useScopedState<boolean | undefined>([active, selectedRunId], undefined);
  const expanded = runs.length > 0 && (expandedOverride ?? active);
  const presence = usePresence(expanded);
  const id = useId();
  const status = needsInput ? t('待你答复') : activeCount > blockedCount + pausedCount ? t('运行中')
    : blockedCount ? t('已阻塞') : pausedCount ? t('已暂停') : !available ? t('已删除') : null;
  const definitionSelected = active && !selectedRunId;
  const hasFinishedRuns = runs.some(run => !isWorkflowRunActive(run.status));
  const locale = getResolvedLocale();
  const dates = useMemo(() => ({
    compact: new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    full: new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' })
  }), [locale]);
  return <li>
    <div className="workflow-sidebar-parent">
      {runs.length > 0 && <button type="button" className="workflow-sidebar-toggle"
        aria-label={t(expanded ? '收起 {{name}} 的运行记录' : '展开 {{name}} 的运行记录', { name })}
        aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        <IconWorkflow size={14} className="workflow-sidebar-icon" />
        <IconChevronDown size={14} className="panel-header-chevron" />
      </button>}
      <button type="button" className={`session-item workflow-sidebar-item${definitionSelected ? ' is-pane-open is-pane-focused' : ''}`}
        aria-current={definitionSelected ? 'page' : undefined} onClick={() => onSelect(workflowId)} title={name}
        {...(hasFinishedRuns ? menuTriggers(point => openMenu({ ...point, workflowId })) : {})}>
        <span className="session-state-slot">{runs.length === 0 && <IconWorkflow size={14} />}</span>
        <span className="workflow-sidebar-name">{name}</span>
        {status && <StatusBadge attention={needsInput || blockedCount > 0} label={status} />}
      </button>
    </div>
    <div id={id} className={`acc${presence.stage === 'in' ? ' is-open' : ''}`} {...presence.spread}
      aria-hidden={!expanded || undefined} {...(!expanded ? { inert: '' } : {})}>
      {presence.mounted && <div className="acc-body"><ul className="workflow-sidebar-runs" aria-label={t('{{name}} 的运行记录', { name })}>
        {runs.map(run => {
          const selected = run.runId === selectedRunId;
          const status = runStatus(run);
          const label = t('查看运行 {{date}} · {{status}}', { date: dates.full.format(run.startedAt), status });
          return <li key={run.runId}>
            <button type="button" className={`session-item workflow-sidebar-item workflow-sidebar-run${selected ? ' is-pane-open is-pane-focused' : ''}`}
              data-workflow-run-id={run.runId} title={label} aria-label={label} aria-current={selected ? 'page' : undefined}
              onClick={() => onSelectRun(run.runId)}
              {...(!isWorkflowRunActive(run.status) ? menuTriggers(point => openMenu({ ...point, workflowId, runId: run.runId })) : {})}>
              <span className="session-tree-indent" aria-hidden />
              <span className="session-state-slot"><IconClock size={13} /></span>
              <time className="workflow-sidebar-name" dateTime={new Date(run.startedAt).toISOString()}>{dates.compact.format(run.startedAt)}</time>
              <StatusBadge label={status} attention={run.needsInput || run.graphStatus === 'blocked'} className={`workflow-run-status is-${run.status}`} />
            </button>
          </li>;
        })}
      </ul></div>}
    </div>
  </li>;
}

export function WorkflowSidebar({ workspaceId, definitions, runs, activeWorkflowId, activeRunId, onSelect, onSelectRun }: {
  workspaceId: string | null;
  definitions: readonly WorkflowNavigationDefinition[];
  runs: readonly WorkflowNavigationRun[];
  activeWorkflowId?: string;
  activeRunId?: string;
  onSelect: (workflowId: string) => void;
  onSelectRun: (runId: string) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useWorkspaceSidebarCollapsed(workspaceId, 'workflows');
  const presence = usePresence(!collapsed && definitions.length > 0);
  const listId = useId();
  const [menu, setMenu] = useState<RunMenu | null>(null);
  const [confirmation, setConfirmation] = useState<{ workflowId: string; runIds: string[]; title: string; detail: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const runsByWorkflow = useMemo(() => {
    const groups = new Map<string, WorkflowNavigationRun[]>();
    for (const run of runs) {
      const group = groups.get(run.workflowId);
      if (group) group.push(run);
      else groups.set(run.workflowId, [run]);
    }
    for (const group of groups.values()) group.sort((a, b) =>
      Number(isWorkflowRunActive(b.status)) - Number(isWorkflowRunActive(a.status)) || b.startedAt - a.startedAt);
    return groups;
  }, [runs]);
  const targets = menu ? (runsByWorkflow.get(menu.workflowId) ?? [])
    .filter(run => !isWorkflowRunActive(run.status) && (!menu.runId || run.runId === menu.runId)) : [];
  const menuTitle = menu?.runId ? t('删除记录') : t('清空历史');
  const confirmDelete = async () => {
    if (!workspaceId || !confirmation || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const count = await window.api.workflow.clearRuns(workspaceId, confirmation.runIds);
      setConfirmation(null);
      if (count > 0 && activeRunId && confirmation.runIds.includes(activeRunId)) onSelect(confirmation.workflowId);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  };
  if (!definitions.length) return null;
  return <section aria-label={t('工作流')}>
    <div className="panel-header sub"><div className="panel-header-label"><span>{t('工作流')}</span>
      <button type="button" className="panel-header-toggle" aria-label={collapsed ? t('展开工作流') : t('折叠工作流')}
        aria-expanded={!collapsed} aria-controls={listId} onClick={() => setCollapsed(value => !value)}>
        <IconChevronDown size={13} className="panel-header-chevron" />
      </button>
    </div></div>
    <div id={listId} className={`acc${presence.stage === 'in' ? ' is-open' : ''}`} {...presence.spread}
      aria-hidden={collapsed || undefined} ref={node => { if (node) node.inert = collapsed; }}>
    {presence.mounted && <div className="acc-body"><ul className="session-list workflow-sidebar-list">
      {definitions.map(definition => <WorkflowBranch key={definition.workflowId} definition={definition}
        runs={runsByWorkflow.get(definition.workflowId) ?? []} active={activeWorkflowId === definition.workflowId}
        selectedRunId={activeWorkflowId === definition.workflowId ? activeRunId : undefined}
        onSelect={onSelect} onSelectRun={onSelectRun} openMenu={setMenu} />)}
    </ul></div>}
    </div>
    {menu && targets.length > 0 && <ContextMenu x={menu.x} y={menu.y} anchor={menu.anchor}
      items={[{ id: 'remove-runs', label: menuTitle, danger: true }]}
      onClose={() => setMenu(null)} onSelect={() => {
        setMenu(null);
        setDeleteError('');
        setConfirmation({ workflowId: menu.workflowId, runIds: targets.map(run => run.runId), title: menuTitle,
          detail: menu.runId ? new Intl.DateTimeFormat(getResolvedLocale(), { dateStyle: 'short', timeStyle: 'medium' }).format(targets[0].startedAt)
            : t('删除此工作流已结束的运行记录') });
      }} />}
    <AppConfirmDialog open={!!confirmation} title={confirmation?.title ?? ''} detail={confirmation?.detail}
      content={deleteError && <p role="alert">{deleteError}</p>} danger focusCancel containFocus busy={deleting}
      onCancel={() => setConfirmation(null)} onConfirm={() => void confirmDelete()} />
  </section>;
}
