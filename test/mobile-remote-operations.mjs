import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const Module = require('node:module');
const originalLoad = Module._load;
const previousExtension = require.extensions['.ts'];
let createMobileOperations;
let MobileSchedulerGrants;
let persistGuiEntry;
let mobileSignalEndpoints;
let isWebIpcAllowed;
let attachmentDir;
let messagingTurnIdentity;
let userDataStorage;
let imageChunkBytes;
let mobileProtocolVersion;
let MobileFrameReader;
let packMobileFrames;
let parseMobileRequest;
const attachmentHost = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mobile-files-'));
const workerDirectory = path.join(attachmentHost, 'out', 'main', 'attachments');
fs.mkdirSync(workerDirectory, { recursive: true });
fs.writeFileSync(path.join(workerDirectory, 'worker.mjs'), `
import { parentPort, workerData } from 'node:worker_threads';
parentPort.postMessage({ result: { method: 'test text extraction', text: Buffer.from(workerData.bytes).toString('utf8') } });
`);
after(() => fs.rmSync(attachmentHost, { recursive: true, force: true }));
try {
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename
  }).outputText, filename);
  Module._load = function (request, parent, isMain) {
    if (request === '../messages/assignment' && parent?.filename.endsWith('operations.ts')) {
      return { sendSessionMail: (ctx, args) => ctx.deliverMail(args) };
    }
    if (request === 'electron' && /(?:composerFiles|guiInput|transcriptMedia)\.ts$/.test(parent?.filename ?? '')) {
      return { app: { getAppPath: () => attachmentHost, getPath: () => attachmentHost } };
    }
    if (request === '../agentSession/drivers/pi/modes' && parent?.filename.endsWith('guiInput.ts')) {
      return { readPiMode: () => undefined };
    }
    if (request === '../agentSession/harnessPickerCatalog' && parent?.filename.endsWith('models.ts')) {
      return {
        readHarnessPickerCatalog: (ctx, params) => ctx.readModelCatalog(params),
        setPickerModelConfiguration: (ctx, params) => ctx.switchGuiModel(params)
      };
    }
    if (request === '../config' && /(?:composerFiles|guiInput|models)\.ts$/.test(parent?.filename ?? '')) {
      return { resolveLlmConfig: (cfg, choice) => {
        const provider = cfg.llm.providers[0];
        const model = provider.models.find(row => row.id === choice?.modelId) ?? provider.models[0];
        return { provider, model };
      } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ createMobileOperations } = require('../src/main/mobileRemote/operations.ts'));
  ({ MobileSchedulerGrants } = require('../src/main/mobileRemote/schedulerGrants.ts'));
  ({ persistEntry: persistGuiEntry } = require('../src/main/agentSession/host/base.ts'));
  ({ mobileSignalEndpoints } = require('../src/main/mobileRemote/endpoints.ts'));
  ({ isWebIpcAllowed } = require('../src/main/ipc/accessPolicy.ts'));
  ({ attachmentDir } = require('../src/main/attachments/service.ts'));
  ({ messagingTurnIdentity } = require('../src/main/messaging/sessionAuthority.ts'));
  ({ userDataStorage } = require('../src/main/runtimeKernel/storageRootResolver.ts'));
  ({ MOBILE_IMAGE_CHUNK_BYTES: imageChunkBytes, MOBILE_PROTOCOL_VERSION: mobileProtocolVersion } = require('../packages/mobile-protocol/index.ts'));
  ({ MobileFrameReader, packMobileFrames, parseMobileRequest } = require('../packages/mobile-protocol/wire.ts'));
} finally {
  Module._load = originalLoad;
  if (previousExtension) require.extensions['.ts'] = previousExtension;
  else delete require.extensions['.ts'];
}

const target = (kind, id) => ({ kind, id });
const agent = target('agent', 'b');
const guiWorker = target('worker', 'gui');
const ptyWorker = target('worker', 'pty');
const success = (result, type) => {
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.type, type);
  return result.data;
};
const failed = (result, code) => { assert.equal(result.ok, false); assert.equal(result.error.code, code); };

function fixtures() {
  const workspaces = [{ id: 'a', name: 'Home', avatar: '⚒️' }, { id: 'b', name: 'Office', avatar: 'file:///private/logo.jpg' }];
  const rows = [
    { id: 'gui', name: 'Review', type: 'terminal', runtime: 'pi', workspaceId: 'a', createdAt: 30, activity: { kind: 'blocked' }, boardReplyPreview: 'Need approval' },
    { id: 'pty', name: 'Build', type: 'terminal', runtime: 'claude-code', workspaceId: 'b', createdAt: 40 },
    { id: 'archive', name: 'Old build', type: 'terminal', runtime: 'claude-code', workspaceId: 'b', createdAt: 10, archived: true },
    { id: 'shell', name: 'Terminal', type: 'terminal', launchKind: 'shell', workspaceId: 'b', createdAt: 41 },
    { id: 'child', name: 'Subagent', type: 'terminal', parentSessionId: 'gui', workspaceId: 'a', createdAt: 30 },
    { id: 'hidden', name: 'Handoff', type: 'terminal', hidden: true, workspaceId: 'a', createdAt: 30 },
    { id: 'closed', name: 'Closed', type: 'terminal', workspaceId: 'closed-ws', createdAt: 30 },
    { id: 'unassigned', name: 'Legacy build', type: 'terminal', createdAt: 30 }
  ];
  const question = { questionId: 'question-1', status: 'pending', questions: [
    { id: 'color', question: 'Choose colors', multiSelect: true, options: [{ label: 'Blue' }, { label: 'Yellow' }] },
    { id: 'note', question: 'Tell me why', textInput: { multiline: true } }
  ] };
  const schedulerMessages = {
    a: [], b: [
      { id: 'm1', role: 'user', content: 'How was the rollout?', createdAt: 110 },
      { id: 'm2', role: 'assistant', content: 'The build passed. Deployment is ready.', createdAt: 120, finishedAt: 125 },
      { id: 'm3', role: 'assistant', content: '', createdAt: 140, userQuestion: question }
    ]
  };
  const approval = { approvalId: 'approval-1', toolName: 'Run check', reason: 'Verify the change', input: { target: 'test suite' }, nativeChoices: [
    { id: 'temporary', kind: 'allow_once', scope: 'once' },
    { id: 'reject', kind: 'reject_once', scope: 'once' },
    { id: 'permanent', kind: 'allow_always', scope: 'persistent' }
  ] };
  const guiMessages = [
    { id: 'private', role: 'user', host: true, ts: 100, parts: [{ kind: 'text', text: 'Private host note' }] },
    { id: 'assistant', role: 'assistant', ts: 101, parts: [{ kind: 'thinking', text: 'Private reasoning' }, { kind: 'text', text: 'Ready for review.' }], approval }
  ];
  const calls = [];
  const page = (items, before, n, exact) => {
    const index = exact ? items.findIndex(item => item.id === exact) : -1;
    const end = index >= 0 ? index + 1 : before ?? items.length;
    const start = Math.max(0, end - n);
    return { messages: items.slice(start, end), before: start, total: items.length, hasEarlier: start > 0 };
  };
  const gui = {
    entries: new Map([['gui', { activeApproval: approval, messages: guiMessages }]]),
    subagentApprovals: new Map(),
    getHistoryRange: (id, before, n, exact) => { assert.equal(id, 'gui'); return page(guiMessages, before, n, exact); },
    open: row => calls.push(['opened', row.id]),
    isBusy: () => false,
    getActiveTurnStartedAt: () => undefined,
    sendWorkbenchRemoteInput(id, args) {
      calls.push(['gui-msg', id, args]);
      const { userMessageId } = messagingTurnIdentity(args.requestId);
      if (!guiMessages.some(message => message.id === userMessageId)) {
        guiMessages.push({ id: userMessageId, role: 'user', ts: 160, parts: [{ kind: 'text', text: args.text }], images: args.images });
      }
      return { status: 'accepted', turnId: 'actual' };
    },
    respondApproval(id, approvalId, approved, reason, choiceId) {
      calls.push(['approval', id, approvalId, approved, reason, choiceId]);
      return true;
    }
  };
  const selectedSchedulerModels = new Map();
  const scheduler = {
    buckets: new Map(Object.entries(schedulerMessages).map(([id, display]) => [id, { display, schedulerSession: { sessionId: id } }])),
    ensureBucket(id) { return this.buckets.get(id); },
    files: new Map([['a', 'session-a'], ['b', 'session-b']]),
    getHistoryRange: (id, before, n, exact) => page(schedulerMessages[id], before, n, exact),
    getHumanWait: id => id === 'b' && question.status === 'pending' ? { questionId: question.questionId, since: 140 } : null,
    isBusy: () => false,
    queuedConversationCount: id => schedulerMessages[id].filter(message => message.queued && !message.host).length,
    backgroundTurn: () => undefined,
    currentAssistantMessageId: () => null,
    getCurrentSessionFile(id) { return this.files.get(id); },
    schedulerModelFor: id => selectedSchedulerModels.get(id),
    checkSendImages: () => ({ ok: true }),
    async setPickerConfiguration(id, model, options) {
      calls.push(['scheduler-model', id, model, options]);
      selectedSchedulerModels.set(id, model);
      return { ok: true, applied: 'immediate' };
    },
    async send(text, id, images, options) {
      await Promise.resolve();
      if (!options.beforeStart()) { options.onSkipped(); return; }
      const queued = this.isBusy(id);
      if (queued && options.requireIdle) { options.onSkipped(); return; }
      calls.push(['scheduler-msg', id, text, options, images]);
      schedulerMessages[id].push({ id: options.messageId, role: 'user', content: text, createdAt: 150, images, queued });
      options.onAccepted(queued);
    },
    respondUserQuestion(id, questionId, action, answers) {
      calls.push(['question', id, questionId, action, answers]);
      question.status = action === 'abort' ? 'aborted' : 'answered';
      question.answers = answers;
      return true;
    }
  };
  const configuredModels = [{ id: 'vision', name: 'Vision', multimodal: true }, { id: 'text', name: 'Text', multimodal: false }];
  const provider = { id: 'test-provider', name: 'Local test', api: 'openai-completions', apiKey: 'never-expose-this-key', models: configuredModels };
  const ctx = {
    config: { get: () => ({ activeWorkspaceId: 'a', closedWorkspaces: [{ id: 'closed-ws' }], llm: { providers: [provider] },
      attachmentProcessing: { maxFileMB: 2 } }) },
    workspaces: { list: () => workspaces },
    sessions: {
      list: () => rows.filter(row => !row.hidden && row.id !== 'closed'),
      get: id => rows.find(row => row.id === id),
      isChatRuntime: runtime => runtime === 'pi',
      autoNameFromInstruction: () => {},
      archivedTerminalHistory: () => 'Archived build log',
      select: () => assert.fail('Mobile visits must never select a desktop session')
    },
    schedulerStatus: { get: () => undefined },
    orchestrator: scheduler,
    agentSessions: gui,
    readModelCatalog(params) {
      const models = configuredModels.map(model => ({ providerId: provider.id, modelId: model.id, label: model.name, group: { id: provider.id, label: provider.name } }));
      const selectedModel = params.dispatch ? selectedSchedulerModels.get(params.dispatch.workspaceId) : rows[0].modelOverride;
      return { catalog: { models, selectedModel, defaultModel: models[0], canSetModel: true, state: 'ready', commitStamp: 'revision',
        harness: { runtimeId: 'pi' }, source: { cwd: '/private/user-data' } } };
    },
    async switchGuiModel(args) {
      calls.push(['gui-model', args]); rows[0].modelOverride = args.model;
      return { ok: true, applied: 'immediate' };
    },
    pty: { getBufferTail: () => '\u001b[32mBuild completed\u001b[0m' },
    deliverMail: async args => { calls.push(['mail', args]); return { stored: true }; }
  };
  const grants = new MobileSchedulerGrants('host');
  grants.register({ id: 'phone', secret: '1'.repeat(64) });
  const reconnect = () => {
    const operations = createMobileOperations(ctx);
    return (request, signal, files) => operations.dispatch(request, signal, files, grants.forDevice('phone'));
  };
  return { ctx, scheduler, schedulerMessages, guiMessages, workspaces, approval, calls, grants, reconnect, dispatch: reconnect() };
}

