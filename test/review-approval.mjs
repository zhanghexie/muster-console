/** Production executor + review handler: bound scheduler integration and trusted board acceptance. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEsbuildCompiler } from './helpers/fixture-compiler.mjs';
const root = process.cwd(), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-approval-'));
try {
  const compile = createEsbuildCompiler(root, temp), entry = compile('main/capabilities/executor.ts');
  const source = fs.readFileSync(path.join(root, 'src/main/capabilities/executor.ts'), 'utf8');
  for (const [, exports, name] of source.matchAll(/import \{ ([^}]+) \} from '\.\/hosts\/([^']+)';/g)) {
    if (name === 'sessions') continue;
    const body = (name === 'awareness' ? "export const queryRuntimeState = () => ({});\n" : "") + (name === 'chat' ? "export const buildBriefWithNamedSkills = () => ({});\n" : "") + exports.split(',').map(value => `export const ${value.trim()} = {};`).join('\n');
    fs.writeFileSync(path.join(temp, `main/capabilities/hosts/${name}.mjs`), body);
  }
  fs.writeFileSync(path.join(temp, 'main/capabilities/hosts/creation.mjs'), "export async function createSessionWithTask() { throw new Error('not used in this test'); }\n");
  // 替身只覆盖本用例用到的邮件注入入口；同模块其余导出照旧（sessions.ts 也用 storeSessionRecoveryBrief）
  fs.writeFileSync(compile('main/messages/assignment.ts'), "export const sendSessionMail = async (ctx,args) => {ctx.injected.push(args);return {stored:true};};\nexport const storeSessionRecoveryBrief = async (ctx, sessionId, brief) => ({ session: { id: sessionId }, brief, idempotencyKey: 'test', stored: true });");
  const { executeTool } = await import(pathToFileURL(entry).href);
  const { runAsAgentWorkspace, runAsSchedulerTool, runAsWorkerTool, runAsHostTool, runAsHuman, currentAgentWorkspaceId, currentExecution } = await import(pathToFileURL(compile('main/agent/agentScope.ts')));
  const { sessionsHost } = await import(pathToFileURL(compile('main/capabilities/hosts/sessions.ts')));
  const session = { id: 'review', workspaceId: 'ws', name: 'Review', type: 'terminal', phase: {value:'needs_you'}, worktreePath:'tree', worktreeBranch:'ao/review' };
  const confirmations = [], acceptances = [], injected = [], merged = [], processed = [], cleared = [], notices = [];
  const ctx = { injected, resolveBubbleWorkspaceId: () => 'ws', isOrchestratorBusy: () => true,
    workspaces: {list: () => [{id:'ws',name:'Workspace'}]},
    notify: { push: notice => notices.push(notice) },
    ui: {confirm: async (...args) => { confirmations.push(args); throw Error('scheduler integration must not confirm'); }},
    sessions: {get: () => session, peek: () => session, list: () => [session], resolveSessionRef: () => ({id:session.id}),
      recordAcceptance: (_id, value) => acceptances.push(value), setReviewDeferred: (_id, value) => {session.reviewDeferred=value;},
      clearDimensionGates: id => cleared.push(id), markProcessed: id => processed.push(id),
      integrateWorktree: async (...args) => {
        merged.push(args);
        return { merged: true, commit: 'merged-sha', groups: [
          { repos: [{ target: 'release' }, { target: 'release' }] },
          { repos: [{ target: 'main' }] }
        ] };
      },
      resolveWorkspaceId: () => session.workspaceId }
  };
  const invoke = (tool, args) => {
    const call = execution => executeTool(ctx, tool, JSON.stringify(args), { execution });
    return currentExecution() ? call(currentExecution()) : runAsHostTool({ workspaceId: currentAgentWorkspaceId() }, call);
  };
  const scheduler = (tool, args, workspace = 'ws') => runAsAgentWorkspace(workspace, () => runAsSchedulerTool(() => invoke(tool, args)));
  const review = { sessionId: session.id, decision: 'passed', note: 'verified delivery' };
  for (const decision of ['rejected','deferred']) {
    const result = await invoke('sessions.review', { sessionId: session.id, decision, note: 'review evidence' });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  assert.equal(injected.length, 1); assert.equal(session.reviewDeferred, true);
  const processedResult = await invoke('sessions.review', { sessionId: session.id, decision: 'processed' });
  assert.equal(processedResult.ok, true); assert.equal(processed.length, 1);
  for (const [tool, args] of [['sessions.integrate', { sessionId: session.id }], ['sessions.review', review]]) {
    assert.equal((await invoke(tool, args)).ok, false, 'unbound invocation cannot integrate');
    assert.equal((await runAsAgentWorkspace('ws', () => invoke(tool, args))).ok, false, 'workspace binding alone is insufficient');
    assert.equal((await runAsSchedulerTool(() => invoke(tool, args))).ok, false, 'scheduler flag alone is insufficient');
    assert.equal((await scheduler(tool, args, 'foreign')).ok, false, 'scheduler cannot integrate another workspace');
    assert.equal((await runAsSchedulerTool(() => runAsWorkerTool({ sessionId: 'worker', workspaceId: 'ws' }, () => invoke(tool, args)))).ok, false, 'Worker execution strips inherited scheduler authority');
  }
  assert.equal(merged.length, 0, 'failed identity checks have no integration effects');
  assert.equal(notices.length, 0);
  const direct = await scheduler('sessions.integrate', { sessionId: session.id });
  assert.equal(direct.ok, true); assert.equal(direct.result.commit, 'merged-sha');
  assert.equal(merged.length, 1);
  assert.equal(notices[0].updateKey, 'integrate:review');
  assert.match(notices[0].text, /release, main$/);
  const beforePassed = cleared.length;
  const passed = await scheduler('sessions.review', review);
  assert.equal(passed.ok, true); assert.equal(passed.result.merged, true); assert.equal(passed.result.commit, 'merged-sha');
  assert.equal(merged.length, 2); assert.equal(cleared.length, beforePassed + 1);
  assert.equal(merged.at(-1)[1].acceptanceNote, 'verified delivery', 'review note reaches the host acceptance ledger');
  assert.match(notices[1].text, /verified delivery/);
  session.dimensionGates = { at: Date.now(), trigger: 'needs_you', results: [{ id: 'i18n', status: 'red', checkedFiles: ['panel.ts'], problems: ['missing translation'] }] };
  const blocked = await scheduler('sessions.review', review);
  assert.equal(blocked.ok, false); assert.match(blocked.error, /维度门|dimension/i);
  assert.equal(merged.length, 2, 'scheduler identity does not bypass a red dimension gate');
  assert.equal(cleared.length, beforePassed + 1, 'failed acceptance does not clear red gate evidence');
  delete session.dimensionGates;
  const board = await runAsHuman(() => sessionsHost['sessions.review'](ctx, review, { initiatedBy: 'human' }));
  assert.equal(board.ok, true); assert.equal(board.commit, 'merged-sha'); assert.equal(merged.length, 3);
  const forged = await invoke('sessions.review', { ...review, initiatedBy: 'human' });
  assert.equal(forged.ok, false, 'public arguments cannot impersonate trusted board invocation');
  assert.equal(merged.length, 3);
  const { nextBoardItem } = await import(pathToFileURL(compile('shared/boardNext.ts')));
  delete session.worktreePath; delete session.worktreeBranch; delete session.reviewDeferred;
  ctx.sessions.setPhase = (_, phase) => { session.phase = phase; };
  ctx.sessions.setArchived = (_, archived) => { session.archived = archived; };
  await runAsHuman(() => sessionsHost['sessions.review'](ctx, review, { initiatedBy: 'human' }));
  assert.equal(acceptances.at(-1).actor, 'human');
  assert.equal(session.archived, true);
  const outcome = () => nextBoardItem({ ...session, acceptanceLog: acceptances }).state;
  assert.equal(outcome(), 'accepted');
  session.phase.ts++;
  assert.equal(outcome(), 'archived', 'a later manual phase cannot borrow an earlier acceptance');
  session.archived = false;
  session.phase = { value: 'needs_you', ts: Date.now() };
  assert.ok((await scheduler('sessions.review', review)).ok);
  assert.equal(acceptances.at(-1).actor, 'scheduler');
  assert.equal(outcome(), 'verified');
  assert.equal(notices.length, 2, 'only successful scheduler merges emit scheduler notifications');
  assert.equal(confirmations.length, 0, 'scheduler integration adds no model or human confirmation');
  console.log('review-approval: bound scheduler integration, board identity, red gates and acceptance notes passed');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
