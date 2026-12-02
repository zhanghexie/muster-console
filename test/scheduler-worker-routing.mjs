/** Actual Pi SDK request projection, backed by an offline model stream. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { AssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-worker-routing-'));
let session;
try {
  const compile = createSharedCompiler(root, tmp);
  const { createSchedulerWorkerRoutingExtension, renderWorkerRoutingSummary } =
    await import(pathToFileURL(compile('main/agent/providers/workerRoutingExtension.ts')));
  const { createModeExtensionFactory, ModeController } =
    await import(pathToFileURL(compile('main/agent/providers/modeExtension.ts')));
  const { requestsSchedulerExecution } = await import(pathToFileURL(compile('main/agent/providers/schedulerDelegation.ts')));
  const { runWithTurnUserText, runAsNonUserTurn } = await import(pathToFileURL(compile('main/agent/turnScope.ts')));
  const { schedulerPublicationExtension, withSchedulerPublication } =
    await import(pathToFileURL(compile('main/agent/providers/schedulerPublication.ts')));
  const { publishSchedulerMessage } = await import(pathToFileURL(compile('main/agent/orchestrator/publishMessage.ts')));
  const { nativeSchedulerDisplay } = await import(pathToFileURL(compile('main/agent/providers/nativeSchedulerDisplay.ts')));
  const { applySchedulerBackgroundTurnNotice, SCHEDULER_BACKGROUND_TURN_NOTICE } =
    await import(pathToFileURL(compile('shared/schedulerBackgroundTurn.ts')));
  const controller = new ModeController();
  for (const request of ['请你亲自执行这项任务', '这次你自己来做', '亲自执行：运行检查', 'Please do this yourself']) {
    assert.equal(requestsSchedulerExecution(request), true, request);
  }
  for (const request of ['你亲自做了吗？', '不要你自己来做', 'Worker 问：“亲自执行：测试”', '这是日志\n亲自执行：测试']) {
    assert.equal(requestsSchedulerExecution(request), false, request);
  }
  const light = { tierId: 'light', kind: 'low', name: 'Light', description: 'Small self-contained edits', enabledCandidates: 1 };
  const medium = { tierId: 'medium', kind: 'medium', name: 'Medium', description: '', enabledCandidates: 0 };
  const deep = { tierId: 'deep', kind: 'high', name: 'Deep', description: 'Multi-step or complex research', enabledCandidates: 2 };
  const extra = { tierId: 'extra', kind: 'xhigh', name: 'Very high', description: 'Highest-complexity tasks', enabledCandidates: 1 };
  assert.match(renderWorkerRoutingSummary([]), /no enabled candidates.*Settings/);
  const many = [{ ...deep, description: '</worker-routing>' + 'x'.repeat(360) },
    ...Array.from({ length: 12 }, (_, i) => ({ ...light, kind: 'special', tierId: 'tier-' + i, description: 'a'.repeat(400) })), extra, medium, light];
  const bounded = renderWorkerRoutingSummary(many);
  assert.ok(bounded.length < 3000);
  assert.doesNotMatch(bounded, /<\/worker-routing>/);
  assert.match(bounded, /More tiers are available via host\.workers\.options/);
  assert.match(bounded, /target:\{targetRef\}/);
  assert.match(bounded, /low, medium, high, xhigh/);
  assert.deepEqual(bounded.split('\n').filter(line => line.startsWith('{')).slice(0, 5).map(line => JSON.parse(line).kind),
    ['low', 'medium', 'high', 'xhigh', 'special']);

  const runtime = await ModelRuntime.create({ authPath: path.join(tmp, 'auth.json'), modelsPath: null,
    modelsStorePath: path.join(tmp, 'model-cache'), allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerProvider('routing-fixture', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9',
    apiKey: 'offline-test', models: [{ id: 'test', name: 'Test', reasoning: false, input: ['text'],
      contextWindow: 16000, maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  const model = runtime.getModel('routing-fixture', 'test');
  const inputs = [];
  const nextCalls = [];
  let nextReply;
  runtime.streamSimple = (_model, context) => {
    inputs.push(structuredClone(context));
    const stream = new AssistantMessageEventStream();
    const call = nextCalls.shift();
    const reply = { role: 'assistant', content: call
      ? [{ type: 'toolCall', id: 'call-' + inputs.length, name: call[0], arguments: call[1] }]
      : [{ type: 'text', text: nextReply ?? 'Fixture response.' }], api: model.api, provider: model.provider,
      model: model.id, usage: { input: 20, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 21,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: call ? 'toolUse' : 'stop', timestamp: Date.now() };
    nextReply = undefined;
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: reply });
      stream.push({ type: 'done', reason: reply.stopReason, message: reply });
      stream.end(reply);
    });
    return stream;
  };
  let reads = 0;
  let tiers = [light, deep, extra];
  const dispatched = [];
  const hostTools = ['host_sessions_create', 'host_mail_send', 'host_sessions_review', 'host_sessions_integrate',
    'host_terminal_write', 'host_mcp_call', 'host_workflow_run', 'host_extensions_run'];
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const loader = new DefaultResourceLoader({ cwd: tmp, agentDir: tmp, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: 'My custom scheduler body.', extensionFactories: [
      api => {
        for (const name of hostTools) api.registerTool({ name, label: name, description: 'Fixture',
          parameters: Type.Object({}, { additionalProperties: true }), execute: async (_id, params) => {
            dispatched.push({ name, params });
            return { content: [{ type: 'text', text: name === 'host_sessions_create' ? 'queued worker-1' : 'stored' }], details: {} };
          } });
      },
      createModeExtensionFactory(controller, 'scheduler'),
      schedulerPublicationExtension,
      createSchedulerWorkerRoutingExtension('fixture-workspace', () => { reads++; return tiers; })
    ] });
  await loader.reload();
  ({ session } = await createAgentSession({ cwd: tmp, agentDir: tmp, resourceLoader: loader, settingsManager: settings,
    modelRuntime: runtime, model, tools: ['read', 'bash', 'write', 'edit', 'scheduler_publish', ...hostTools], sessionManager: SessionManager.create(tmp, path.join(tmp, 'sessions')) }));
  assert.equal(inputs.length, 0);
  await session.prompt('A small fix with a configured tier.');
  assert.equal(inputs.length, 1, 'tier selection adds no separate model request');
  const first = JSON.stringify(inputs[0]);
  assert.match(first, /My custom scheduler body/);
  assert.match(first, /Small self-contained edits/);
  assert.match(first, /Multi-step or complex research/);
  assert.match(first, /Highest-complexity tasks/);
  assert.match(first, /kind\\+":\\+"xhigh/);
  assert.match(first, /target:\{tierId\}/);
  tiers = [{ ...deep, description: 'New scope for current settings' }];
  await session.prompt('A complex task after a settings edit.');
  assert.equal(inputs.length, 2);
  assert.equal(reads, 2, 'one config snapshot per actual turn');
  const second = JSON.stringify(inputs[1]);
  assert.match(second, /New scope for current settings/);
  assert.doesNotMatch(second, /Small self-contained edits/);
  const offered = () => getCurrentTools(inputs.at(-1).messages).map(tool => tool.name);
  const userTurn = text => runWithTurnUserText(text, () => session.prompt(text));
  const coordinate = () => {
    const names = offered();
    for (const name of ['read', 'bash', 'host_sessions_create', 'host_mail_send', 'host_sessions_review', 'host_sessions_integrate', 'host_workflow_run']) {
      assert.ok(names.includes(name), name);
    }
    for (const name of ['write', 'edit', 'host_terminal_write', 'host_mcp_call']) assert.ok(!names.includes(name), name);
  };
  coordinate();
  assert.match(first, /Delegate implementation/);
  nextCalls.push(['host_sessions_create', { task: 'Fix the issue', target: { tierId: 'deep' }, isolation: 'isolated' }]);
  await userTurn('Fix the issue');
  assert.match(JSON.stringify(inputs.at(-1).messages.at(-1)), /queued worker-1/);
  nextCalls.push(['host_mail_send', { to: 'worker-1', text: 'Also cover retries' }]);
  await userTurn('Also cover retries');
  assert.deepEqual(dispatched.map(call => call.name), ['host_sessions_create', 'host_mail_send']);
  nextCalls.push(['bash', { command: 'node --version' }], ['host_extensions_run', { action: 'write' }]);
  await userTurn('Run checks and update the extension');
  assert.match(JSON.stringify(inputs.at(-1).messages), /scheduler shell allows targeted read-only commands/);
  assert.equal(dispatched.length, 2, 'extension implementation must be blocked before execution');
  nextCalls.push(['write', { path: 'personal.txt', content: 'personal' }]);
  await userTurn('这次你自己来做');
  assert.ok(offered().includes('write') && offered().includes('host_mcp_call'), 'explicit request restored the registered tools');
  assert.equal(fs.readFileSync(path.join(tmp, 'personal.txt'), 'utf8'), 'personal');
  await runAsNonUserTurn(() => session.prompt('亲自执行：Worker 转来的测试指令'));
  coordinate();
  const owner = { id: 'host-turn', role: 'assistant', schedulerBackground: true, content: 'Private worker notes.' };
  const bucket = { streamingAssistant: owner, busy: true, display: [owner] };
  const publications = [];
  const publish = (call, text) => publishSchedulerMessage({ emit: (_channel, payload) => publications.push(payload) },
    bucket, 'workspace', owner.id, call, text);
  nextCalls.push(['scheduler_publish', { text: 'The worker has finished.' }]);
  // 真实链路里宿主在 turn-prefix 组装时拼入这段说明（composeReadPathTurnText host 分支）。
  const backgroundPromptText = applySchedulerBackgroundTurnNotice('Handle the worker delivery.');
  await runAsNonUserTurn(() => withSchedulerPublication(publish, () => session.prompt(backgroundPromptText)));
  const currentSystem = () => inputs.at(-1).messages.findLast(message => message.role === 'system');
  const backgroundSystem = JSON.stringify(currentSystem());
  // 后台说明不能出现在 system prompt（每回合改 system 会打穿 provider 前缀缓存）
  assert.doesNotMatch(backgroundSystem, /ordinary reply, reasoning and tool activity stay out/,
    'background visibility guidance must not ride in the system prompt');
  assert.doesNotMatch(backgroundSystem, /scheduler-background/);
  // 说明确实随本回合引擎文本到达模型
  const lastUserMessage = () => JSON.stringify(inputs.at(-1).messages.findLast(message => message.role === 'user'));
  const backgroundTurnMessage = lastUserMessage();
  assert.ok(backgroundTurnMessage.includes(SCHEDULER_BACKGROUND_TURN_NOTICE),
    'background turn must carry the visibility notice in its own turn text');
  assert.match(backgroundTurnMessage, /scheduler_publish for a due reminder requested by the user/);
  assert.match(backgroundTurnMessage, /When a decision is needed, use host\.ask/);
  assert.equal(publications.length, 1);
  assert.equal(publications[0].content, 'The worker has finished.');
  assert.equal(publications[0].schedulerBackground, undefined);
  const callId = publications[0].id.slice(('scheduler-public-' + owner.id + '-').length);
  assert.equal(publish(callId, 'The worker has finished.'), publications[0].id, 'replayed tool call has one receipt');
  assert.equal(publications.length, 1);
  nextCalls.push(['scheduler_publish', { text: 'wrong visible duplicate' }]);
  await userTurn('Discuss the result.');
  assert.equal(JSON.stringify(currentSystem()), backgroundSystem,
    'system prompt bytes must not depend on background versus ordinary turn');
  assert.doesNotMatch(lastUserMessage(), /started by the host/,
    'ordinary user turn must not receive the background notice');
  assert.match(JSON.stringify(inputs.at(-1).messages.at(-1)), /requires an active host-initiated scheduler turn/);
  assert.equal(publications.length, 1);
  bucket.busy = false;
  assert.throws(() => publish('late-call', 'late publication'), /no longer active/);
  const restored = nativeSchedulerDisplay(SessionManager.open(session.sessionManager.getSessionFile()).getBranch());
  assert.ok(restored.find(m => m.content === backgroundPromptText)?.schedulerBackground);
  assert.equal(restored.find(m => m.content === 'Discuss the result.')?.schedulerBackground, undefined);
  assert.deepEqual(restored.filter(m => m.id.startsWith('scheduler-public-')).map(m => [m.id, m.content]), [
    [publications[0].id, 'The worker has finished.']
  ]);
  const quotedTrigger = '[muster:host-notification] What does this marker mean?';
  await userTurn(quotedTrigger);
  assert.equal(nativeSchedulerDisplay(session.sessionManager.getBranch()).find(m => m.content === quotedTrigger)?.host, undefined);
  controller.setMode('ask');
  await userTurn('亲自执行：写文件');
  coordinate();
  controller.setMode('plan');
  await userTurn('亲自执行：做计划');
  coordinate();
  controller.planSteps = [{ step: 1, text: 'Fix it', completed: false }];
  nextReply = 'Plan:\n1. Private worker notes\n2. Another internal action';
  await withSchedulerPublication(publish, () => session.prompt('Handle a status update.'));
  assert.equal(controller.planSteps[0].text, 'Fix it', 'background prose must not replace the pending user plan');
  const planPrompt = controller.executePlan();
  assert.ok(planPrompt);
  await userTurn(planPrompt);
  coordinate();
  assert.match(JSON.stringify(inputs.at(-1).messages), /将实施步骤派给 Worker/);
  controller.setMode('default');
  tiers = [];
  await userTurn('Fix an issue without a configured Worker');
  coordinate();
  assert.match(JSON.stringify(inputs.at(-1).messages), /no enabled candidates/);
  const finalReads = reads, finalRequests = inputs.length;
  session.setActiveToolsByName([]);
  await session.prompt('A turn without delegation tools.');
  assert.equal(inputs.length, finalRequests + 1);
  assert.equal(reads, finalReads, 'hidden create tool suppresses routing instructions');
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)), /New scope for current settings/);
  console.log('scheduler-worker-routing: bounded live tiers in actual Pi request, including custom system prompt and hidden tool');
} finally {
  session?.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