test('snapshots combine actual scheduler contacts with visible top-level board sessions', async () => {
  const { dispatch } = fixtures();
  const snapshot = success(await dispatch({ id: 'all', type: 'snapshot' }), 'snapshot');
  assert.deepEqual(snapshot.agents.map(c => [c.workspaceId, c.icon, c.phase]), [['a', '⚒️', 'idle'], ['b', undefined, 'needs_you']]);
  assert.equal(snapshot.agents[0].updatedAt, 0);
  assert.equal(snapshot.agents[0].hasMessages, false);
  assert.equal(snapshot.agents[1].hasMessages, true);
  assert.equal(snapshot.agents[1].preview, 'Choose colors', 'a live question must not repeat the prior deployment result');
  assert.deepEqual(snapshot.conversations.map(c => [c.target.id, c.phase, c.archived ?? false]), [
    ['gui', 'needs_you', false], ['pty', 'idle', false], ['archive', 'idle', true], ['unassigned', 'idle', false]
  ]);
  assert.equal(snapshot.conversations[0].preview, 'Need approval');
  assert.equal(snapshot.conversations[2].board.group, 'archived');
  assert.equal(snapshot.agents[1].board.state, 'question');
});

test('mobile snapshot sends the shared outcome and counts, never the delivery or the question payload', async () => {
  const { ctx, dispatch } = fixtures();
  const now = Date.now();
  const base = { ...ctx.sessions.get('gui'), activity: undefined, lifecycle: 'idle' };
  const queue = { workspaceId: 'a', queued: 3, starting: 1, since: now };
  ctx.sessions.boardQueues = () => [queue];
  const worker = { ...base, id: 'report', meta: { workerCompletionNotice: 'enabled' },
    phase: { value: 'done', source: 'model', ts: now },
    workerDelivery: { assignmentId: 'worker:report', origin: { requestId: 'private-id', inputId: 'in' },
      review: 'pending', deliveryRef: 'private-revision', requirementsRef: 'q', round: 1, revision: 3,
      checks: [{ status: 'fail', required: true, artifact: 'private-file' }] } };
  const question = { ...base, id: 'question', mobileActivity: { updatedAt: now, preview: 'private-stale' }, boardRequests: [
    { kind: 'question', id: 'private-question', prompt: 'private-text', desktopOnly: true, deadlineAt: now + 60_000 },
    { kind: 'approval', id: 'private-approval' }] };
  ctx.sessions.list = () => [worker, question, { ...base, id: 'reply', boardReply: { id: 'private-reply', finishedAt: now } },
    { ...base, id: 'archive', archived: true, acceptanceLog: [{ actor: 'human', decision: 'passed', at: now }] }];
  const snapshot = success(await dispatch({ type: 'snapshot', id: 'next' }), 'snapshot');
  assert.deepEqual(snapshot.conversations.map(c => [c.phase, c.board.group, c.board.state]), [
    ['working', 'working', 'blocked'], ['needs_you', 'needsYou', 'question'], ['idle', 'done', 'reply'], ['done', 'done', 'accepted']
  ]);
  assert.deepEqual(snapshot.agents.filter(agent => agent.boardQueue).map(agent => agent.boardQueue), [queue]);
  assert.equal(snapshot.conversations.some(c => c.boardQueue), false);
  assert.equal(snapshot.conversations[0].board.failed, 1);
  assert.equal(snapshot.conversations[1].board.desktopOnly, true);
  assert.equal(snapshot.conversations[1].board.pending, 2);
  assert.equal(snapshot.conversations[1].board.deadlineAt, now + 60_000);
  assert.ok(!JSON.stringify(snapshot).includes('private-'));
});

test('snapshot keeps the board phase and excludes recents by durable scheduler assignment, not current tracking', async () => {
  const { ctx, dispatch } = fixtures();
  const base = { ...ctx.sessions.get('gui'), activity: undefined, mobileActivity: { updatedAt: 101, preview: 'Visible reply' } };
  const wait = { value: 'needs_you', source: 'model', ts: 101 };
  ctx.sessions.list = () => [
    { ...base, id: 'delegated-waiting', orchestrated: true, meta: { workerCompletionNotice: 'enabled' }, phase: wait },
    { ...base, id: 'delegated-released', orchestrated: false, meta: { workerCompletionNotice: 'silent' },
      phase: { ...wait, value: 'done' } },
    { ...base, id: 'user-adopted', orchestrated: true, phase: wait },
    { ...base, id: 'subagent', parentSessionId: 'delegated-waiting', phase: wait },
  ];

  const snapshot = success(await dispatch({ id: 'assignment-recents', type: 'snapshot' }), 'snapshot');
  assert.deepEqual(snapshot.conversations.map(({ target, phase, hasMessages, excludeFromRecents }) =>
    [target.id, phase, hasMessages, excludeFromRecents]), [
    ['delegated-waiting', 'needs_you', true, true],
    ['delegated-released', 'idle', true, true],
    ['user-adopted', 'needs_you', true, undefined],
  ]);
});

test('scheduler summaries pair the latest user input and image-only result with their own text', async () => {
  const { dispatch, schedulerMessages } = fixtures();
  const now = Date.now();
  schedulerMessages.a.push(
    { id: 'old', role: 'assistant', content: 'Earlier success', createdAt: now - 20, finishedAt: now - 10 },
    { id: 'followup', role: 'user', content: 'Draw it.', createdAt: now - 5 },
  );
  const current = async () => success(await dispatch({ id: 'a-only', type: 'snapshot' }), 'snapshot').agents[0];
  assert.equal((await current()).preview, 'Draw it.');
  schedulerMessages.a.push({ id: 'image-only', role: 'assistant', content: '', images: [{}], createdAt: now, finishedAt: now });
  const image = await current();
  assert.equal(image.board.state, 'reply');
  assert.match(image.preview, /^(图片|Image)$/);
  const q = schedulerMessages.b.at(-1).userQuestion;
  q.localOnly = true;
  q.questions[0].question = 'private prompt';
  const restricted = success(await dispatch({ id: 'restricted', type: 'snapshot' }), 'snapshot').agents[1];
  assert.equal(restricted.board.desktopOnly, true);
  assert.equal(restricted.preview, undefined);
});

test('scheduler activity and tool output alone do not mark an untouched contact as a recent conversation', async () => {
  const { dispatch, scheduler, schedulerMessages } = fixtures();
  scheduler.isBusy = id => id === 'a';
  schedulerMessages.a.push(
    { id: 'host', role: 'user', host: true, content: 'Host-owned status', createdAt: 120 },
    { id: 'local', role: 'assistant', local: true, content: 'Local status', createdAt: 130 },
    { id: 'command', role: 'assistant', content: '', thinking: 'Internal only', createdAt: 140 },
  );
  const before = success(await dispatch({ id: 'before', type: 'snapshot' }), 'snapshot');
  assert.equal(before.agents[0].phase, 'working');
  assert.equal(before.agents[0].hasMessages, false);
  assert.equal(before.agents[0].preview, undefined);

  schedulerMessages.a.push({ id: 'image', role: 'user', content: '', images: [{}], createdAt: 150 });
  const after = success(await dispatch({ id: 'after', type: 'snapshot' }), 'snapshot');
  assert.equal(after.agents[0].hasMessages, true);
  assert.equal(after.agents[0].updatedAt, 150);
});

