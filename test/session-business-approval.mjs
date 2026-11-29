import assert from 'node:assert/strict';
import { compileApprovalMethods } from './helpers/approval-fixture.mjs';
// Compile the actual service methods in isolation: no Electron lifecycle or real deletion.
const names = ['deletePermanently','integrateWorktree','approvalChanges','assertArchiveAllowed','isExecuting'];
let merged=0;
const collector=()=>({capture(){},finish:snapshot=>({snapshot}),clear(){}});
const Gate = compileApprovalMethods('src/main/sessions.ts', 'SessionsService', names, {
  sessionSubtreePostOrder: (rows,id) => rows.filter(row=>row.id===id),
  integrateSessionWorktree: async () => { merged++; return {merged:true}; },
  createSafetyGitEvidenceCollector: collector, assertTaskWorktreeOperationIdle: () => {}, assertSingleWorktreeGroup: () => {}
});
const gate=new Gate();
const row={id:'s',workspaceId:'ws',archived:true,type:'terminal',cwd:'/repo'};
gate.config={};gate.sessions=[row];gate.get=id=>gate.sessions.find(row=>row.id===id);gate.resolveWorkspaceId=()=> 'ws';gate.integrateCtx=()=>({});
let revision=1, deleted=0, release;
gate.approvalSnapshot=async(ids,options)=>JSON.stringify({ids,options,revision});
gate.close=()=>{deleted++;};
gate.nativeHistoryTarget=()=>undefined;
gate.markArchived=row=>{row.archived=true;};gate.broadcast=()=>{};
gate.businessApproval=async()=>new Promise(resolve=>{release=resolve;});
const pending=gate.deletePermanently(['s']);
await new Promise(resolve=>setImmediate(resolve));
assert.equal(deleted,0,'approval must precede actual service deletion');
release({allowed:false});await assert.rejects(pending,/denied/);assert.equal(deleted,0);
gate.businessApproval=async()=>{revision++;return {allowed:true,humanDecision:true};};
await assert.rejects(gate.deletePermanently(['s']),/changed/);assert.equal(deleted,0);
await assert.rejects(gate.integrateWorktree('s',{targetBranch:'main'}),/changed/);assert.equal(merged,0);
gate.businessApproval=async(ws,action,args,evidence,gitEvidence)=>{assert.equal(ws,'ws');assert.ok(evidence);assert.equal(gitEvidence.snapshot,evidence);assert.match(action,/sessions\./);return {allowed:true,humanDecision:true};};
await gate.deletePermanently(['s']);assert.equal(deleted,1);
await gate.integrateWorktree('s',{targetBranch:'main'});assert.equal(merged,1);
gate.businessApproval=async()=>{throw new Error('human action unexpectedly reviewed');};
gate.approvalSnapshot=async()=>{throw new Error('human action unexpectedly collected review evidence');};
await gate.deletePermanently(['s'], 'human');assert.equal(deleted,2, 'human deletion should execute without review');
await gate.integrateWorktree('s',{targetBranch:'main'}, 'human');assert.equal(merged,2, 'human acceptance should merge without review');
row.archived=false;
await assert.rejects(gate.deletePermanently(['s'], 'human'),/Only archived/, 'human deletion must still validate the target');
console.log('ok session-business-approval');
