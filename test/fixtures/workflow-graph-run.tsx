import '../../.agents/skills/ui-verification/assets/fixture-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import '../../src/renderer/src/styles/bgTasks.css';
import '../../src/renderer/src/styles/dialogs.css';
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
const startedAt = Date.UTC(2026, 11, 11, 7, 52);
const graph: WorkflowGraphSnapshot = {
  version: 'graph.v1', runId: 'fixture', revision: 2, status: 'running', input: { target: '跨平台构建与审查' }, startedAt, updatedAt: startedAt + 34_000,
  definition: { version: 'graph.v1', id: 'release', name: '发布审查', architecture: 'dynamic',
    nodes: [{ id: 'plan', name: '规划与校验', type: 'condition', config: { predicate: { path: 'approved', equals: true } } },
      { id: 'sum', name: '计算 4 + 6', type: 'command', config: { command: 'calculate' } },
      { id: 'build', name: '构建 Windows / macOS / Linux', type: 'agent', task: '检查构建产物并提供验证证据', isolate: true },
      { id: 'review', name: '独立审查', type: 'agent', task: '核验实现与回归证据', isolate: true },
      { id: 'approval', name: '确认候选产物', type: 'approval', config: { question: '是否批准当前候选版本？' } }],
    edges: [{ from: 'plan', to: 'build', condition: { path: 'matched', equals: true } }, { from: 'plan', to: 'review' }, { from: 'build', to: 'approval' }, { from: 'review', to: 'approval' }],
    budget: { maxNodes: 12, maxConcurrency: 2, maxDurationMs: 10000, maxExpansions: 2 } },
  nodes: {
    plan: { id: 'plan', status: 'succeeded', startedAt: startedAt + 2_000, endedAt: startedAt + 2_003, output: { matched: true }, attempts: [] },
    sum: { id: 'sum', status: 'succeeded', startedAt, endedAt: startedAt + 529, output: { code: 0, stdout: '10\n', stderr: '' }, attempts: [] },
    build: { id: 'build', status: 'succeeded', output: artifactOutput,
      attempts: [{ id: 'build-attempt-1', creationKey: 'build-1', startedAt: startedAt + 4_000, endedAt: startedAt + 7_000, status: 'succeeded', sessionId: 'worker' }] },
    review: { id: 'review', status: 'running', attempts: [{ id: 'review-attempt-1', creationKey: 'review-1', startedAt: startedAt + 10_000, status: 'running' }] },
    approval: { id: 'approval', status: 'skipped', attempts: [] }
  },
  expansions: { added: { fingerprint: 'test', revision: 2 } },
  events: [
    { seq: 1, at: startedAt + 2_000, type: 'node.ready', nodeId: 'plan' },
    { seq: 2, at: startedAt + 2_001, type: 'node.running', nodeId: 'plan' },
    { seq: 3, at: startedAt + 3_000, type: 'node.succeeded', nodeId: 'plan' },
    { seq: 4, at: startedAt + 4_000, type: 'node.session-associated', nodeId: 'build' },
    { seq: 5, at: startedAt + 8_000, type: 'run.paused' },
    { seq: 6, at: startedAt + 9_000, type: 'run.running' },
    ...Array.from({ length: 24 }, (_, index) => ({
      seq: index + 7, at: startedAt + (index + 10) * 1000, type: 'node.progress', nodeId: 'review',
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
        renderSession={session => <p data-session-id={session.id}>{session.name}</p>} />
    </div>
  </KeybindingProvider>
);
