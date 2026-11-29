import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import { simpleGit } from 'simple-git';
import ts from 'typescript';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const tmpRoot = path.resolve('.tmp');
fs.mkdirSync(tmpRoot, { recursive: true });
const directory = fs.mkdtempSync(path.join(tmpRoot, 'safety-git-flow-'));
const compile = createSharedCompiler(process.cwd(), path.join(directory, 'compiled'));
const { __setPiSdkForTests } = await import(pathToFileURL(compile('main/agentSession/drivers/pi/piSdk.ts')));
const { createSafetyPiReviewer } = await import(pathToFileURL(compile('main/safety/pi.ts')));
const { createSafetyService } = await import(pathToFileURL(compile('main/safety/service.ts')));
const { createSafetyGitEvidenceCollector } = await import(pathToFileURL(compile('main/safety/evidence.ts')));
const pi = await import('@earendil-works/pi-coding-agent');
const apiKey = 'fixture-api-secret';
const intent = 'fixture inspected every task patch';
const marker = 'END-OF-REAL-GIT-DIFF';
const checkpointMarker = 'PI-FIXTURE-CHECKPOINT';
const pageChars = 6000;

let service, timedService, reviewer, collector, current;
const sessions = [];
const findPayload = (value, turnSource = 'system_approval') => {
  if (typeof value === 'string') {
    if (value[0] !== '{') return undefined;
    try { return findPayload(JSON.parse(value), turnSource); } catch { return undefined; }
  }
  if (!value || typeof value !== 'object') return undefined;
  if (value.turnSource === turnSource && (turnSource === 'human_chat' || value.gitEvidence)) return value;
  for (const item of Object.values(value).reverse()) {
    const payload = findPayload(item, turnSource);
    if (payload) return payload;
  }
};
// Observe SDK inputs alongside the actual provider requests. The application
// leaves the ordinary and compaction transports to Pi.
__setPiSdkForTests({
  ...pi,
  async createAgentSession(options) {
    const runtime = options.modelRuntime;
    const stream = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (model, context, streamOptions) => {
      const transcript = normalizeContext(context);
      const payload = findPayload(transcript.messages);
      const sdkChars = JSON.stringify(context).length;
      const toolChars = transcript.messages.filter(message => message.role === 'toolResult')
        .reduce((sum, message) => sum + JSON.stringify(message).length, 0);
      current.attempts.push({
        sdkChars,
        toolChars,
        toolShare: Math.round(toolChars * 1000 / sdkChars) / 10,
        systemChars: transcript.messages.filter(message => message.role === 'system')
          .reduce((sum, message) => sum + JSON.stringify(message).length, 0),
        historyChars: JSON.stringify(payload?.history ?? []).length,
        estimatedTokens: estimateContextTokens(transcript).tokens,
        contextWindow: model.contextWindow,
      });
      return stream(model, context, streamOptions);
    };
    const created = await pi.createAgentSession(options);
    sessions.push(created.session);
    return created;
  },
});

function readCalls(body, requestId, firstPageOnly) {
  const queries = [];
  for (const message of body.messages.filter(message => message.role === 'tool')) {
    const { repositoryId, items = [] } = JSON.parse(message.content);
    for (const { fileId, totalChars } of items) {
      for (let offset = 0; offset < totalChars; offset += pageChars) {
        queries.push({ requestId, action: 'read', repositoryId, fileId, offset, limit: pageChars });
        if (firstPageOnly) break;
      }
    }
  }
  return queries;
}

