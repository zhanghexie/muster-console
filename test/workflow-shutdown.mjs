/** Graph shutdown owns accepted host callbacks and native command resources. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-shutdown-'));
const workspace = path.join(folder, 'workspace');
const runtimes = [];
let releaseHost;
const until = async (predicate, label) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out: ${label}`);
};
const processAlive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
try {
  fs.mkdirSync(workspace, { recursive: true });
  const compile = createSharedCompiler(repo, folder);
  const { WorkflowRuntime } = await import(pathToFileURL(compile('main/workflow/runtime.ts')).href);
  const { workflowsDir } = await import(pathToFileURL(compile('main/workflow/store.ts')).href);
  const writeGraph = (id, node) => {
    const directory = path.join(workflowsDir(workspace), id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'graph.json'), JSON.stringify({
      version: 'graph.v1', id, name: id, architecture: 'single', nodes: [node], edges: [],
      budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 30000, maxExpansions: 0 }
    }));
  };
  let hostAccepted = false, hostAborted = false, hostCalls = 0;
  const events = [];
  const pendingHost = new Promise(resolve => { releaseHost = resolve; });
  const deps = {
    workspaceIds: () => ['one'], workspaceRoot: () => workspace, emit: (_workspaceId, event) => events.push(event),
    ensureTrusted: async (_ws, wf) => ({ source: 'existing-trust', fingerprint: wf.fingerprint }), trustState: () => 'trusted', delegate: async () => ({}),
    executeTool: async (_workspaceId, name, _params, signal) => {
      assert.equal(name, 'fixture.accepted');
      hostAccepted = true; hostCalls++;
      signal.addEventListener('abort', () => { hostAborted = true; }, { once: true });
      // An accepted host callback may still be unwinding after abort. Shutdown must await it.
      await pendingHost;
      return { ok: true, result: 'late-host-result' };
    },
    setInterval: () => 0, clearInterval() {}
  };
  let runtime = new WorkflowRuntime(deps); runtimes.push(runtime);
  const details = runId => runtime.runDetails('one', runId)?.run;
  writeGraph('accepted-host', { id: 'tool', name: 'Accepted host callback', type: 'tool', config: { tool: 'fixture.accepted' } });
  const toolRun = await runtime.startRun('one', 'accepted-host', {});
  await until(() => hostAccepted, 'accepted host callback');

  const pidFile = path.join(workspace, 'command.pid');
  const startsFile = path.join(workspace, 'command.starts');
  const executable = String.raw`const fs=require('node:fs');fs.appendFileSync(process.argv[2],'started\n');fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);`;
  writeGraph('owned-command', { id: 'command', name: 'Owned command', type: 'command', config: {
    command: process.execPath, args: ['-e', executable, pidFile, startsFile], timeoutMs: 30000
  } });
  const commandRun = await runtime.startRun('one', 'owned-command', {});
  await until(() => fs.existsSync(pidFile), 'native command entered user code');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(processAlive(pid), true);
  const commandAttempt = details(commandRun.runId).graph.nodes.command.attempts[0];

  writeGraph('pending-decision', { id: 'decision', name: 'Pending decision', type: 'decision', config: { question: 'Continue after restart?', options: ['continue', 'stop'] } });
  const decisionRun = await runtime.startRun('one', 'pending-decision', {});
  const beforeDecision = await until(() => details(decisionRun.runId)?.pendingAsk && details(decisionRun.runId), 'scheduler decision');
  const decisionAttempt = beforeDecision.graph.nodes.decision.attempts[0];
  let shutdownSettled = false;
  const shutdown = runtime.shutdown();
  const closing = shutdown.then(() => { shutdownSettled = true; });
  assert.equal(runtime.shutdown(), shutdown, 'concurrent shutdown callers share resource cleanup');
  await until(() => hostAborted && !processAlive(pid), 'host abort and native command cleanup');
  assert.equal(shutdownSettled, false, 'shutdown awaits an accepted host callback even after abort and command cleanup');
  releaseHost(); await closing;
  assert.equal(runtime.commands.size, 0, 'shutdown drains owned native command resources');
  assert.equal(details(toolRun.runId).graph.nodes.tool.output, undefined, 'late host success cannot settle a detached graph');
  await assert.rejects(runtime.startRun('one', 'pending-decision', {}), /已关闭/);

  runtime = new WorkflowRuntime(deps); runtimes.push(runtime); runtime.resumeAll();
  await until(() => events.filter(event => event.runId === decisionRun.runId && event.trigger === 'ask').length === 2,
    'decision waiter reattached after durable record load');
  const restored = await until(() => details(decisionRun.runId)?.pendingAsk && details(decisionRun.runId), 'restored scheduler decision');
  assert.equal(restored.pendingAsk.askId, beforeDecision.pendingAsk.askId);
  assert.equal(restored.graph.nodes.decision.attempts[0].creationKey, decisionAttempt.creationKey);
  assert.equal(restored.graph.nodes.decision.attempts.length, 1, 'resuming a pending decision does not create another attempt');
  runtime.reply('one', decisionRun.runId, restored.pendingAsk.askId, 'continue');
  await until(() => details(decisionRun.runId)?.status === 'completed', 'resumed decision completion');
  const interrupted = await until(() => details(commandRun.runId)?.status === 'failed' && details(commandRun.runId), 'interrupted command recovery');
  assert.equal(interrupted.graph.nodes.command.attempts[0].creationKey, commandAttempt.creationKey);
  assert.match(interrupted.graph.nodes.command.error, /记录结果前中断/);
  assert.equal(fs.readFileSync(startsFile, 'utf8'), 'started\n', 'an interrupted command is never executed again on automatic resume');
  assert.equal(hostCalls, 1, 'an accepted side effect is not replayed after shutdown');
  console.log('workflow shutdown: accepted callback drain, native command cleanup, durable decision resume and no command replay passed');
} finally {
  releaseHost?.();
  await Promise.allSettled(runtimes.map(runtime => runtime.shutdown()));
  fs.rmSync(folder, { recursive: true, force: true });
}