function guiRecentFixture() {
  const { ctx, dispatch, guiMessages } = fixtures();
  const row = ctx.sessions.get('gui');
  const entry = { sessionId: 'gui', runtimeId: 'pi', messages: guiMessages };
  ctx.agentSessions.entries.set('gui', entry);
  ctx.sessions.setBoardReplyPreview = (id, preview, mobileActivity) => {
    assert.equal(id, 'gui');
    if (preview) row.boardReplyPreview = preview;
    else delete row.boardReplyPreview;
    if (mobileActivity !== undefined) row.mobileActivity = mobileActivity;
  };
  function persist(...messages) {
    guiMessages.push(...messages);
    persistGuiEntry({ ctx, store: { save() {} } }, entry, messages);
  }
  async function recent() {
    const normalRead = ctx.agentSessions.getHistoryRange;
    ctx.agentSessions.getHistoryRange = () => assert.fail('snapshot must use the saved Worker activity');
    try {
      const snapshot = success(await dispatch({ id: 'gui-recents', type: 'snapshot' }), 'snapshot');
      return snapshot.conversations.find(item => item.target.id === 'gui');
    } finally { ctx.agentSessions.getHistoryRange = normalRead; }
  }
  guiMessages.length = 0;
  return { row, dispatch, persist, recent };
}

test('a local-only question stays out of cached activity and board previews', async () => {
  const { row, persist, recent } = guiRecentFixture();
  const question = { questionId: 'local-only', localOnly: true, status: 'pending', questions: [{ id: 'device', question: 'private prompt' }] };
  row.boardRequests = [{ id: question.questionId, kind: 'question', desktopOnly: true }];
  persist({ id: 'q', role: 'assistant', ts: 123, parts: [], userQuestion: question });
  assert.doesNotMatch(row.mobileActivity.preview, /private prompt/);
  assert.equal((await recent()).preview, undefined);
});