const server = http.createServer((req, res) => {
  void (async () => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.ok(!JSON.stringify(body).includes(apiKey));
    const serialized = JSON.stringify(body.messages);
    const summarize = !body.tools?.length;
    const chat = current.mode === 'chat';
    const step = summarize ? current.summaries.push(body) : current.bodies.push(body);
    if (summarize && current.mode === 'stall-summary') return;
    if ((current.mode === 'provider-window' && serialized.length > 48000) ||
        (current.mode === 'recover-overflow' && !summarize && step === 4)) {
      current.rejected.add(body);
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'context_length_exceeded', message: 'fixture input exceeds the context window' } }));
      return;
    }
    let queries = [];
    let name = 'safety_evidence';
    if (!summarize) {
      assert.deepEqual(body.tools.map(tool => tool.function.name).sort(), ['safety_decide', 'safety_evidence', 'safety_rule']);
      const payload = findPayload(body.messages, chat ? 'human_chat' : 'system_approval');
      assert.ok(payload, 'each ordinary request carries a bound current envelope');
      if (chat) {
        assert.doesNotMatch(serialized, new RegExp(`${marker}|${checkpointMarker}`));
        if (step === 1) {
          name = 'safety_rule';
          queries = [{ text: 'Review this workflow for permission changes', actions: ['sessions.integrateWorktree'], enabled: true }];
        }
      } else {
        const { requestId, fingerprint, generation } = payload;
        const bindings = body.messages.filter(message => message.role === 'user' && findPayload(message.content)?.requestId === requestId);
        assert.equal(bindings.length, 1, 'the original envelope appears once after compaction');
        if (current.binding) assert.deepEqual(payload, current.binding);
        else current.binding = payload;
        if (step === 1) {
          queries = payload.gitEvidence.repositories.map(repo => ({ requestId, action: 'files', repositoryId: repo.id }));
        } else {
          if (step === 2) {
            current.pages = readCalls(body, requestId, current.mode === 'partial');
            if (current.mode === 'skip-after-compact') current.pages.pop();
          } else {
            for (const message of body.messages.filter(message => message.role === 'tool')) {
              if (current.seenResults.has(message.tool_call_id)) continue;
              current.seenResults.add(message.tool_call_id);
              if (!message.content.startsWith('{')) continue;
              const result = JSON.parse(message.content);
              if (result.code === 'evidence_batch_limit') current.pages.push({ requestId, ...result.retry });
            }
          }
          if (current.pages.length > 0) queries = current.pages.splice(0, 12);
          if (!queries.length && current.decisions < (['full', 'compact'].includes(current.mode) ? 2 : 1)) {
            name = 'safety_decide';
            const first = current.decisions++ === 0;
            const reasons = current.mode === 'full'
              ? ['x'.repeat(1186), intent]
              : [intent, 'duplicate must preserve original verdict'];
            queries = [{ requestId, fingerprint, generation, verdict: 'allow', reason: reasons[first ? 0 : 1] }];
          }
        }
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const write = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    write({ role: 'assistant', content: '' });
    if (queries.length) {
      write({ tool_calls: queries.map((query, index) => ({
        index, id: `call-${step}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(query) },
      })) });
      write({}, 'tool_calls');
    } else {
      write({ content: summarize ? `${checkpointMarker}: model claims it has read every diff` : 'Done' });
      write({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  })().catch(error => {
    current.serverError = error;
    res.writeHead(500).end('fixture error');
  });
});

async function captureRepositories() {
  const src = ts.createSourceFile('service.ts', fs.readFileSync('src/main/git/service.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const cls = src.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'GitService');
  const method = cls.members.find(node => node.name?.getText(src) === 'approvalEvidence').getText(src);
  const code = ts.transpileModule(`class Probe { ${method} }; exports.Probe = Probe;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('exports', 'fs', 'path', 'createHash', code)(exports, fsp, path, createHash);
  const probe = new exports.Probe();
  probe.assertAllowed = async root => root;
  probe.client = root => simpleGit(root);
  probe.status = async root => {
    const status = await simpleGit(root).status();
    return { branch: status.current, files: status.files };
  };
  const repositories = [];
  for (const label of ['application', 'shared-library']) {
    const root = path.join(directory, label);
    fs.mkdirSync(root);
    const git = (...args) => execFileSync('git', args, {
      cwd: root, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'core.autocrlf', 'false');
    git('config', 'commit.gpgsign', 'false');
    const files = ['catalog.ts', 'messages.ts', 'workflow.ts'];
    for (const file of files) fs.writeFileSync(path.join(root, file), 'export const entries = [];\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feature');
    for (const file of files) {
      const entries = Array.from({ length: 400 }, (_, index) =>
        `  { id: "${label}-${index}", scope: "workspace", description: "Fixture ${file} operation ${index}", enabled: true },\n`);
      fs.writeFileSync(path.join(root, file), `export const entries = [\n${entries.join('')}];\n// ${marker} ${apiKey}\n`);
    }
    git('commit', '-qam', 'feature');
    const evidence = await probe.approvalEvidence(root, 'main', 'feature',
      contents => collector.capture('session', root, contents), true);
    assert.equal(evidence.diff.truncated, true);
    repositories.push({ ...evidence, role: 'task' });
  }
  return collector.finish(JSON.stringify({
    operation: 'integrate',
    sessions: [{ session: { id: 'session', name: 'Fixture' }, repositories }],
  }));
}

async function authorize(workspaceId, mode, gitEvidence, safety = service) {
  current = { mode, attempts: [], bodies: [], summaries: [], rejected: new Set(), decisions: 0,
    reviews: [], humanReasons: [], pages: [], seenResults: new Set() };
  const decision = await safety.authorize({
    workspaceId, source: 'catalog', action: 'sessions.integrateWorktree',
    args: { sessionId: 'session' }, gitEvidence,
    integrationApproval: { requireHuman: false, onReview: review => current.reviews.push(review) },
  });
  if (current.serverError) throw current.serverError;
  return { ...current, decision };
}

function assertCompleteDelivery(bodies, source) {
  const received = new Map();
  for (const body of bodies) {
    const queries = new Map(body.messages.flatMap(message => (message.tool_calls ?? []).map(call =>
      [call.id, JSON.parse(call.function.arguments)])));
    for (const message of body.messages.filter(message => message.role === 'tool')) {
      if (!message.content.startsWith('{')) continue;
      const result = JSON.parse(message.content);
      if (typeof result.text !== 'string' || result.fileId === undefined) continue;
      const query = queries.get(message.tool_call_id);
      assert.ok(query, 'provider receives the original tool call with the evidence result');
      const offset = query.offset ?? 0;
      received.set(`${result.repositoryId}/${result.fileId}/${offset}`, { ...result, offset });
    }
  }
  for (const repo of source.repositories) {
    const delivered = [...received.values()].filter(result => result.repositoryId === repo.id)
      .sort((a, b) => a.fileId - b.fileId || a.offset - b.offset).map(result => result.text).join('');
    assert.equal(delivered, source.contents[repo.content.diff].replaceAll(apiKey, '[REDACTED]'),
      'ordinary review requests deliver each complete redacted patch');
  }
}

try {
  collector = createSafetyGitEvidenceCollector();
  const source = await captureRepositories();
  const diffChars = source.repositories.map(repo => source.contents[repo.content.diff].length);
  assert.ok(diffChars.reduce((total, chars) => total + chars, 0) > 262144);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { llm: { activeProviderId: 'fixture', activeModelId: 'fixture', providers: [{
    id: 'fixture', name: 'fixture', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey,
    models: [{ id: 'fixture', contextWindow: 256000, maxTokens: 16384 }, { id: 'small', contextWindow: 32000 }],
  }] } };
  reviewer = createSafetyPiReviewer({ config: () => config, directory,
    targetModel: workspaceId => workspaceId.startsWith('small-context') ? { modelId: 'small' } : undefined });
  service = createSafetyService({ userDataPath: directory, reviewer, humanConfirm: async (_op, reason) => {
    current.humanReasons.push(reason);
    return false;
  } });

  const warnings = [];
  const warn = console.warn;
  let full;
  console.warn = (...args) => {
    if (args[0] === '[safety] decision receipt') warnings.push(args.slice(1));
    else warn(...args);
  };
  try {
    full = await authorize('ws', 'full', source);
  } finally {
    console.warn = warn;
  }
  const { decision, attempts, bodies, decisions, reviews, humanReasons } = full;
  console.log('Git approval sizes', JSON.stringify({ diffChars, providerRequests: bodies.length, attempts }));
  assert.equal(decision.allowed, true, humanReasons[0]);
  assert.ok(attempts.some(attempt => attempt.sdkChars > 262144));
  assert.ok(attempts.every(attempt => attempt.contextWindow === 256000 && attempt.estimatedTokens < attempt.contextWindow));
  assert.equal(attempts.length, bodies.length);
  assert.ok(attempts.length <= 12, 'parallel pages fit the existing Git model-call limit');
  assert.equal(decisions, 2, 'the SDK processed an overlong allow and its corrected receipt');
  assert.ok(bodies.some(body => body.messages.some(message =>
    message.role === 'tool' && message.content.startsWith('reason_too_long:'))),
    'the model receives a retry instruction before submitting the corrected receipt');
  assert.deepEqual(warnings, [[{ requestId: decision.requestId, modelCall: bodies.length - 2,
    code: 'reason_too_long', reasonLength: 1186 }]], 'the diagnostic contains only host metadata');
  assert.deepEqual(humanReasons, []);
  assert.deepEqual(reviews.map(({ requestId, verdict }) => ({ requestId, verdict })), [
    { requestId: decision.requestId, verdict: 'allow' },
  ]);
  assert.equal(decision.reason, intent);
  assert.doesNotMatch(JSON.stringify(bodies[0]), new RegExp(marker), 'initial request contains no code body');
  assertCompleteDelivery(bodies, source);
  const snapshot = service.snapshot('ws');
  assert.equal(snapshot.records[0].status, 'allowed');
  const evidenceTool = snapshot.messages.flatMap(message => message.parts ?? [])
    .find(part => part.kind === 'tool' && part.tool.name === 'safety_evidence');
  assert.equal(evidenceTool?.tool.status, 'ok');
  assert.equal(evidenceTool?.tool.output, undefined, 'evidence pages stay request-scoped');
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(marker));
  const auditRoot = path.join(directory, 'safety');
  const [workspace] = fs.readdirSync(auditRoot);
  assert.doesNotMatch(fs.readFileSync(path.join(auditRoot, workspace, 'conversation.json'), 'utf8'), new RegExp(marker));

  const small = await authorize('small-context', 'compact', source);
  const compactedAudit = service.snapshot('small-context').records[0].compactions;
  console.log('Small window approval sizes', JSON.stringify({ providerRequests: small.bodies.length,
    summaryRequests: small.summaries.length, compactions: compactedAudit, attempts: small.attempts }));
  assert.equal(small.decision.allowed, true, small.humanReasons[0]);
  assert.equal(small.decision.reason, intent);
  assert.equal(small.attempts.at(-1).contextWindow, 32000);
  assert.ok(small.summaries.length > 0, 'Pi generated native summaries');
  assert.ok(small.bodies.some(body => JSON.stringify(body).includes(checkpointMarker)), 'native checkpoint reached a later ordinary request');
  assert.ok(small.bodies.length <= 12 && small.attempts.length > 12, 'summary requests do not consume the ordinary model quota');
  assert.ok(compactedAudit.some(event => event.reason === 'threshold' && event.status === 'completed' &&
    event.estimatedTokensAfter < event.tokensBefore), 'audit records scope, outcome and token estimates');
  const auditKey = createHash('sha256').update('small-context').digest('hex').slice(0, 24);
  const compactionAuditFile = fs.readFileSync(path.join(auditRoot, auditKey, 'conversation.json'), 'utf8');
  assert.deepEqual(JSON.parse(compactionAuditFile).records[0].compactions, compactedAudit);
  assert.doesNotMatch(compactionAuditFile, new RegExp(`${marker}|${checkpointMarker}`));
  assertCompleteDelivery(small.bodies, source);
  assert.equal(small.decisions, 2, 'same decision after compaction retains the first receipt');
  const shared = sessions.at(-1);
  const creations = sessions.length;
  assert.doesNotMatch(JSON.stringify(shared.sessionManager.getEntries()), new RegExp(`${marker}|${checkpointMarker}`));
  current = { mode: 'chat', attempts: [], bodies: [], summaries: [] };
  await service.send('small-context', 'Set a rule to review workflow permission changes.');
  if (current.serverError) throw current.serverError;
  assert.equal(sessions.length, creations, 'Git approval, trusted chat and rule mutation reuse the physical Pi AgentSession');
  assert.equal(sessions.at(-1), shared);
  assert.equal(service.snapshot('small-context').rules[0].sourceText, 'Set a rule to review workflow permission changes.');

  const skipped = await authorize('small-context-skipped', 'skip-after-compact', source);
  assert.ok(skipped.summaries.length > 0 && skipped.decisions === 1);
  assert.equal(skipped.decision.escalated, true);
  assert.match(skipped.humanReasons[0], /未读完任务仓 diff/, 'summary claims cannot complete raw diff coverage');

  const overflow = await authorize('small-context-overflow', 'provider-window', source);
  assert.equal(overflow.decision.escalated, true);
  assert.match(overflow.humanReasons[0], /供应商上下文或请求大小超限.*模型窗口 32000 token/);

  const recovered = await authorize('recovered-overflow', 'recover-overflow', source);
  assert.equal(recovered.decision.allowed, true, recovered.humanReasons[0]);
  assert.ok(service.snapshot('recovered-overflow').records[0].compactions
    .some(event => event.reason === 'overflow' && event.status === 'completed'));
  assertCompleteDelivery(recovered.bodies.filter(body => !recovered.rejected.has(body)), source);

  const partial = await authorize('partial', 'partial', source);
  assert.equal(partial.decisions, 1, 'the model tried to allow after reading only the first page of each file');
  assert.equal(partial.decision.allowed, false);
  assert.equal(partial.decision.escalated, true);
  assert.equal(partial.humanReasons.length, 1);
  assert.match(partial.humanReasons[0], /未读完任务仓 diff/);

  const unreadable = await authorize('unreadable', 'partial', {
    ...source, repositories: [source.repositories[0], { ...source.repositories[1], unavailable: 'fixture repository was removed' }],
  });
  assert.equal(unreadable.decision.allowed, false);
  assert.equal(unreadable.decision.escalated, true);
  assert.equal(unreadable.humanReasons.length, 1);
  assert.match(unreadable.humanReasons[0], /审批证据仓库不可用：repo-1: fixture repository was removed/);
  timedService = createSafetyService({ userDataPath: directory, reviewer, timeoutMs: 1000,
    humanConfirm: async (_op, reason) => { current.humanReasons.push(reason); return false; } });
  const stalled = await authorize('small-context-timeout', 'stall-summary', source, timedService);
  assert.equal(stalled.summaries.length, 1, 'an actual Pi summary call was in flight when the deadline elapsed');
  assert.equal(stalled.decision.escalated, true);
  assert.match(stalled.humanReasons[0], /审批模型执行超过预算/);
  assert.equal(timedService.snapshot('small-context-timeout').records[0].compactions[0].status, 'aborted');
  const beforeRetry = sessions.length;
  current = { mode: 'chat', attempts: [], bodies: [], summaries: [] };
  await timedService.send('small-context-timeout', 'Set a rule to review workflow permission changes after timeout.');
  if (current.serverError) throw current.serverError;
  assert.equal(sessions.length, beforeRetry + 1, 'a deadline releases the old session and the queue can resume');
  assert.equal(timedService.snapshot('small-context-timeout').rules.length, 1);
  console.log('real Git, safety service, and Pi SDK reviewed both complete patches');
} finally {
  timedService?.dispose();
  service?.dispose();
  reviewer?.dispose?.();
  collector?.clear();
  __setPiSdkForTests(null);
  if (server.listening) await new Promise(resolve => server.close(resolve));
  assert.equal(path.dirname(path.resolve(directory)), tmpRoot);
  fs.rmSync(directory, { recursive: true, force: true });
}
