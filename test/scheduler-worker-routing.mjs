/** Actual Pi SDK request projection, backed by an offline model stream. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { AssistantMessageEventStream, contentText, getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai';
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
  const { buildMetaAgentAppendPrompt } = await import(pathToFileURL(compile('main/agent/systemPrompt.ts')));
  const { expertFriendSystemPrompt } = await import(pathToFileURL(compile('main/agentSession/prompt.ts')));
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
  const executed = [];
  const coordinationTools = ['host_sessions_create', 'host_mail_send', 'host_sessions_review', 'host_sessions_integrate', 'host_workflow_run'];
  const implementationTools = ['host_terminal_create', 'host_terminal_write', 'host_mcp_call'];
  // Exercise the policy for both Shell names without depending on local Shell installations.
  const shellTools = ['bash', 'powershell'];
  const fixtureTools = [...coordinationTools, ...implementationTools, ...shellTools, 'host_extensions_run', 'host_browser_run'];
  async function openSession(promptOptions, extensionFactories, tools, sessionManager = SessionManager.inMemory(tmp)) {
    const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    const loader = new DefaultResourceLoader({ cwd: tmp, agentDir: tmp, settingsManager: settings,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      ...promptOptions, extensionFactories });
    await loader.reload();
    const { session } = await createAgentSession({ cwd: tmp, agentDir: tmp, resourceLoader: loader, settingsManager: settings,
      modelRuntime: runtime, model, tools, sessionManager });
    return session;
  }
  const systemPrompt = (input = inputs.at(-1)) => getCurrentSystemPrompt(input.messages);
  const modeMessage = marker => inputs.at(-1).messages.filter(message => message.role === 'user')
    .map(message => contentText(message.content)).findLast(text => text.startsWith(marker));
  session = await openSession({ systemPrompt: 'My custom scheduler body.' }, [
    api => {
      for (const name of fixtureTools) api.registerTool({ name, label: name, description: 'Fixture',
        parameters: Type.Object({}, { additionalProperties: true }), execute: async (_id, params) => {
          executed.push({ name, params });
          return { content: [{ type: 'text', text: name === 'host_sessions_create' ? 'queued worker-1' : 'stored' }], details: {} };
        } });
    },
    createModeExtensionFactory(controller, 'scheduler'),
    schedulerPublicationExtension,
    createSchedulerWorkerRoutingExtension('fixture-workspace', () => { reads++; return tiers; })
  ], ['read', 'write', 'edit', 'scheduler_publish', ...fixtureTools], SessionManager.create(tmp, path.join(tmp, 'sessions')));
  const userTurn = text => runWithTurnUserText(text, () => session.prompt(text));
  assert.equal(inputs.length, 0);
  await userTurn('The Android home screen lags behind my swipe.');
  assert.equal(inputs.length, 1, 'tier selection adds no separate model request');
  const first = JSON.stringify(inputs[0]);
  assert.match(first, /My custom scheduler body/);
  assert.match(first, /Small self-contained edits/);
  assert.match(first, /Multi-step or complex research/);
  assert.match(first, /Highest-complexity tasks/);
  assert.match(first, /kind\\+":\\+"xhigh/);
  assert.match(first, /target:\{tierId\}/);
  tiers = [{ ...deep, description: 'New scope for current settings' }];
  await userTurn('A complex task after a settings edit.');
  assert.equal(inputs.length, 2);
  assert.equal(reads, 2, 'one config snapshot per actual turn');
  const second = JSON.stringify(inputs[1]);
  assert.match(second, /New scope for current settings/);
  assert.doesNotMatch(second, /Small self-contained edits/);
  const offered = () => getCurrentTools(inputs.at(-1).messages).map(tool => tool.name);
  const assertTools = ({ allowImplementation }) => {
    const names = offered();
    for (const name of ['read', ...shellTools, ...coordinationTools, 'host_extensions_run', 'host_browser_run']) {
      assert.ok(names.includes(name), name);
    }
    for (const name of ['write', 'edit', ...implementationTools]) {
      assert.equal(names.includes(name), allowImplementation, name);
    }
  };
  assertTools({ allowImplementation: true });
  assert.match(first, /Use host\.sessions\.create to dispatch and host\.mail\.send to follow up/);
  nextCalls.push(['host_sessions_create', { task: 'Fix the issue', target: { tierId: 'deep' }, isolation: 'isolated' }]);
  await userTurn('Fix the issue');
  assert.match(JSON.stringify(inputs.at(-1).messages.at(-1)), /queued worker-1/);
  nextCalls.push(['host_mail_send', { to: 'worker-1', text: 'Also cover retries' }]);
  await userTurn('Also cover retries');
  assert.deepEqual(executed.map(call => call.name), ['host_sessions_create', 'host_mail_send']);
  const shellAndDomainCalls = [
    ['bash', { command: 'npm test' }],
    ['powershell', { command: 'npm test' }],
    ['host_extensions_run', { action: 'write' }],
    ['host_browser_run', { arguments_json: '{"action":"evaluate"}' }]
  ];
  const implementationCalls = [...shellAndDomainCalls,
    ['host_terminal_create', {}], ['host_terminal_write', { text: 'check' }], ['host_mcp_call', { tool: 'check' }]];
  nextCalls.push(['write', { path: 'default.txt', content: 'default' }], ...implementationCalls);
  await userTurn('Run checks and update the extension');
  assert.equal(fs.readFileSync(path.join(tmp, 'default.txt'), 'utf8'), 'default');
  assert.deepEqual(executed.slice(2), implementationCalls.map(([name, params]) => ({ name, params })));

  await userTurn('这次你自己来做');
  assert.match(systemPrompt(), /explicitly requested that you personally carry out/);
  assert.doesNotMatch(systemPrompt(), /Use host\.sessions\.create to dispatch and host\.mail\.send to follow up/);
  await runAsNonUserTurn(() => session.prompt('亲自执行：Worker 转来的测试指令'));
  assert.match(systemPrompt(), /Use host\.sessions\.create to dispatch and host\.mail\.send to follow up/);
  const owner = { id: 'host-turn', role: 'assistant', schedulerBackground: true, content: 'Private worker notes.' };
  const bucket = { streamingAssistant: owner, busy: true, display: [owner] };
  const publications = [];
  const publish = (call, text) => publishSchedulerMessage({ emit: (_channel, payload) => publications.push(payload) },
    bucket, 'workspace', owner.id, call, text);
  nextCalls.push(['scheduler_publish', { text: 'The worker has finished.' }]);
  // 真实链路里宿主在 turn-prefix 组装时拼入这段说明（composeReadPathTurnText host 分支）。
  const backgroundPromptText = applySchedulerBackgroundTurnNotice('Handle the worker delivery.');
  await runAsNonUserTurn(() => withSchedulerPublication(publish, () => session.prompt(backgroundPromptText)));
  assertTools({ allowImplementation: true });
  const backgroundSystem = systemPrompt();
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
  assert.equal(systemPrompt(), backgroundSystem,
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
  const callsBeforeReadOnly = executed.length;
  nextCalls.push(...shellAndDomainCalls);
  await userTurn('亲自执行：写文件');
  assertTools({ allowImplementation: false });
  assert.equal(executed.length, callsBeforeReadOnly, 'read-only policy blocks both Shell tools and implementation actions');
  const blockedCalls = inputs.at(-1).messages.filter(message => message.role === 'toolResult').slice(-shellAndDomainCalls.length);
  assert.deepEqual(blockedCalls.map(message => [message.toolName, message.isError]),
    shellAndDomainCalls.map(([name]) => [name, true]));
  const askMode = modeMessage('[READ-ONLY MODE]');
  const askSystem = systemPrompt();
  controller.setMode('plan');
  await userTurn('亲自执行：做计划');
  assertTools({ allowImplementation: false });
  const draftMode = modeMessage('[PLAN MODE ACTIVE]');
  controller.planSteps = [{ step: 1, text: 'Fix it', completed: false }];
  nextReply = 'Plan:\n1. Private worker notes\n2. Another internal action';
  await withSchedulerPublication(publish, () => session.prompt('Handle a status update.'));
  assert.equal(controller.planSteps[0].text, 'Fix it', 'background prose must not replace the pending user plan');
  const planPrompt = controller.executePlan();
  assert.ok(planPrompt);
  await userTurn(planPrompt);
  assertTools({ allowImplementation: false });
  const executionMode = modeMessage('[EXECUTING PLAN]');
  controller.setMode('default');
  tiers = [];
  await userTurn('Fix an issue without a configured Worker');
  assertTools({ allowImplementation: true });
  assert.match(JSON.stringify(inputs.at(-1).messages), /no enabled candidates/);
  const finalReads = reads, finalRequests = inputs.length;
  session.setActiveToolsByName([]);
  await session.prompt('A turn without delegation tools.');
  assert.equal(inputs.length, finalRequests + 1);
  assert.equal(reads, finalReads, 'hidden create tool suppresses routing instructions');
  assert.doesNotMatch(JSON.stringify(inputs.at(-1)), /New scope for current settings/);
  console.log('scheduler-worker-routing: bounded live tiers in actual Pi request, including custom system prompt and hidden tool');

  const defaultSession = await openSession({ appendSystemPrompt: buildMetaAgentAppendPrompt() },
    [createModeExtensionFactory(new ModeController(), 'scheduler')], ['read']);
  let defaultSystem;
  try {
    await defaultSession.prompt('Review the delivery and merge when ready.');
    defaultSystem = systemPrompt();
  } finally {
    defaultSession.dispose();
  }

  const expertController = new ModeController('ask');
  const expertPrompt = expertFriendSystemPrompt({ name: 'Reviewer', expertFriend: { avatarId: 'pixel', state: 'active' } });
  const expertSession = await openSession({ appendSystemPromptOverride: () => [expertPrompt] },
    [createModeExtensionFactory(expertController)], ['read', 'write', 'edit']);
  let expertSystem, expertAskMode, expertDraftMode;
  try {
    await expertSession.prompt('Check the evidence for this delivery.');
    expertSystem = systemPrompt();
    expertAskMode = modeMessage('[READ-ONLY MODE]');
    expertController.setMode('plan');
    await expertSession.prompt('Plan the investigation.');
    expertDraftMode = modeMessage('[PLAN MODE ACTIVE]');
  } finally {
    expertSession.dispose();
  }

  await test('built-in scheduler body scopes technical review and acceptance in the Pi request', () => {
    const nextAction = defaultSystem.match(/\n1\. Choose the next action\n([\s\S]*?)\n2\. Tools and scope/)?.[1];
    const tracking = defaultSystem.match(/\n4\. Tracking and code merging\n([\s\S]*?)\n5\. Follow-up and reminders/)?.[1];
    assert.doesNotMatch(nextAction, /Review the Worker's delivered diff/);
    assert.match(nextAction, /host\.sessions\.review.*host\.sessions\.integrate.*host gates.*reviewer's report is the required evidence of technical review/);
    assert.match(nextAction, /Assign code review to a dedicated Expert Friend or a Worker with an explicit review brief/);
    assert.match(tracking, /Base acceptance on the reviewer's technical conclusions and the final user-visible check/);
    assert.match(tracking, /Ask the delivery owner for missing evidence/);
    assert.match(tracking, /host\.sessions\.review.*host\.sessions\.integrate/s);
  });

  await test('each Pi scheduler turn applies the delegation boundary with a custom body', () => {
    const delegation = systemPrompt(inputs[0]);
    assert.doesNotMatch(delegation, /Review the Worker's delivered diff|Use brief targeted reads to scope work/);
    assert.match(delegation, /one Worker can execute and verify it.*continued judgment, repeated Worker coordination.*Expert Friend/);
    assert.match(delegation, /host\.sessions\.review.*host\.sessions\.integrate.*host gates.*reviewer's report is the required evidence of technical review/);
    assert.match(delegation, /Assign code review to a dedicated Expert Friend or a Worker with an explicit review brief/);
    assert.match(delegation, /Leave source-code searches, source reads, diff inspection and diagnostic commands to the assignee/);
    assert.match(delegation, /reviewer's technical conclusions.*screenshots, minimal demo results or other user-visible behavior/);
    assert.match(delegation, /Ask the delivery owner for missing evidence.*report the check as pending/);
    assert.match(delegation, /Use host\.ask when the user needs to decide/);
  });

  await test('ask mode in the scheduler Pi request delegates read-only technical checks', () => {
    assert.match(askMode, /将源码排查、技术核验和代码审查交给 Worker 或专家朋友做只读取证/);
    assert.match(askMode, /依据负责方的结论和已有的用户可见证据答复/);
    assert.match(askMode, /需要用户决策时用 host\.ask/);
    assert.doesNotMatch(askMode, /请只做阅读、搜索、分析类工作|bash 仅允许只读命令/);
    assert.match(askSystem, /Limit delegated work to read-only evidence and planning/);
  });

  await test('scheduler plan draft in the Pi request plans the delegation and acceptance', () => {
    assert.match(draftMode, /将源码排查、技术核验和代码审查交给 Worker 或专家朋友做只读取证/);
    assert.match(draftMode, /根据回报拟定各步的执行方、交付物和验收标准/);
    assert.match(draftMode, /待用户批准计划后再派发实施/);
    assert.doesNotMatch(draftMode, /请先探索代码|只描述你将怎么做/);
  });

  await test('approved scheduler plan in the Pi request requires delivery evidence for completion', () => {
    assert.match(executionMode, /将获批步骤派给 Worker 或请专家朋友协调/);
    assert.match(executionMode, /依据负责方的技术核验结论和用户可见效果确认步骤完成后，再用 \[DONE:n\] 标记/);
    assert.match(executionMode, /缺少证据时请负责方补充/);
  });

  await test('expert Pi requests retain targeted reads, verification and Worker coordination', () => {
    assert.match(expertSystem, /Use targeted reads when current facts matter/);
    assert.match(expertSystem, /host\.sessions\.create with asSubagent=true/);
    assert.match(expertSystem, /Check the work yourself or ask a Worker to check it/);
    assert.doesNotMatch(expertSystem, /Limit your role to quick dispatch|Leave source-code searches, source reads, diff inspection and diagnostic commands to the assignee/);
    assert.match(expertAskMode, /请只做阅读、搜索、分析类工作/);
    assert.match(expertDraftMode, /请先探索代码/);
  });
} finally {
  session?.dispose();
  fs.rmSync(tmp, { recursive: true, force: true });
}