test('GUI recents show a no-prose question after a prior answer even with unchanged usage metadata', async () => {
  const { row, dispatch, persist, recent } = guiRecentFixture();
  row.lastUsedAt = 100;
  persist({ id: 'reply', role: 'assistant', ts: 100, parts: [{ kind: 'text', text: 'Earlier answer.' }] });
  const dismissed = await recent();
  assert.equal(dismissed.updatedAt, 100);
  assert.equal(dismissed.preview, 'Earlier answer.');
  const question = { questionId: 'version-question', status: 'pending', questions: [{ id: 'version', question: 'Which version?' }] };
  const clarification = { id: 'clarification', role: 'assistant', ts: 102, parts: [], userQuestion: question };
  persist(clarification);
  const visible = await recent();
  assert.equal(visible.hasMessages, true);
  assert.ok(visible.updatedAt > dismissed.updatedAt, 'an existing recent dismissal must not hide the new question');
  assert.match(visible.preview, /Which version\?/);
  assert.equal(row.boardReplyPreview, 'Earlier answer.', 'desktop board remains a prose preview');
  const thread = success(await dispatch({ id: 'gui-question-thread', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(thread.updatedAt, visible.updatedAt);
  assert.equal(thread.preview, visible.preview);
  assert.equal(thread.messages.at(-1).question.id, question.questionId);
  clarification.finishedAt = 200;
  persist();
  assert.deepEqual(await recent(), visible, 'settling an unchanged turn must not revive a dismissal');
});

test('GUI recents distinguish a newly inserted question from its identical preceding prose', async () => {
  const { persist, recent } = guiRecentFixture();
  const reply = { id: 'question-preface', role: 'assistant', ts: 100, parts: [{ kind: 'text', text: 'Which version?' }] };
  persist(reply);
  const before = await recent();
  reply.userQuestion = { questionId: 'version', status: 'pending', questions: [{ id: 'version', question: 'Which version?' }] };
  persist();
  const after = await recent();
  assert.equal(after.updatedAt, before.updatedAt);
  assert.notEqual(after.preview, before.preview);
  assert.match(after.preview, /Which version\?/);
});

test('GUI recents show prose after an answered question in the same assistant message', async () => {
  const { persist, recent } = guiRecentFixture();
  const reply = { id: 'continued-answer', role: 'assistant', ts: 100, parts: [{ kind: 'text', text: 'Earlier prose.' }],
    userQuestion: { questionId: 'version', status: 'pending', anchorPartIndex: 1, questions: [{ id: 'version', question: 'Which version?' }] } };
  persist(reply);
  const pending = await recent();
  assert.match(pending.preview, /Which version\?/);
  reply.userQuestion.status = 'answered';
  persist();
  assert.deepEqual(await recent(), pending, 'answering the question alone leaves the preview unchanged');
  reply.parts.push({ kind: 'text', text: 'Version validated.' });
  persist();
  const continued = await recent();
  assert.equal(continued.preview, 'Version validated.');
  assert.equal(continued.updatedAt, pending.updatedAt);
});

test('the first cold thread header uses a newly recovered result even when activity was already cached', async () => {
  const { ctx, dispatch, guiMessages } = fixtures();
  const now = Date.now();
  const row = ctx.sessions.get('gui');
  row.activity = undefined;
  row.mobileActivity = { updatedAt: now - 4, preview: 'Visible reply.' };
  guiMessages.splice(0, guiMessages.length, { id: 'reply', role: 'assistant', ts: now - 4, finishedAt: now,
    parts: [{ kind: 'text', text: row.mobileActivity.preview }] });
  const get = ctx.sessions.get;
  ctx.sessions.get = id => ({ ...get(id) }); // SessionsService.get returns a projection, not the mutable row.
  ctx.agentSessions.entries.delete(row.id);
  const read = ctx.agentSessions.getHistoryRange;
  ctx.agentSessions.getHistoryRange = (...args) => {
    const page = read(...args);
    row.boardReply = { id: 'reply', finishedAt: now }; // Cold tail recovery happens during the read.
    return page;
  };
  const thread = success(await dispatch({ id: 'cold', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(thread.board.state, 'reply');
  const fresh = success(await dispatch({ id: 'refreshed', type: 'snapshot' }), 'snapshot');
  assert.deepEqual(thread.board, fresh.conversations[0].board);
});

test('GUI recents distinguish empty or hidden activity from a first image-only reply', async () => {
  const { row, dispatch, persist, recent } = guiRecentFixture();
  persist({ id: 'hidden-mail', role: 'user', host: true, ts: 100, parts: [{ kind: 'text', text: 'Hidden host content' }] },
    { id: 'reasoning', role: 'assistant', ts: 101, parts: [{ kind: 'thinking', text: 'Hidden reasoning' }] });
  assert.equal((await recent()).hasMessages, false);
  const images = [{ id: 'worker-image', name: 'diagram.png', data: 'iVBORw0KGgo=', mimeType: 'image/png' }];
  persist({ id: 'rendered-diagram', role: 'assistant', ts: 102, images, parts: [] });
  const visible = await recent();
  assert.equal(visible.hasMessages, true);
  assert.equal(visible.updatedAt, 102);
  assert.ok(visible.preview);
  assert.doesNotMatch(visible.preview, /iVBORw0KGgo/);
  assert.equal(row.boardReplyPreview, undefined);
  const thread = success(await dispatch({ id: 'gui-image-thread', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(thread.messages.at(-1).id, 'rendered-diagram');
  assert.equal(thread.messages.at(-1).images.length, 1);
});

test('GUI recents accept the first user message and approvals without exposing host prompts', async () => {
  const { persist, recent } = guiRecentFixture();
  persist({ id: 'user-message', role: 'user', ts: 100, parts: [{ kind: 'text', text: 'First user message.' }] });
  const user = await recent();
  assert.equal(user.hasMessages, true);
  assert.equal(user.preview, 'First user message.');
  persist({ id: 'host-approval', role: 'assistant', host: true, ts: 101, parts: [{ kind: 'text', text: 'Internal host prompt' }],
    approval: { approvalId: 'approval-1', toolName: 'Run check' } });
  const approval = await recent();
  assert.equal(approval.hasMessages, true);
  assert.equal(approval.updatedAt, 101);
  assert.match(approval.preview, /Run check/);
  assert.doesNotMatch(approval.preview, /Internal host prompt/);
});

test('snapshot and thread keep desktop workspace icons and summarize inline images by alt text', async () => {
  const { dispatch, workspaces, schedulerMessages } = fixtures();
  workspaces[0].avatar = 'builtin-workspace:design';
  workspaces[1].avatar = 'builtin-workspace:retired-category';
  schedulerMessages.b.push({ id: 'rich-preview', role: 'assistant', createdAt: 155, content: '', parts: [
    { kind: 'text', text: `已生成图表。\n\n![布局截图](data:image/png;base64,${'ABCD'.repeat(500)})` }
  ] });
  const snapshot = success(await dispatch({ id: 'workspace-icons', type: 'snapshot' }), 'snapshot');
  assert.deepEqual(snapshot.agents.map(item => [item.workspaceId, item.icon]), [
    ['a', 'builtin-workspace:design'], ['b', 'builtin-workspace:development']
  ]);
  assert.equal(snapshot.agents[1].preview, '布局截图');
  const thread = success(await dispatch({ id: 'legacy-icon-thread', type: 'thread', target: agent }), 'thread');
  assert.equal(thread.icon, snapshot.agents[1].icon);
  assert.equal(thread.preview, snapshot.agents[1].preview);
});

test('paging and worker details expose plain user-facing history without activating desktop state', async () => {
  const { dispatch, schedulerMessages, calls } = fixtures();
  const threadTarget = target('agent', 'a');
  const messages = Array.from({ length: 31 }, (_, i) => ({ id: `msg${i}`, role: 'user', content: `message ${i}`, createdAt: i }));
  schedulerMessages.a = messages;
  const tail = success(await dispatch({ id: 'tail', type: 'thread', target: threadTarget }), 'thread');
  assert.match(tail.revision, /^[a-f0-9]{64}$/);
  assert.equal(tail.olderThan, 7);
  assert.equal(tail.messages[0].text, 'message 7');
  const repeat = success(await dispatch({ id: 'repeat', type: 'thread', target: threadTarget, revision: tail.revision }), 'threadUnchanged');
  assert.deepEqual(repeat, { type: 'threadUnchanged', revision: tail.revision });
  const oldPhone = success(await dispatch({ id: 'old-phone', type: 'thread', target: threadTarget }), 'thread');
  assert.deepEqual(oldPhone, tail);
  const early = success(await dispatch({ id: 'earlier', type: 'thread', target: threadTarget, before: tail.olderThan }), 'thread');
  assert.equal(early.messages.length, 7);
  assert.equal(early.olderThan, undefined);
  assert.equal(early.revision, undefined);
  assert.equal(early.preview, tail.preview);
  messages.unshift({ id: 'new-earlier', role: 'user', content: 'Older content', createdAt: 0 });
  const changedCursor = success(await dispatch({ id: 'cursor-changed', type: 'thread', target: threadTarget, revision: tail.revision }), 'thread');
  assert.deepEqual(changedCursor.messages, tail.messages);
  assert.equal(changedCursor.olderThan, 8);
  assert.notEqual(changedCursor.revision, tail.revision);
  const gui = success(await dispatch({ id: 'gui', type: 'thread', target: guiWorker }), 'thread');
  assert.deepEqual(gui.messages.map(m => m.text), ['Ready for review.']);
  assert.equal(gui.messages[0].approval.canApprove, true);
  const terminal = success(await dispatch({ id: 'pty', type: 'thread', target: ptyWorker }), 'thread');
  assert.equal(terminal.messages[0].text, 'Build completed');
  const archived = success(await dispatch({ id: 'archive', type: 'thread', target: target('worker', 'archive') }), 'thread');
  assert.equal(archived.canSend, false);
  assert.equal(archived.messages[0].text, 'Archived build log');
  for (const id of ['hidden', 'child', 'shell', 'closed']) failed(await dispatch({ id, type: 'thread', target: target('worker', id) }), 'not_found');
  assert.deepEqual(calls, []);
});

test('thread revisions are accepted only on unpaged reads and require a valid digest', () => {
  const simple = { id: 'thread', type: 'thread', target: agent };
  const revision = 'a1'.repeat(32);
  assert.deepEqual(parseMobileRequest({ ...simple, revision }), { ...simple, revision });
  assert.deepEqual(parseMobileRequest({ ...simple, before: 24 }), { ...simple, before: 24 });
  for (const bad of [{ revision, before: 24 }, { revision: revision.toUpperCase() }, { revision: revision.slice(1) },
    { revision: null }, { before: -1 }, { before: 0.5 }]) {
    assert.equal(parseMobileRequest({ ...simple, ...bad }), null);
  }
});

test('scheduler history projects a pending approval but omits its result and older approval cards', async () => {
  const { dispatch, schedulerMessages } = fixtures();
  const assistant = schedulerMessages.b[1];
  const approval = { questionId: 'permission', approval: true, localOnly: true, status: 'pending',
    questions: [{ id: 'scheduler-permission', question: 'Harness permission', detail: 'Local only', options: [{ label: 'Allow' }] }] };
  assistant.userQuestion = approval;
  assistant.interactionHistory = [
    { kind: 'question', card: { ...approval, questionId: 'previous-permission', status: 'answered' } },
    { kind: 'question', card: { questionId: 'ordinary', status: 'answered', questions: [{ id: 'q', question: 'Choose' }],
      answers: [{ id: 'q', selected: [], custom: 'Answer' }] } }
  ];
  const read = async () => success(await dispatch({ id: 'permissions', type: 'thread', target: agent }), 'thread')
    .messages.find(message => message.id === assistant.id);
  assert.equal((await read()).question.status, 'pending');
  assistant.userQuestion = { ...approval, status: 'answered', answers: [{ id: 'scheduler-permission', selected: ['Allow'] }] };
  const settled = await read();
  assert.equal(settled.question, undefined);
  assert.deepEqual(settled.parts.filter(part => part.kind === 'question').map(part => part.question.id), ['ordinary']);
  assert.equal(settled.text, assistant.content);
});

test('latest thread revisions change with projected content, media, questions, and composer or busy state', async () => {
  const { ctx, scheduler, schedulerMessages, dispatch } = fixtures();
  const assistant = schedulerMessages.b[1];
  const user = schedulerMessages.b[0];
  const read = revision => dispatch({ id: 'read', type: 'thread', target: agent, revision });
  let thread = success(await read(), 'thread');
  const initialIds = thread.messages.map(message => message.id);
  const refresh = async () => {
    const next = success(await read(thread.revision), 'thread');
    assert.match(next.revision, /^[a-f0-9]{64}$/);
    assert.notEqual(next.revision, thread.revision);
    assert.deepEqual(next.messages.map(message => message.id), initialIds);
    thread = next;
    return thread;
  };

  assistant.content = '现场增量正文。'.repeat(900);
  assert.match((await refresh()).messages[1].text, /^现场增量正文。/);
  const unchanged = success(await read(thread.revision), 'threadUnchanged');
  assert.ok(Buffer.byteLength(JSON.stringify(unchanged)) < 120);
  assert.ok(Buffer.byteLength(JSON.stringify(thread)) > 10_000);

  user.content += '\n\n[Attachment metadata]\n' + JSON.stringify({
    name: 'notes.txt', processing: 'text', sourcePath: `/fixture/conversation-attachments/${'a'.repeat(20)}/${'b'.repeat(12)}-notes.txt`
  });
  assert.deepEqual((await refresh()).messages[0].attachments, ['notes.txt']);
  const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
  const inline = Buffer.concat([pngSignature, Buffer.from('first')]).toString('base64');
  const changedInline = Buffer.concat([pngSignature, Buffer.from('other')]).toString('base64');
  assistant.content += `\n\n![Chart](data:image/png;base64,${inline})`;
  const firstImage = (await refresh()).messages[1].images[0].id;
  assistant.content = assistant.content.replace(inline, changedInline);
  assert.notEqual((await refresh()).messages[1].images[0].id, firstImage);

  success(await dispatch({ id: 'answer', type: 'answer', target: agent, questionId: 'question-1',
    answers: [{ id: 'color', selected: ['Blue'] }, { id: 'note', selected: [], custom: 'Ready' }] }), 'receipt');
  assert.equal((await refresh()).messages[2].question.status, 'answered');
  scheduler.isBusy = () => true;
  assert.equal((await refresh()).phase, 'working');
  const selected = thread.composer.models.find(model => model.label === 'Text');
  success(await dispatch({ id: 'set-model', type: 'setModel', target: agent, modelId: selected.id }), 'receipt');
  assert.equal((await refresh()).composer.modelId, selected.id);
  ctx.workspaces.list = () => [];
  failed(await read(thread.revision), 'not_found');
});

test('live turn revisions use the desktop round, wait and background signals instead of board phase', async () => {
  const { ctx, scheduler, dispatch } = fixtures();
  const gui = ctx.agentSessions;
  const guiRead = async revision => success(await dispatch({ id: 'live-gui', type: 'thread', target: guiWorker, revision }), 'thread');
  const idle = await guiRead();
  assert.equal(idle.phase, 'needs_you');
  assert.equal(idle.turnState, 'idle');

  gui.getActiveTurnStartedAt = () => 200;
  const waiting = await guiRead(idle.revision);
  assert.equal(waiting.turnState, 'waiting');
  gui.entries.get('gui').activeApproval = null;
  const processing = await guiRead(waiting.revision);
  assert.equal(processing.turnState, 'processing');
  gui.getActiveTurnStartedAt = () => undefined;
  assert.equal((await guiRead(processing.revision)).turnState, 'idle');

  const agentRead = async revision => success(await dispatch({ id: 'live-agent', type: 'thread', target: agent, revision }), 'thread');
  assert.equal((await agentRead()).turnState, 'waiting');
  scheduler.getHumanWait = () => null;
  scheduler.isBusy = () => true;
  const occupied = await agentRead();
  assert.equal(occupied.phase, 'working');
  assert.equal(occupied.turnState, 'idle');
  scheduler.currentAssistantMessageId = () => 'active-assistant';
  const active = await agentRead(occupied.revision);
  assert.equal(active.turnState, 'processing');
  scheduler.backgroundTurn = () => ({ id: 'active-assistant' });
  assert.equal((await agentRead(active.revision)).turnState, 'background');
  for (const payload of [
    success(await dispatch({ id: 'old', type: 'thread', target: guiWorker, before: 1 }), 'thread'),
    success(await dispatch({ id: 'terminal', type: 'thread', target: ptyWorker }), 'thread'),
  ]) assert.equal('turnState' in payload, false);
});

test('a legacy phone can send and read the existing v1 message and notice fields on a new desktop', async () => {
  const { guiMessages, dispatch, scheduler } = fixtures();
  const legacyInput = '旧手机版发送的正文';
  assert.equal(mobileProtocolVersion, 1);
  async function request(action) {
    const parsed = parseMobileRequest(action);
    assert.ok(parsed);
    const response = { id: parsed.id, ...await dispatch(parsed) };
    const reader = new MobileFrameReader();
    const frames = packMobileFrames(response);
    const decoded = frames.map(frame => reader.read(frame)).at(-1);
    assert.equal(decoded.kind, 'complete');
    assert.equal(decoded.value.id, action.id);
    return decoded.value;
  }
  assert.deepEqual(await request({ id: 'legacy-send', type: 'send', target: guiWorker, text: legacyInput }),
    { id: 'legacy-send', ok: true, data: { type: 'receipt' } });
  scheduler.isBusy = () => true;
  for (const [queuedTarget, id] of [[agent, 'legacy-scheduler-send'], [ptyWorker, 'legacy-mail-send']]) {
    assert.deepEqual(await request({ id, type: 'send', target: queuedTarget, text: legacyInput }),
      { id, ok: true, data: { type: 'receipt', queued: true } });
  }
  const queuedPage = success(await request({ id: 'legacy-scheduler-read', type: 'thread', target: agent }), 'thread');
  assert.equal(Object.keys(queuedPage).at(-1), 'queuedCount');
  assert.equal(queuedPage.queuedCount, 1);
  assert.ok(queuedPage.messages.some(message => message.text === legacyInput));
  guiMessages.push({ id: 'legacy-stopped', role: 'assistant', ts: 210, parts: [], aborted: true });

  // Old callers request a latest page and consume its previous envelope and message fields.
  const payload = success(await request({ id: 'legacy-read', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(payload.turnState, 'idle');
  const { target, title, phase, canSend, messages } = payload;
  assert.deepEqual({ target, title, phase, canSend }, { target: guiWorker, title: 'Review', phase: 'needs_you', canSend: true });
  assert.ok(messages.some(({ role, text }) => role === 'user' && text === legacyInput));
  const { role, text, parts } = messages.find(message => message.id === 'legacy-stopped');
  const notice = parts.find(part => part.kind === 'notice');
  assert.equal(notice.outcome, 'stopped');
  assert.deepEqual({ role, text, notice: { kind: notice.kind, tone: notice.tone, text: notice.text } },
    { role: 'assistant', text: '已停止', notice: { kind: 'notice', tone: 'info', text: '已停止' } });
});

test('turn errors and manual stops survive large hidden activity and preserve ordinary messages', async () => {
  const { guiMessages, dispatch } = fixtures();
  const assistant = guiMessages.at(-1);
  const body = '已完成此前的检查。';
  const user = '检查构建结果。';
  guiMessages.splice(-1, 0, { id: 'normal-user', role: 'user', ts: 100, parts: [{ kind: 'text', text: user }] });
  assistant.parts = [
    { kind: 'text', text: body },
    ...Array.from({ length: 48 }, (_, index) => ({ kind: 'thinking', text: (`segment ${index} `).repeat(650) }))
  ];
  assistant.aborted = true;
  const read = async () => {
    const { messages, turnState } = success(await dispatch({ id: 'terminal-notice', type: 'thread', target: guiWorker }), 'thread');
    assert.equal(turnState, 'idle');
    assert.equal(messages.find(message => message.id === 'normal-user')?.text, user);
    const parts = messages.find(message => message.id === assistant.id).parts;
    assert.deepEqual(parts.filter(part => part.kind === 'text'), [{ kind: 'text', text: body }]);
    assert.ok(JSON.stringify(parts).length <= 96 * 1024 + 512);
    return parts;
  };
  assert.ok((await read()).some(part => part.kind === 'notice' && part.outcome === 'stopped'));
  assistant.aborted = false;
  assistant.error = 'The model request failed.';
  assert.ok((await read()).some(part => part.kind === 'notice' && part.tone === 'error' && part.text === assistant.error));
});

test('transcript limits retain one redacted failure and one stop with the truncation notice', async t => {
  const envKey = 'MUSTER_MOBILE_TEST_OUTCOME_SECRET';
  const previous = process.env[envKey];
  const secret = 'synthetic-mobile-transcript-outcome-credential';
  process.env[envKey] = secret;
  t.after(() => {
    if (previous === undefined) delete process.env[envKey];
    else process.env[envKey] = previous;
  });
  const { guiMessages, dispatch } = fixtures();
  const assistant = guiMessages.at(-1);
  const body = '保留的回复正文。';
  assistant.error = `Model failed: ${secret} ${'trace '.repeat(300)}`;
  assistant.aborted = true;

  for (const reasoning of [
    Array.from({ length: 48 }, () => 'Large reasoning segment '.repeat(300)),
    Array.from({ length: 100 }, () => 'Short reasoning segment'),
  ]) {
    assistant.parts = [{ kind: 'text', text: body },
      ...reasoning.map(text => ({ kind: 'thinking', text }))];
    const { messages } = success(await dispatch({ id: 'outcome-limits', type: 'thread', target: guiWorker }), 'thread');
    const message = messages.find(row => row.id === assistant.id);
    const parts = message.parts;
    assert.ok(message.text.startsWith(body), 'the v1 text fallback retains the reply');
    assert.deepEqual(parts.filter(part => part.kind === 'text'), [{ kind: 'text', text: body }]);
    const failure = parts.filter(part => part.kind === 'notice' && part.tone === 'error');
    const stopped = parts.filter(part => part.kind === 'notice' && part.outcome === 'stopped');
    assert.equal(failure.length, 1, 'one failure notice');
    assert.equal(stopped.length, 1, 'one stop notice');
    assert.ok(!JSON.stringify(message).includes(secret), 'the error never exposes the synthetic diagnostic credential');
    assert.match(failure[0].text, /^Model failed: \[REDACTED\]/);
    assert.equal(failure[0].text.slice(-1), '…');
    assert.equal(failure[0].text.slice(0, -1).length, 1_000, 'the error retains at most 1,000 content characters');
    const truncated = parts.filter(part => part.kind === 'notice' && part.tone === 'info' && !part.outcome);
    assert.equal(truncated.length, 1, 'one transcript truncation notice');
    assert.match(truncated[0].text, /部分会话内容可在桌面工作台查看。|Open the desktop workbench to view the rest of this message\./);
    assert.ok(JSON.stringify(parts).length <= 96 * 1024 + 512);
    if (reasoning.length > 96) {
      assert.equal(parts.filter(part => part.kind === 'text' || part.kind === 'thinking').length, 96, 'the ordinary segment limit');
    }
  }
});

test('transcript budget reserves room for long failure and stop notices', async () => {
  const { guiMessages, dispatch } = fixtures();
  const assistant = guiMessages.at(-1);
  assistant.approval = undefined;
  assistant.error = `Model failed: ${'diagnostic '.repeat(110)}`;
  assistant.aborted = true;
  // The last segment fits without the outcome reservation, but its inclusion
  // together with the clipped failure and stop would exceed the allowed budget.
  assistant.parts = [
    { kind: 'text', text: 'Reply.' },
    ...Array.from({ length: 16 }, () => ({ kind: 'thinking', text: 'x'.repeat(6_000) })),
    { kind: 'thinking', text: 'y'.repeat(1_700) }
  ];

  const { messages } = success(await dispatch({ id: 'outcome-budget', type: 'thread', target: guiWorker }), 'thread');
  const parts = messages.find(row => row.id === assistant.id).parts;
  const size = JSON.stringify(parts).length;
  assert.ok(size <= 96 * 1024 + 512, `transcript with outcomes exceeds the budget: ${size}`);
  assert.equal(parts.filter(part => part.kind === 'thinking').length, 16, 'the final segment yields to the reserved outcomes');
  assert.equal(parts.filter(part => part.kind === 'notice' && part.tone === 'error').length, 1);
  assert.equal(parts.filter(part => part.kind === 'notice' && part.outcome === 'stopped').length, 1);
  assert.equal(parts.filter(part => part.kind === 'notice' && part.tone === 'info' && !part.outcome).length, 1);
});

test('the latest page rechecks Worker visibility after the async catalog read', async () => {
  const { ctx, dispatch } = fixtures();
  let finishCatalog;
  const pendingCatalog = new Promise(resolve => { finishCatalog = resolve; });
  const originalCatalog = ctx.readModelCatalog;
  ctx.readModelCatalog = async params => {
    await pendingCatalog;
    return originalCatalog(params);
  };
  const pending = dispatch({ id: 'live-read', type: 'thread', target: guiWorker });
  const visibleBefore = ctx.sessions.get;
  ctx.sessions.get = id => id === guiWorker.id ? { ...visibleBefore(id), hidden: true } : visibleBefore(id);
  finishCatalog();
  failed(await pending, 'not_found');
});

test('rich history keeps the desktop part order and shows previous answers without stale approval actions', async () => {
  const { ctx, dispatch, guiMessages, schedulerMessages } = fixtures();
  const workerReply = guiMessages[1];
  const markdown = '| 项目 | 状态 |\n|---|---|\n| A | 完成 |\n\n```mermaid\nflowchart LR\n  A --> B\n```';
  workerReply.parts = [
    { kind: 'text', text: markdown },
    { kind: 'tool', tool: { id: 'call', name: 'Edit', status: 'ok', input: { file: 'README.md' },
      output: 'Applied', patch: '-before\n+after', durationMs: 80 } },
    { kind: 'thinking', text: 'Consider the options' },
    { kind: 'text', text: 'Done.' }
  ];
  workerReply.approval = { ...workerReply.approval, anchorPartIndex: 1 };
  workerReply.userQuestion = { questionId: 'reviewed', status: 'answered', anchorPartIndex: 2,
    questions: [{ id: 'review', header: 'Review', question: 'Ready?', options: [{ label: 'Yes', description: 'Proceed now' }],
      intent: { kind: 'plan-review', approve: 'Yes' } }], answers: [{ id: 'review', selected: ['Yes'] }] };
  workerReply.plan = { status: 'done', markdown: '## Plan', steps: [{ step: 1, text: 'Edit README', completed: true }] };
  workerReply.turnChanges = { state: 'ready', files: [{ path: 'README.md', kind: 'modified', added: 1, removed: 1 }] };
  ctx.agentSessions.entries.get('gui').activeApproval = undefined;
  const result = success(await dispatch({ id: 'rich-thread', type: 'thread', target: guiWorker }), 'thread');
  const [message] = result.messages;
  assert.equal(message.text, markdown + 'Done.');
  assert.deepEqual(message.parts.map(part => part.kind), ['text', 'approval', 'tool', 'question', 'thinking', 'text', 'plan', 'changes']);
  assert.deepEqual(message.parts[1].approval, message.approval);
  assert.equal(message.approval.state, 'resolved');
  assert.equal(message.approval.canApprove, false);
  assert.equal(message.approval.canDeny, false);
  assert.equal(message.parts[2].patch, '-before\n+after');
  assert.equal(message.parts[2].durationMs, 80);
  assert.deepEqual(message.parts[3].question.answers, [{ id: 'review', selected: ['Yes'] }]);
  assert.equal(message.parts[3].question.items[0].header, 'Review');
  assert.deepEqual(message.parts[3].question.items[0].intent, { kind: 'plan-review', approve: 'Yes' });
  assert.deepEqual(message.parts[7].files, workerReply.turnChanges.files);

  // Old scheduler rows can have tool and summary fields without interleaved parts.
  schedulerMessages.b.push({ id: 'archived-tools', role: 'assistant', content: '', createdAt: 200,
    archiveSummary: 'Archived summary', archivedTools: [{ id: 'old-tool', name: 'Read', status: 'ok' }] });
  const scheduler = success(await dispatch({ id: 'archive-summary', type: 'thread', target: agent }), 'thread');
  assert.deepEqual(scheduler.messages.at(-1).parts.map(part => part.kind), ['tool', 'text']);
  assert.equal(scheduler.messages.at(-1).parts[1].text, 'Archived summary');
});

test('mobile approval and tool diagnostics use host credential redaction', async (t) => {
  const name = 'MUSTER_MOBILE_TEST_DIAGNOSTIC_SECRET';
  const previous = process.env[name];
  const secret = 'synthetic-mobile-surfaces-credential';
  process.env[name] = secret;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });

  const { approval, dispatch, guiMessages } = fixtures();
  approval.reason = `Review ${secret}`;
  guiMessages[1].parts.push({ kind: 'tool', tool: { id: 'diagnostic', name: 'Validate', status: 'ok', output: `Checked ${secret}` } });
  const thread = success(await dispatch({ id: 'redacted-diagnostics', type: 'thread', target: guiWorker }), 'thread');
  const reply = thread.messages[0];
  assert.match(reply.approval.detail, /Review \[REDACTED\]/);
  assert.equal(reply.approval.canApprove, false);
  assert.equal(reply.parts.find(part => part.kind === 'tool').output, 'Checked [REDACTED]');
  assert.ok(!JSON.stringify(thread).includes(secret));
});

const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0yoAAAAASUVORK5CYII=', 'base64');

test('images use bounded opaque requests tied to a specific visible message and revision', async () => {
  const { dispatch, schedulerMessages } = fixtures();
  const bytes = Buffer.concat([samplePng, Buffer.alloc(imageChunkBytes + 7 - samplePng.length)]);
  schedulerMessages.b.push({ id: 'photo', role: 'user', content: '', createdAt: 200,
    images: [{ id: 'camera', name: 'camera.png', data: bytes.toString('base64'), mimeType: 'image/png' }] });
  const message = success(await dispatch({ id: 'photo-thread', type: 'thread', target: agent }), 'thread').messages.at(-1);
  const [image] = message.images;
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.name, 'camera.png');
  assert.doesNotMatch(JSON.stringify(message), /iVBORw0K|base64/);
  const request = { id: 'photo-first', type: 'image', target: agent, messageId: message.id, imageId: image.id };
  assert.equal(parseMobileRequest({ ...request, offset: 3 }), null);
  assert.equal(parseMobileRequest({ ...request, imageId: '../camera.png' }), null);
  const first = success(await dispatch(parseMobileRequest(request)), 'image');
  const next = { ...request, id: 'photo-next', offset: imageChunkBytes, revision: first.revision };
  const second = success(await dispatch(parseMobileRequest(next)), 'image');
  assert.equal(first.offset, 0);
  assert.equal(second.offset, imageChunkBytes);
  assert.equal(second.size, bytes.length);
  assert.deepEqual(Buffer.concat([Buffer.from(first.data, 'base64'), Buffer.from(second.data, 'base64')]), bytes);
  failed(await dispatch({ ...next, revision: '0'.repeat(32) }), 'not_found');
  failed(await dispatch({ ...request, messageId: 'm2' }), 'not_found');
  failed(await dispatch({ ...request, target: target('agent', 'a') }), 'not_found');
  failed(await dispatch({ ...request, target: target('worker', 'hidden') }), 'not_found');

  schedulerMessages.b.push({ id: 'embedded-photo', role: 'assistant', createdAt: 210,
    content: `![Embedded](data:image/png;base64,${bytes.toString('base64')})\n\nAfter the image` });
  const embedded = success(await dispatch({ id: 'embedded-thread', type: 'thread', target: agent }), 'thread').messages.at(-1);
  const [embeddedImage] = embedded.images;
  assert.equal(embedded.parts[0].text, `![Embedded](${embeddedImage.source})\n\nAfter the image`);
  const embeddedChunk = success(await dispatch({ ...request, messageId: embedded.id, imageId: embeddedImage.id }), 'image');
  assert.equal(embeddedChunk.size, bytes.length);
  assert.equal(embeddedChunk.data, first.data);
});

test('local Markdown image references resolve inside the real workspace and leave code intact', async () => {
  const { dispatch, schedulerMessages, workspaces } = fixtures();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-mobile-image-scope-'));
  try {
    const workspace = path.join(directory, 'workspace');
    workspaces[1].path = workspace;
    fs.mkdirSync(path.join(workspace, '.muster'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'safe.png'), samplePng);
    fs.writeFileSync(path.join(workspace, '.muster', 'private.png'), samplePng);
    const outside = path.join(directory, 'outside.png');
    fs.writeFileSync(outside, samplePng);
    let escapedSource = '../outside.png';
    if (process.platform !== 'win32') {
      fs.symlinkSync(outside, path.join(workspace, 'escaped.png'));
      escapedSource = './escaped.png';
    }
    const markdown = [
      '![Show][demo]', '[demo]: ./safe.png "Sample title"', '![Private](.muster/private.png)', `![Escaped](${escapedSource})`,
      '![Remote](https://example.com/img.png)', '`![Code](./local.png)`'
    ].join('\n\n');
    schedulerMessages.b.push({ id: 'inline-photo', role: 'assistant', content: markdown, createdAt: 200 });
    const message = success(await dispatch({ id: 'inline-thread', type: 'thread', target: agent }), 'thread').messages.at(-1);
    const [inWorkspace, privateImage, escapedImage] = message.images;
    assert.equal(message.images.length, 3);
    assert.match(message.text, new RegExp(`muster-mobile-image:${inWorkspace.id}`));
    assert.ok(message.text.includes(`![Show](${inWorkspace.source} "Sample title")`));
    assert.doesNotMatch(message.text, /safe\.png|private\.png|escaped\.png|outside\.png/);
    assert.ok(message.text.includes('![Remote](https://example.com/img.png)'));
    assert.ok(message.text.includes('`![Code](./local.png)`'));
    const request = { id: 'inline-image', type: 'image', target: agent, messageId: message.id };
    const data = success(await dispatch({ ...request, imageId: inWorkspace.id }), 'image');
    assert.deepEqual(Buffer.from(data.data, 'base64'), samplePng);
    failed(await dispatch({ ...request, imageId: privateImage.id }), 'not_found');
    failed(await dispatch({ ...request, imageId: escapedImage.id }), 'not_found');
    const abort = new AbortController();
    abort.abort();
    assert.equal((await dispatch({ ...request, imageId: inWorkspace.id }, abort.signal)).ok, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('terminal capture data is served only for a host capture attached to that tool row', async () => {
  const { dispatch, schedulerMessages } = fixtures();
  const dir = userDataStorage(attachmentHost).resolve('app', 'terminal-captures');
  fs.mkdirSync(dir, { recursive: true });
  const capture = path.join(dir, 'capture-101-session.png');
  fs.writeFileSync(capture, samplePng);
  schedulerMessages.b.push({ id: 'terminal-capture', role: 'assistant', content: '', createdAt: 220,
    toolCalls: [{ id: 'capture-tool', name: 'terminal.capture', status: 'ok', arguments: '{}', previewPath: capture }] });
  const message = success(await dispatch({ id: 'image-tail', type: 'thread', target: agent }), 'thread').messages.at(-1);
  assert.doesNotMatch(JSON.stringify(message), /terminal-captures/);
  const request = { id: 'capture-load', type: 'image', target: agent, messageId: message.id, imageId: message.images[0].id };
  const data = success(await dispatch(request), 'image');
  assert.deepEqual(Buffer.from(data.data, 'base64'), samplePng);
  failed(await dispatch({ ...request, messageId: 'm2' }), 'not_found');
});

test('oversized history pages retain all older rows and large questions defer to desktop', async () => {
  const { dispatch, schedulerMessages } = fixtures();
  schedulerMessages.a = Array.from({ length: 31 }, (_, i) => ({
    id: `large${i}`, role: 'assistant', content: '\u0001'.repeat(12_000), createdAt: i
  }));
  schedulerMessages.a[30].userQuestion = {
    questionId: 'unrepresentable',
    status: 'pending',
    questions: [{ id: 'large', question: 'Choose', options: [{ label: 'x'.repeat(2049) }] }]
  };
  const ids = [];
  let before;
  do {
    const page = success(await dispatch({ id: String(before), type: 'thread', target: target('agent', 'a'), before }), 'thread');
    assert.ok(JSON.stringify(page).length < 530_000);
    if (before === undefined) {
      assert.equal(page.messages.at(-1).question, undefined);
      assert.match(page.messages.at(-1).text, /完整问题可在桌面工作台查看|Open the desktop workbench/);
    }
    ids.unshift(...page.messages.map(message => message.id));
    before = page.olderThan;
  } while (before !== undefined);
  assert.deepEqual(ids, schedulerMessages.a.map(message => message.id));
});

test('pairing advertises the bound network and is unavailable through web IPC', () => {
  const interfaces = ['100.64.0.7', '192.168.1.8', '8.8.4.4', '192.168.1.8'];
  assert.deepEqual(mobileSignalEndpoints('0.0.0.0', 7950, interfaces), [
    'http://100.64.0.7:7950/mobile/v1/connect',
    'http://192.168.1.8:7950/mobile/v1/connect',
    'http://127.0.0.1:7950/mobile/v1/connect'
  ]);
  assert.deepEqual(mobileSignalEndpoints('127.0.0.1', 80, interfaces), ['http://127.0.0.1/mobile/v1/connect']);
  assert.deepEqual(mobileSignalEndpoints('::1', 7950, interfaces), ['http://[::1]:7950/mobile/v1/connect']);
  assert.deepEqual(mobileSignalEndpoints('1.1.1.1', 7950, interfaces), []);
  for (const channel of ['mobileRemote:status', 'mobileRemote:createInvite', 'mobileRemote:cancelInvite', 'mobileRemote:revoke']) {
    assert.equal(isWebIpcAllowed(channel, []), false);
  }
});

test('only the native pairing can authorize scheduler tools after receipt, regardless of connection lifetime', async () => {
  const { ctx, grants, dispatch, calls, scheduler } = fixtures();
  const input = { id: 'one', type: 'send', target: agent, text: 'delegate' };
  const grant = grants.forDevice('phone');
  failed(await createMobileOperations(ctx).dispatch({ ...input, remoteScope: grant.remoteScope, grant }), 'denied');
  const disconnected = new AbortController();
  disconnected.abort();
  failed(await dispatch(input, disconnected.signal), 'denied');
  assert.equal(calls.length, 0);

  const transport = new AbortController();
  success(await dispatch(input, transport.signal), 'receipt');
  const turn = calls[0][3].workbenchRemote;
  assert.equal(turn.remoteScope, grant.remoteScope);
  assert.equal(turn.signal, grant.signal);
  assert.notEqual(turn.signal, transport.signal);
  transport.abort();
  assert.equal(turn.signal.aborted, false);
  assert.equal(!!grants.signalFor(turn.remoteScope), true);

  scheduler.send = async (_text, id, _images, options) => {
    scheduler.buckets.get(id).schedulerSession = { sessionId: 'another-branch' };
    assert.equal(options.beforeStart(), false);
    options.onSkipped();
  };
  failed(await dispatch({ ...input, id: 'two' }), 'not_found');
  grants.revoke('phone');
  assert.equal(turn.signal.aborted, true);
  assert.equal(!!grants.signalFor(turn.remoteScope), false);
  failed(await createMobileOperations(ctx).dispatch(input, undefined, [], grant), 'denied');
});

test('scheduler sends route by supplied workspace, queue status is explicit and a duplicate admits at most one turn', async () => {
  const { dispatch, scheduler, calls, reconnect, schedulerMessages } = fixtures();
  const send = { id: 'phone-a-send', type: 'send', target: agent, text: '/clear' };
  const [first, duplicate] = await Promise.all([dispatch(send), dispatch(send)]);
  assert.deepEqual(first, duplicate);
  assert.equal(success(first, 'receipt').queued, undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['scheduler-msg', 'b', '/clear']);
  assert.equal(calls[0][3].requireIdle, undefined);
  assert.ok(calls[0][3].workbenchRemote.assistantId);
  failed(await dispatch({ ...send, text: 'Changed content' }), 'bad_request');
  // A recreated operation registry simulates a reconnect or restart with durable scheduler history.
  success(await reconnect()(send), 'receipt');
  assert.equal(calls.length, 1);
  scheduler.isBusy = () => true;
  const queued = { ...send, id: 'second-message' };
  assert.equal(success(await dispatch(queued), 'receipt').queued, true);
  assert.equal(success(await reconnect()(queued), 'receipt').queued, true);
  assert.equal(calls.length, 2);
  const read = { id: 'read-queue', type: 'thread', target: agent };
  const latest = success(await dispatch(read), 'thread');
  assert.equal(latest.queuedCount, 1);
  assert.equal((await dispatch({ ...read, before: 2 })).data.queuedCount, undefined);
  schedulerMessages.b.at(-1).queued = false;
  assert.equal(success(await reconnect()(queued), 'receipt').queued, undefined);
  assert.equal(success(await dispatch({ ...read, revision: latest.revision }), 'thread').queuedCount, 0);
  scheduler.isBusy = () => false;
  scheduler.send = async (_text, id, _images, options) => {
    scheduler.files.set(id, 'switched-session');
    assert.equal(options.beforeStart(), false);
    options.onSkipped();
  };
  failed(await dispatch({ ...send, id: 'stale-message' }), 'not_found');
});

test('GUI uses scoped literal input and a PTY reply uses the durable mailbox receipt', async () => {
  const { dispatch, calls } = fixtures();
  const send = { id: 'gui-msg', type: 'send', target: guiWorker, text: 'Continue the review.' };
  success(await dispatch(send), 'receipt');
  success(await dispatch(send), 'receipt');
  assert.equal(calls.filter(call => call[0] === 'gui-msg').length, 1);
  assert.deepEqual(calls[1].slice(0, 2), ['gui-msg', 'gui']);
  assert.equal(calls[1][2].workspaceId, 'a');
  const pty = { id: 'pty-msg', type: 'send', target: ptyWorker, text: 'Check the output again.' };
  assert.equal(success(await dispatch(pty), 'receipt').queued, true);
  assert.equal(calls[2][1].sessionId, 'pty');
  assert.equal(calls[2][1].from, 'human');
  assert.match(calls[2][1].idempotencyKey, /^mobile-[a-f\d]{64}$/);
  failed(await dispatch({ ...pty, id: 'archive-msg', target: target('worker', 'archive') }), 'not_found');
  failed(await dispatch({ ...pty, id: 'unbound-msg', target: target('worker', 'unassigned') }), 'not_found');
  failed(await dispatch({ ...pty, id: 'bad-text', text: '\0' }), 'bad_request');
});

test('mobile models use only the selected target’s visible catalog and the host’s session writer', async () => {
  const { dispatch, calls } = fixtures();
  const thread = target => dispatch({ id: 'model-view', type: 'thread', target }).then(result => success(result, 'thread'));
  const agentComposer = (await thread(agent)).composer;
  assert.equal(agentComposer.modelId, 'default');
  assert.equal(agentComposer.attachments.maxFileBytes, 2 * 1048576);
  assert.equal(agentComposer.models.find(item => item.label === 'Vision').acceptsImages, true);
  const textOnly = agentComposer.models.find(item => item.label === 'Text');
  assert.equal(textOnly.acceptsImages, false);
  assert.match(textOnly.id, /^[a-f\d]{64}$/);
  assert.doesNotMatch(JSON.stringify(agentComposer), /never-expose-this-key|\/private\/user-data|revision/);
  const set = { id: 'model-switch-scheduler', type: 'setModel', target: agent, modelId: textOnly.id };
  success(await dispatch(set), 'receipt');
  success(await dispatch(set), 'receipt');
  assert.deepEqual(calls, [['scheduler-model', 'b', { providerId: 'test-provider', modelId: 'text' }, { expected: 'revision', parameters: {} }]]);
  assert.equal((await thread(agent)).composer.modelId, textOnly.id);
  assert.equal((await thread(target('agent', 'a'))).composer.modelId, 'default');
  assert.equal((await thread(guiWorker)).composer.modelId, 'default');
  success(await dispatch({ ...set, id: 'model-switch-gui', target: guiWorker }), 'receipt');
  assert.deepEqual(calls.at(-1), ['gui-model', { sessionId: 'gui', model: { providerId: 'test-provider', modelId: 'text' }, expected: 'revision', parameters: {} }]);
  assert.equal((await thread(guiWorker)).composer.modelId, textOnly.id);
  success(await dispatch({ ...set, id: 'model-reset-gui', target: guiWorker, modelId: 'default' }), 'receipt');
  assert.equal(calls.at(-1)[1].model, null);
  assert.equal((await thread(guiWorker)).composer.modelId, 'default');
  assert.equal((await thread(ptyWorker)).composer, undefined);
  failed(await dispatch({ ...set, id: 'unknown-model', modelId: 'unconfigured' }), 'denied');
  failed(await dispatch({ ...set, id: 'terminal-model', target: ptyWorker }), 'denied');
  failed(await dispatch({ ...set, id: 'archived-model', target: target('worker', 'archive') }), 'not_found');
});

test('attachment-only turns use scheduler and GUI scope, hide host paths and do not resnapshot on retry', async () => {
  const { ctx, dispatch, calls, reconnect } = fixtures();
  const files = [
    { id: 'photo', name: 'photo.png', mimeType: 'image/png', bytes: samplePng },
    { id: 'note', name: '电话确认.txt', mimeType: 'text/plain', bytes: Buffer.from('Sent from the phone.'), sourcePath: '/must/not/be/read' }
  ];
  const send = { id: 'mobile-files-scheduler', type: 'send', target: agent, text: '', attachmentIds: files.map(file => file.id) };
  success(await dispatch(send, undefined, files), 'receipt');
  const [event, workspaceId, preparedText, , images] = calls[0];
  assert.equal(event, 'scheduler-msg');
  assert.equal(workspaceId, 'b');
  assert.match(preparedText, /Sent from the phone/);
  assert.doesNotMatch(preparedText, /must\/not\/be\/read/);
  assert.equal(images[0].data, files[0].bytes.toString('base64'));
  const namesIn = scope => fs.readdirSync(attachmentDir(attachmentHost, scope)).sort();
  const schedulerAssets = namesIn('scheduler:b');
  assert.equal(schedulerAssets.length, 2);
  const repeated = reconnect();
  success(await repeated(send, undefined, files), 'receipt');
  const changed = Buffer.from(files[1].bytes);
  changed[0] ^= 1;
  const changedBytes = [files[0], { ...files[1], bytes: changed }];
  failed(await reconnect()(send, undefined, changedBytes), 'bad_request');
  assert.equal(calls.length, 1);
  assert.deepEqual(namesIn('scheduler:b'), schedulerAssets);
  const data = success(await dispatch({ id: 'attachment-history', type: 'thread', target: agent }), 'thread');
  assert.equal(data.messages.at(-1).text, '');
  assert.deepEqual(data.messages.at(-1).attachments, ['photo.png', '电话确认.txt']);
  assert.doesNotMatch(JSON.stringify(data), /conversation-attachments|Sent from the phone|base64/);
  const history = data.messages.at(-1);
  const image = success(await dispatch({ id: 'attachment-pixels', type: 'image', target: agent, messageId: history.id,
    imageId: history.images[0].id }), 'image');
  assert.deepEqual(Buffer.from(image.data, 'base64'), samplePng);

  const gui = { ...send, id: 'mobile-files-gui', target: guiWorker, text: 'Use these files.' };
  success(await dispatch(gui, undefined, files), 'receipt');
  assert.equal(calls.at(-1)[2].images[0].data, files[0].bytes.toString('base64'));
  const guiAssets = namesIn('gui:gui');
  assert.equal(guiAssets.length, 2);
  success(await repeated(gui, undefined, files), 'receipt');
  failed(await createMobileOperations(ctx).dispatch(gui, undefined, changedBytes), 'bad_request');
  assert.deepEqual(namesIn('gui:gui'), guiAssets);
  assert.deepEqual(namesIn('scheduler:b'), schedulerAssets);
  const worker = success(await dispatch({ id: 'attachment-worker', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(worker.messages.at(-1).text, 'Use these files.');
  assert.deepEqual(worker.messages.at(-1).attachments, ['photo.png', '电话确认.txt']);
  failed(await dispatch({ ...send, id: 'wrong-file-order' }, undefined, [...files].reverse()), 'bad_request');
  failed(await dispatch({ ...send, id: 'file-pty', target: ptyWorker }, undefined, files), 'denied');
  failed(await dispatch({ ...send, id: 'file-limit', attachmentIds: ['photo'] }, undefined,
    [{ ...files[0], bytes: Buffer.alloc(2 * 1048576 + 1) }]), 'bad_request');
});

test('desktop state changes discard only the mobile attachment files for turns that were never admitted', async () => {
  const { ctx, dispatch, scheduler, calls } = fixtures();
  const file = { id: 'skipped', name: 'retained.png', mimeType: 'image/png', bytes: Buffer.from([137, 80, 78, 71]) };
  const send = { id: 'before-clear', type: 'send', target: target('agent', 'a'), text: 'Do not send to a new thread.', attachmentIds: [file.id] };
  scheduler.send = async (_text, id, _images, options) => {
    scheduler.files.set(id, 'new-after-clear');
    assert.equal(options.beforeStart(), false);
    options.onSkipped();
  };
  failed(await dispatch(send, undefined, [file]), 'not_found');
  assert.deepEqual(fs.readdirSync(attachmentDir(attachmentHost, 'scheduler:a')), []);
  assert.equal(calls.length, 0);

  const dir = attachmentDir(attachmentHost, 'gui:gui');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'existing-conversation-file.txt'), 'Keep this file.');
  const existing = fs.readdirSync(dir).sort();
  ctx.agentSessions.sendWorkbenchRemoteInput = () => ({ status: 'retryable' });
  failed(await dispatch({ ...send, id: 'busy-gui', target: guiWorker }, undefined, [file]), 'busy');
  assert.deepEqual(fs.readdirSync(dir).sort(), existing);
});

test('approvals verify live ownership and use only the native once choice', async () => {
  const { dispatch, approval, calls } = fixtures();
  const accept = { id: 'approve', type: 'approve', target: guiWorker, approvalId: 'approval-1', approved: true };
  failed(await dispatch({ ...accept, id: 'wrong-target', target: ptyWorker }), 'not_found');
  failed(await dispatch({ ...accept, id: 'wrong-id', approvalId: 'old' }), 'not_found');
  success(await dispatch(accept), 'receipt');
  success(await dispatch(accept), 'receipt');
  assert.deepEqual(calls, [['approval', 'gui', 'approval-1', true, undefined, 'temporary']]);
  approval.nativeChoices = [{ id: 'permanent', kind: 'allow_always', scope: 'persistent' }];
  failed(await dispatch({ ...accept, id: 'permanent' }), 'denied');
  approval.nativeChoices = undefined;
  approval.input = { target: 'a'.repeat(13_000) };
  failed(await dispatch({ ...accept, id: 'clipped' }), 'denied');
});

test('structured questions are tied to the current scheduler question and exact choices', async () => {
  const { dispatch, calls } = fixtures();
  const request = { id: 'answer', type: 'answer', target: agent, questionId: 'question-1', answers: [
    { id: 'color', selected: ['Blue', 'Yellow'] }, { id: 'note', selected: [], custom: 'A decision for the two views.' }
  ] };
  const thread = success(await dispatch({ id: 'question', type: 'thread', target: agent }), 'thread');
  assert.equal(thread.messages.at(-1).question.items[0].multiSelect, true);
  assert.equal(thread.messages.at(-1).question.items[1].textInput.multiline, true);
  assert.equal(thread.messages.at(-1).question.items[1].textInput.allowEmpty, true);
  failed(await dispatch({ ...request, id: 'wrong-answer', answers: [{ id: 'color', selected: ['Fake'] }, request.answers[1]] }), 'bad_request');
  assert.deepEqual(calls, []);
  success(await dispatch(request), 'receipt');
  assert.deepEqual(calls, [['question', 'b', 'question-1', 'answer', request.answers]]);
  failed(await dispatch({ ...request, id: 'after-answer' }), 'not_found');
  failed(await dispatch({ id: 'unsupported', type: 'terminal.write', target: ptyWorker }), 'bad_request');
});

test('question replies preserve intentional empty text and cancel through the existing scheduler and GUI APIs', async () => {
  const { ctx, dispatch, calls, guiMessages } = fixtures();
  const answer = { id: 'blank-text', type: 'answer', target: agent, questionId: 'question-1', answers: [
    { id: 'color', selected: ['Blue'], custom: 'Include red as well' },
    { id: 'note', selected: [], custom: '' }
  ] };
  success(await dispatch(parseMobileRequest(answer)), 'receipt');
  assert.deepEqual(calls[0], ['question', 'b', 'question-1', 'answer', answer.answers]);
  const result = success(await dispatch({ id: 'blank-answered', type: 'thread', target: agent }), 'thread');
  assert.equal(result.messages.at(-1).question.answers[1].custom, '');
  assert.equal(result.messages.at(-1).question.canAbort, undefined);

  const scheduler = fixtures();
  const abort = { id: 'cancel-question', type: 'answer', target: agent, questionId: 'question-1', abort: true };
  assert.deepEqual(parseMobileRequest(abort), abort);
  assert.equal(parseMobileRequest({ ...abort, answers: answer.answers }), null);
  failed(await scheduler.dispatch({ ...abort, id: 'wrong-owner', target: target('agent', 'a') }), 'not_found');
  success(await scheduler.dispatch(abort), 'receipt');
  assert.deepEqual(scheduler.calls, [['question', 'b', 'question-1', 'abort', undefined]]);
  failed(await scheduler.dispatch({ ...abort, id: 'cancel-again' }), 'not_found');

  const guiQuestion = { questionId: 'gui-question', status: 'pending', questions: [{ id: 'note', question: 'Why?' }] };
  guiMessages[1].userQuestion = guiQuestion;
  ctx.agentSessions.respondUserQuestion = (id, questionId, action, answers) => {
    calls.push(['gui-question', id, questionId, action, answers]);
    guiQuestion.status = 'aborted';
    return true;
  };
  success(await dispatch(parseMobileRequest({ ...abort, target: guiWorker, questionId: guiQuestion.questionId })), 'receipt');
  assert.deepEqual(calls[1], ['gui-question', 'gui', 'gui-question', 'abort', undefined]);
  const guiResult = success(await dispatch({ id: 'gui-aborted', type: 'thread', target: guiWorker }), 'thread');
  assert.equal(guiResult.messages[0].question.status, 'aborted');
});
