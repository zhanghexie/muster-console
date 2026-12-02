import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowNavigationDefinition } from '../../../shared/workflow';
import { IconChevronDown, IconWorkflow } from './icons';
import { usePresence } from './motion';
import { StatusBadge } from './StatusBadge';
import { useWorkspaceSidebarCollapsed } from '../sidebarPreferences';

export function WorkflowSidebar({ workspaceId, definitions, activeWorkflowId, onSelect }: {
  workspaceId: string | null;
  definitions: WorkflowNavigationDefinition[]; activeWorkflowId?: string; onSelect: (workflowId: string) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useWorkspaceSidebarCollapsed(workspaceId, 'workflows');
  const presence = usePresence(!collapsed && definitions.length > 0);
  const listId = useId();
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
    {presence.mounted && <div className="acc-body"><div className="session-list workflow-sidebar-list">
      {definitions.map(definition => {
        const { workflowId, name, activeCount, needsInput, available, blockedCount = 0, pausedCount = 0 } = definition;
        const status = needsInput ? t('待你答复') : activeCount > blockedCount + pausedCount ? t('运行中')
          : blockedCount ? t('已阻塞') : pausedCount ? t('已暂停') : !available ? t('已删除') : null;
        return <button type="button" key={workflowId}
          className={`session-item workflow-sidebar-item${activeWorkflowId === workflowId ? ' is-pane-open is-pane-focused' : ''}`}
          aria-current={activeWorkflowId === workflowId ? 'page' : undefined}
          onClick={() => onSelect(workflowId)} title={name}>
          <IconWorkflow size={14} /><span className="workflow-sidebar-name">{name}</span>
          {status && <StatusBadge attention={needsInput || blockedCount > 0} label={status} />}
        </button>;
      })}
    </div></div>}
    </div>
  </section>;
}
