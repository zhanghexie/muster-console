import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import { WorkflowSidebar } from '../../src/renderer/src/components/WorkflowSidebar';
import '../../src/renderer/src/agentChat/WorkflowRunWorkspace.css';

applyTheme(builtinTheme((document.documentElement.dataset.fixtureTheme ?? new URLSearchParams(location.search).get('theme')) === 'light' ? 'light' : 'dark')!);
createRoot(document.getElementById('root')!).render(
  <aside className="left-panel" style={{ width: 'min(280px, 100vw)', background: 'var(--surface-canvas)' }}>
    <WorkflowSidebar workspaceId="fixture" activeWorkflowId="release" activeRunId="current" definitions={[
      { workflowId: 'release', name: '跨平台发布审查工作流与构建检查', available: true, activeCount: 1, needsInput: true },
      { workflowId: 'approval', name: '发布审批', available: true, activeCount: 0, needsInput: false }
    ]} runs={[
      { runId: 'current', workflowId: 'release', name: '跨平台发布审查', status: 'waiting', startedAt: Date.UTC(2026, 11, 11, 8, 30), needsInput: true },
      { runId: 'previous', workflowId: 'release', name: '跨平台发布审查', status: 'completed', startedAt: Date.UTC(2026, 11, 10, 8, 30), needsInput: false }
    ]} onSelect={() => {}} onSelectRun={() => {}} />
    <div className="panel-header sub"><span>工作会话</span></div>
    <div className="session-list"><div className="session-item">版本交付与测试</div></div>
  </aside>
);
