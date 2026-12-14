/** Chromium fixture for new-task-composer-scenario.mjs. Use --target ".open-task,.new-task-form". */
import { fixture } from '../../.agents/skills/ui-verification/assets/fixture-api';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { StoreProvider } from '../../src/renderer/src/store';
import { AppTipHost } from '../../src/renderer/src/components/AppTip';
import { TooltipHost } from '../../src/renderer/src/components/Tooltip';
import { useComposerMenus } from '../../src/renderer/src/components/agentComposer/useComposerMenus';
import { ComposerModelCluster } from '../../src/renderer/src/components/agentComposer/ComposerModelCluster';
import { NewTaskDialog } from '../../src/renderer/src/components/NewTaskDialog';
import { WorkerTargetDialog } from '../../src/renderer/src/components/workerRouting/WorkerTargetDialog';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import type { AgentRuntimeEntry } from '../../src/shared/types';
import { pickerCatalog } from '../unit/helpers/picker-catalog';

const english = new URLSearchParams(location.search).get('locale') === 'en';
const path = '/Users/dev/Projects/muster-console';
const workspace = { id: 'demo', name: 'Muster', path, openedAt: 0, controlRoot: path, rootsRevision: 1,
  defaultRootId: 'root', roots: [{ id: 'root', path }, { id: 'docs', path: '/Users/dev/Projects/muster-docs' }] };
const runtimes = [
  { id: 'pi', label: 'Muster Core', surface: 'chat', enabled: true, builtin: true },
  { id: 'codex', label: 'Codex CLI', surface: 'pty', enabled: true, builtin: true }
] as AgentRuntimeEntry[];
const state = Object.assign(fixture, { taskStarts: 0, finishValidation: () => {} });
const targetRef = 'wr1.' + 'a'.repeat(32);
const groups = [
  ['DeepSeek', 'DeepSeek V4 Pro', 'DeepSeek Flash'],
  ['OpenAI', 'gpt-6.2-sol', 'gpt-6.1-terra'],
  ['OpenCode Go', 'DeepSeek V4.1 Flash', 'Claude Haiku 5.5', 'GLM 5.1']
];
const models = groups.flatMap(([providerId, ...ids]) => ids.map(modelId =>
  ({ providerId, modelId, label: modelId, group: { id: providerId, label: providerId } })));
