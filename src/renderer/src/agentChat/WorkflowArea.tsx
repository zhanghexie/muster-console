/**
 * 调度输入栏旁的「工作流」胶囊 + 上弹面板（dynamic-workflow）。工作区有工作流、活跃 run
 * 或运行历史时常驻（工作流删光后仍可清理历史）；有问用户的待答问题时胶囊高亮并显示「待你答复」。面板 portal 进 .chat-input-shell，
 * 与后台任务面板同一布局与进出场（mp-pop mp-pop-up + usePresence）。
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/i18n';
import { usePresence, MOTION } from '../components/motion';
import { useDismissOnOutsideClick } from '../hooks/useDismissOnOutsideClick';
import { useWorkflowOverview } from './useWorkflowOverview';
import { WorkflowPanel } from './WorkflowPanel';
import { IconWorkflow } from '../components/icons';

export function WorkflowArea(props: { workspaceId: string }): React.JSX.Element | null {
  const { workspaceId } = props;
  const [open, setOpen] = useState(false);
  const presence = usePresence(open, MOTION.menuMs);
  const { overview, reload } = useWorkflowOverview(workspaceId);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const setPanelNode = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
  }, []);
  const [shellEl, setShellEl] = useState<HTMLElement | null>(null);
  const running = overview.active.filter((r) => !r.parentRunId).length;
  const humanAsks = overview.active.filter((r) => r.pendingAsk?.to === 'human').length;
  const visible =
    overview.workflows.length > 0 || overview.active.length > 0 || overview.recent.length > 0 || open || presence.mounted;

  const attachRoot = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    const shell = node?.closest('.chat-input-shell');
    setShellEl(shell instanceof HTMLElement ? shell : null);
  }, []);

  const dismissRefs = useMemo(() => [rootRef, panelRef], []);
  useDismissOnOutsideClick(open, dismissRefs, () => setOpen(false));

  if (!visible) return null;

  const panel = presence.mounted ? (
    <WorkflowPanel
      workspaceId={workspaceId}
      overview={overview}
      stage={presence.stage}
      onClose={() => setOpen(false)}
      onChanged={reload}
      outerRef={setPanelNode}
    />
  ) : null;
  const title = humanAsks > 0 ? t('工作流待你答复') : running > 0 ? t('工作流 {{n}}', { n: running }) : t('工作流');
  const count = humanAsks || running;
  const pending = humanAsks > 0 ? t('{{count}} 项', { count: humanAsks }) : undefined;

  return (
    <div className="agent-composer-bgtasks agent-composer-workflow" ref={attachRoot}>
      <button
        type="button"
        className={`bg-capsule wf-capsule is-icon-only${open ? ' is-open' : ''}${running > 0 ? ' is-running' : ''}${humanAsks > 0 ? ' has-ask' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={title}
        aria-description={pending}
        title={pending ? `${title} · ${pending}` : title}
      >
        <IconWorkflow size={14} />
        {count > 0 && <span className={`bg-capsule-badge${humanAsks ? ' wf-capsule-badge' : ''}`}>{count > 99 ? '99+' : count}</span>}
      </button>
      {panel && shellEl ? createPortal(panel, shellEl) : panel}
    </div>
  );
}
