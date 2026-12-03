import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import { WorkflowRunWorkspace } from '../../src/renderer/src/agentChat/WorkflowRunWorkspace';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import type { WorkflowRunView } from '../../src/shared/workflow';
import type { WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';

applyTheme(builtinTheme((document.documentElement.dataset.fixtureTheme ?? new URLSearchParams(location.search).get('theme')) === 'light' ? 'light' : 'dark')!);
const artifactOutput = {
  verdict: '候选产物通过检查',
  checks: Array.from({ length: 24 }, (_, index) => ({
    artifact: `candidate-${index + 1}.zip`,
    verified: true
  }))
};
const graph: WorkflowGraphSnapshot = {
  version: 'graph.v1', runId: 'fixture', revision: 2, status: 'running', input: { target: '跨平台构建与审查' }, startedAt: 1, updatedAt: 2,
  definition: { version: 'graph.v1', id: 'release', name: '发布审查', architecture: 'dynamic',
    nodes: [{ id: 'plan', name: '规划与校验', type: 'condition', config: { predicate: { path: 'approved', equals: true } } },
      { id: 'build', name: '构建 Windows / macOS / Linux', type: 'agent', task: '检查构建产物并提供验证证据', isolate: true },
      { id: 'review', name: '独立审查', type: 'agent', task: '核验实现与回归证据', isolate: true },
      { id: 'approval', name: '确认候选产物', type: 'approval', config: { question: '是否批准当前候选版本？' } }],
    edges: [{ from: 'plan', to: 'build', condition: { path: 'approved', equals: true } }, { from: 'plan', to: 'review' }, { from: 'build', to: 'approval' }, { from: 'review', to: 'approval' }],
    budget: { maxNodes: 12, maxConcurrency: 2, maxDurationMs: 10000, maxExpansions: 2 } },
  nodes: {
    plan: { id: 'plan', status: 'succeeded', output: { approved: true }, attempts: [] },
    build: { id: 'build', status: 'succeeded', output: artifactOutput,
      attempts: [{ id: 'build-attempt-1', creationKey: 'build-1', startedAt: 1, endedAt: 2, status: 'succeeded', sessionId: 'worker' }] },
    review: { id: 'review', status: 'running', attempts: [{ id: 'review-attempt-1', creationKey: 'review-1', startedAt: 1, status: 'running' }] },
    approval: { id: 'approval', status: 'pending', attempts: [] }
  },
  expansions: { added: { fingerprint: 'test', revision: 2 } },
  events: [
    { seq: 1, at: 1, type: 'condition-evaluated', nodeId: 'plan', detail: '候选配置校验通过' },
    { seq: 2, at: 2, type: 'agent-started', nodeId: 'build', detail: '已关联隔离 Worker' },
    ...Array.from({ length: 24 }, (_, index) => ({
      seq: index + 3, at: (index + 3) * 1000, type: 'agent-started' as const, nodeId: 'review',
      detail: `审查进度 ${index + 1} / 24`
    }))
  ]
};
const run: WorkflowRunView = {
  runId: graph.runId, name: graph.definition.id, status: 'running', delegates: '2/4', activeMinutes: 2,
  startedAt: graph.startedAt, updatedAt: graph.updatedAt, log: [], graph, graphVersionId: '9a20fbc45e36a7c1'
};
window.api = new Proxy(window.api, {
  get: (api, key) => key === 'workflow' ? { runDetails: async () => ({ run, descendants: [] }) } : Reflect.get(api, key)
});

createRoot(document.getElementById('root')!).render(
  <KeybindingProvider>
    <div style={{ height: '100vh', background: 'var(--surface-canvas)' }}>
      <WorkflowRunWorkspace workspaceId="fixture" runId={run.runId}
        sessions={[{ id: 'worker', type: 'terminal', name: '构建 Worker', workspaceId: 'fixture', createdAt: 1 }]}
        onOpenSession={(sessionId, runName) => {
          document.body.dataset.openedSession = JSON.stringify({ sessionId, runName });
          document.body.dataset.sessionOpenCount = String(Number(document.body.dataset.sessionOpenCount ?? 0) + 1);
        }} />
    </div>
  </KeybindingProvider>
);