const controls = [{
  descriptor: { id: 'reasoning', semantic: 'reasoning' as const, label: english ? 'Reasoning effort' : '思考强度', apply: 'next-turn' as const,
    supportsDefault: true, options: ['low', 'high', 'max'].map(value => ({ value, label: value })) },
  override: null, effectiveValue: 'high', source: 'engine' as const
}];
let refreshed = false;
const values: Record<string, unknown> = {
  'config.get': { locale: english ? 'en' : 'zh-CN', defaultRuntime: 'pi', workspaces: [workspace],
    llm: { providers: [{ id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] }] } },
  'workspaces.list': { workspaces: [workspace], activeWorkspaceId: workspace.id },
  'workspaces.listFiles': { files: [], rootsRevision: 1 },
  'fs.cancelQuery': undefined,
  'runtimes.list': runtimes,
  'runtimes.availability': { runtimes, acpAgents: [], checkedAt: 1 },
  'sessions.precheck': { isolate: false, dirty: false },
  'agentSession.listPiModes': [{ id: 'creator', name: '创造模式' }],
  'agentSession.listHarnessPickerChoices': { checkedAt: 1, choices: [
    { harnessId: 'muster-core', runtimeId: 'pi', label: 'Muster Core', surface: 'gui', available: true, status: 'available' },
    { harnessId: 'claude', runtimeId: 'claude', surface: 'gui', label: 'Claude Code', available: true, status: 'available' },
    { harnessId: 'codex', runtimeId: 'codex-gui', surface: 'gui', label: 'Codex', available: true, status: 'available' },
    { harnessId: 'antigravity', runtimeId: 'acp', acpPresetId: 'antigravity', surface: 'gui', label: 'Antigravity', available: false, status: 'disabled' },
    { harnessId: 'hermes', runtimeId: 'acp', acpPresetId: 'hermes', surface: 'gui', label: 'Hermes Agent', available: false, status: 'disabled' },
    { harnessId: 'pi', runtimeId: 'pi-external', surface: 'gui', label: 'Pi', available: true, status: 'available' },
    { harnessId: 'zcode', runtimeId: 'zcode-gui', surface: 'gui', label: 'ZCode', available: false, status: 'not_configured' },
    { harnessId: 'codex', runtimeId: 'codex', label: 'Codex CLI', surface: 'cli', available: true, status: 'available' }
  ] },
  'agentSession.getHarnessModelSelections': {},
  'agentSession.describeModelParameters': { runtimeId: 'pi', providerId: 'openai', modelId: '', parameters: [] },
  'agent.listSkills': { skills: Array.from({ length: 23 }, (_, i) => ({
    name: i === 0 ? 'review' : 'validation-' + i, description: '校验工作区文档内容', filePath: '/demo/' + i + '/SKILL.md'
  })) }
};
function api(route = '', parent: any = window.api): any {
  return new Proxy(() => {}, {
    get: (_, key) => key === 'then' ? undefined : api(route ? route + '.' + String(key) : String(key), parent[key]),
    apply: (_, __, args) => {
      if (route === 'shell.pathForFile') return '';
      if (route === 'workerRouting.reference') return Promise.resolve({ targetRef, config: args[0].config });
      if (route === 'workerRouting.validate') return new Promise(resolve => {
        state.finishValidation = () => resolve({ targetRef, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui' } });
      });
      if (route === 'agentSession.readHarnessPickerCatalog') {
        const request = args[0];
        if (request.harness?.runtimeId === 'claude') {
          if (request.refresh) refreshed = true;
          const result = pickerCatalog(request, { canRefresh: true, state: refreshed ? 'ready' : 'missing',
            warning: refreshed ? undefined : english ? 'Model catalog has not been read. Refresh it manually.' : '尚未读取模型目录，请手动刷新',
            models: refreshed ? [{ providerId: 'claude', modelId: 'sonnet', label: 'Sonnet' }] : [] });
          return request.refresh ? new Promise(resolve => setTimeout(() => resolve(result), 350)) : Promise.resolve(result);
        }
        return Promise.resolve(pickerCatalog(request, request.harness?.surface === 'cli'
          ? { models: [{ providerId: 'openai', modelId: 'gpt-5', label: 'GPT-5' }] } : { models, controls }));
      }
      return Object.hasOwn(values, route) ? Promise.resolve(structuredClone(values[route])) : parent(...args);
    }
  });
}
window.api = api();
applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);

function TaskFixture() {
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState(false);
  const menus = useComposerMenus(undefined);
  return <StoreProvider><KeybindingProvider>
    <TooltipHost /><AppTipHost />
    <main style={{ position: 'fixed', inset: 0, padding: '18px 32px', background: 'var(--surface-canvas)', color: 'var(--fg-primary)' }}>
      {!open && !reference && <div style={{ display: 'flex', gap: 16 }}>
        <button type="button" className="btn open-task" onClick={() => setOpen(true)}>打开任务表单</button>
        <button type="button" className="btn open-reference" onClick={() => setReference(true)}>插入模型引用</button>
      </div>}
      <h3>工作区更新</h3>
      <p>今天的任务已整理到看板，可以在会话里继续查看每个任务的处理进展。</p>
      <h4>本周安排</h4>
      <p>周一　确认需求范围和里程碑，拆分任务并安排评审。</p>
      <p>周二　整理最新的界面设计，核对浅色和深色主题。</p>
      <p>周三　走查键盘导航、窗口缩放和表单提交流程。</p>
      <p>周四　复查待办事项，更新使用说明并同步进度。</p>
      <p>周五　整理本周工作与下周计划。</p>
    </main>
    {!open && <div style={{ position: 'fixed', bottom: 12, right: 24 }}>
      <ComposerModelCluster interactionActive statusModel="Muster Core" harnessId="muster-core" {...menus}
        chatStatus={{ modelPickerTarget: { sessionId: 'fixture', selectHarness: true },
          onModelConfiguration: async () => ({ ok: true, applied: 'immediate' }) }} />
    </div>}
    <WorkerTargetDialog mention request={reference ? { scope: { workspaceId: workspace.id, rootId: 'root', rootsRevision: 1 } } : null}
      onClose={() => setReference(false)} onSelect={() => setReference(false)} />
    <NewTaskDialog open={open} workspace={workspace} runtimes={runtimes} onClose={() => setOpen(false)}
      onDelegate={async () => { state.taskStarts++; return { notified: false }; }}
      onBlankSession={async () => { state.taskStarts++; }} />
  </KeybindingProvider></StoreProvider>;
}
createRoot(document.getElementById('root')!).render(<TaskFixture />);
