/** Subagent workspace selection uses the bound parent, before creating resources. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subagent-delegate-'));
try {
  const compile = createSharedCompiler(root, tmp);
  const { delegateTask } = await import(pathToFileURL(compile('main/tasks/delegate.ts')).href);
  const { sessionsHost } = await import(pathToFileURL(compile('main/capabilities/hosts/sessions.ts')).href);
  const { runAsAgentSession, runAsSchedulerTool, isSchedulerInvocation } = await import(pathToFileURL(compile('main/agent/agentScope.ts')).href);
  const { observeSessions } = await import(pathToFileURL(compile('main/sessions/observe.ts')).href);
  const parent = { id: 'parent', workspaceId: 'parent-ws', runtime: 'pi' };
  const cfg = { activeWorkspaceId: 'other-ws', defaultRuntime: 'pi', workspaces: [
    { id: 'parent-ws', path: tmp }, { id: 'other-ws', path: tmp }
  ] };
  let reached = 0;
  const ctx = {
    config: { get: () => cfg },
    resolveBubbleWorkspaceId: () => 'other-ws',
    sessions: {
      get: id => id === parent.id ? parent : undefined,
      list: () => [parent],
      isChatRuntime: () => true,
      createTerminal: async () => { reached++; throw new Error('fixture-stop-before-create'); }
    }
  };
  const input = { task: 'read only', parentSessionId: parent.id, isolate: false, skipConcurrencyQueue: true };
  await assert.rejects(() => delegateTask(ctx, { ...input, workspaceId: 'other-ws' }), /同一工作区/);
  assert.equal(reached, 0, '跨区拒绝必须早于建会话');
  await assert.rejects(() => delegateTask(ctx, input), /fixture-stop-before-create/);
  assert.equal(reached, 1, '默认区必须跟父，活动工作区变化不影响派活');
  const { applyInheritMeta } = await import(pathToFileURL(compile('main/sessions/createTerminal.ts')).href);
  parent.runtime = 'codex-gui';
  parent.modelOverride = { providerId: 'codex-gui', modelId: 'gpt-6.2-sol' };
  parent.modelParameters = { reasoning: 'max' };
  const rows = [parent];
  Object.assign(ctx.sessions, { get: id => rows.find(row => row.id === id), list: () => rows, listByWorkspace: id => rows.filter(row => row.workspaceId === id),
    ensureStatusToken() {}, clearDonePhase() {},
    async createTerminal(options) {
      assert.equal(isSchedulerInvocation(), false, 'the Worker launch uses its bound identity');
      const child = { id: 'child', type: 'terminal', name: options.name, createdAt: 2, ...options };
      applyInheritMeta(child, options.inheritMeta);
      rows.push(child);
      return child;
    } });
  ctx.agentSessions = { send: async () => ({ ok: true }), isBusy: () => false, observe: () => undefined };
  const create = () => sessionsHost['sessions.create'](ctx, { task: 'read only', isolation: 'shared', asSubagent: true, inherit: true, select: false });
  await assert.rejects(() => runAsSchedulerTool(create), /需要会话身份/);
  const created = await runAsSchedulerTool(() => runAsAgentSession(parent.id, create));
  const child = rows.find(row => row.id === created.sessionId);
  assert.equal(child.parentSessionId, parent.id);
  assert.equal(child.workspaceId, parent.workspaceId);
  assert.equal(created.status, 'started');
  assert.deepEqual(created.routing, {
    parentSessionId: parent.id,
    resolved: { config: { runtimeId: 'codex-gui', surface: 'gui', model: parent.modelOverride, modelParameters: { reasoning: 'max' } } }
  });
  assert.deepEqual(observeSessions(ctx, { sessionId: child.id }).routing, created.routing);
  const { createAgentTerminalSession } = await import(pathToFileURL(compile('main/sessions/createTerminal.ts')).href);
  const { resolveSessionTarget } = await import(pathToFileURL(compile('main/sessions/targets.ts')).href);
  const target = await resolveSessionTarget(cfg, { workspaceId: 'parent-ws' });
  rows.splice(1);
  const creation = { isChatRuntime: () => false, config: ctx.config, sessions: rows, runtimes: { get: () => { parent.archived = true; return { enabled: true }; } } };
  await assert.rejects(() => createAgentTerminalSession(creation, { parentSessionId: parent.id, force: true }, target), /父会话已归档或删除/);
  assert.equal(rows.length, 1, '创建过程中父被归档，最终入表必须拒绝');
  rows.length = 0;
  await assert.rejects(() => createAgentTerminalSession(creation, { parentSessionId: parent.id, force: true }, target), /父会话已归档或删除/);
  console.log('subagent-delegate: workspace guard and parent default passed');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
