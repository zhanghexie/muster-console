// Exercise actual scheduler turn orchestration with a file-writing provider fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createSharedCompiler} from './helpers/shared-compile.mjs';
import {acquireTestLease} from './helpers/lease.mjs';

const root = process.cwd(), releaseLease = acquireTestLease(root);
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp=fs.mkdtempSync(path.join(root,'.tmp','review-scheduler-acceptance-'));
const compiled=path.join(tmp,'compiled'), compile=createSharedCompiler(root,compiled);
const entry=compile('main/agent/orchestrator/turnExecution.ts');
const boundary = (rel, code) => {
  const file = path.join(compiled, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
};
boundary('main/agent/providers/piProvider.mjs','export const abortPiTurn=()=>{}; export const disposePiSessionResources=async()=>{}; export const runPiProvider=args=>globalThis.__reviewProvider(args);');
boundary('main/agent/orchestrator/nativeHarness.mjs', 'export const coreHandoverSeeds = () => []; export const runExternalHarness = () => { throw new Error("Expected Core provider"); };');
boundary('main/agent/orchestrator/planModes.mjs','export const bindModeController=()=>{}; export const updatePlanCard=()=>{};');
boundary('main/agent/orchestrator/turnGate.mjs','export const releaseTurnGate=()=>{};');
boundary('main/agent/orchestrator/memoryInjection.mjs','export const composeReadPathTurnText=async(_ctx,_bucket,_id,text)=>text;');
boundary('main/runtimeKernel/semanticOperations.mjs', `
  export const SemanticOperations = { activeCauses: () => [] };
  export const semanticOperationsFor = () => ({ fact: async () => {} });`);
boundary('main/turnChanges/runtime.mjs','export const turnChanges=()=>({begin:()=>globalThis.__unexpectedSchedulerCapture()});');
const {startTurn}=await import(pathToFileURL(entry));
const {workspaceRootUsesFor}=await import(pathToFileURL(compile('main/workspaceRootUses.ts')));
const {initialCompactBreakerState}=await import(pathToFileURL(compile('shared/compactBreaker.ts')));
const work=path.join(tmp,'work'); fs.mkdirSync(work);
const ws={id:'ws',name:'Review Fixture',path:work,controlRoot:work,defaultRootId:'root',rootsRevision:1,roots:[{id:'root',path:work}]};
const config={get:()=>({workspaces:[ws],activeWorkspaceId:'ws'})};
const bucket = { display: [], busy: false, resetPiOnNextSend: false, queue: [], mode: 'default', compactBreaker: initialCompactBreakerState() };
const events = [], notifications = [];
const target = path.join(work, 'changed.txt');
let captureCalls = 0;
globalThis.__unexpectedSchedulerCapture = () => {
  captureCalls++;
  throw new Error('Scheduler should not create a file change tracker');
};
globalThis.__reviewProvider = args => {
  assert.equal(workspaceRootUsesFor(config).list('ws').length, 1, 'provider still holds its execution roots');
  assert.equal(args.fileChanges, undefined);
  fs.writeFileSync(target, 'provider edit');
  args.assistant.content = 'completed';
};
const orchestrator = {
  ctx: { config, usage: { recordSessionActivity() {}, recordDispatchTurn() {} }, ui: { setBubble() {} },
    notify: { push: event => notifications.push(event) } },
  buckets: new Map([['ws', bucket]]), autoRetryTimers: new Map(), autoRetryAttempts: new Map(),
  emit: (name, event) => events.push({ name, ...event }), invalidatePiSession() {}, abortPendingAsk() {}, persistBucket() {},
  getThinkingLevel: () => null, scheduleTranscriptIndex() {}, maybeAutoCompact() {}, drainQueue() {}
};

try {
  await startTurn(orchestrator, bucket, 'ws', 'normal request');
  assert.equal(captureCalls, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), 'provider edit');
  assert.equal(bucket.busy, false);
  assert.equal(workspaceRootUsesFor(config).list('ws').length, 0);
  assert.ok(events.some(event => event.name === 'agent:done'));
  assert.equal(events.some(event => event.turnChanges), false);
  assert.equal(bucket.display.find(message => message.role === 'assistant')?.turnChanges, undefined);
  assert.equal(notifications.length, 0);
  console.log('scheduler writes and settles without starting or publishing file review');
} finally {
  delete globalThis.__unexpectedSchedulerCapture;
  delete globalThis.__reviewProvider;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  releaseLease();
}
