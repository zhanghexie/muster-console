import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-safety-'));
try {
  const compile = createSharedCompiler(root, tmp);
  const entryPath = compile('main/agentSession/host/approvals.ts');
  // base 的替身按真实 base.ts 的导出清单生成（产品新增/删除导出时不再靠手改清单跟进）；
  // 本用例只验审批与策略判定，横切落盘/推送一律空实现
  const baseExports = [...fs.readFileSync(path.join(root, 'src/main/agentSession/host/base.ts'), 'utf8')
    .matchAll(/^export (async )?function (\w+)/gm)]
    .map(([, isAsync, name]) => isAsync ? `export const ${name}=async()=>undefined;` : `export const ${name}=()=>{};`);
  fs.writeFileSync(path.join(tmp, 'main/agentSession/host/base.mjs'), baseExports.join(' '));
  // 只替工具定义查表（真源在 shared/hostTools）；权限档取 meta 里 browser.run 的 'browser'
  fs.writeFileSync(path.join(tmp, 'main/agentSession/tools/catalogHostTools.mjs'), [
    "export const CATALOG_HOST_TOOL_IDS=['browser.run'];",
    "export const catalogHostTool=(ctx,id)=>({id,label:id,description:'',parameters:{},permissionClass:'browser',resultFormat:'execute-result-json',execute:async()=>({ok:false,error:'catalog tool stub'})});",
    "export const buildCatalogHostTools=(ctx)=>CATALOG_HOST_TOOL_IDS.map(id=>catalogHostTool(ctx,id));"
  ].join('\n'));
  const { decideToolCallPermission } = await import(pathToFileURL(compile('main/agentSession/tools/policy.ts')).href);
  const autoPolicy = command => decideToolCallPermission({ mode:'auto', planExecuting:false, engineToolName:'bash', input:{command}, cwd:tmp, hostToolIds:[], hostClassOf:()=> 'shell', userRules:[] });
  assert.equal(autoPolicy('git push origin main').decision,'auto');
  assert.equal(autoPolicy('npm test && echo done').decision,'auto');
  const { handleApprovalRequest, respondApproval } = await import(pathToFileURL(entryPath).href);
  const entry = { sessionId:'s', workspaceId:'ws', runtimeId:'pi', cwd:tmp, mode:'default', planExecuting:false, planAllowedPrompts:[],
    messages:[], activeApproval:null, assistant:{parts:[]}, toolset:{hostTools:[],hostClassOf:()=> 'shell'}, activeTurnStartedAt:1 };
  const host = { entries:new Map([['s',entry]]), subagentApprovals:new Map(), ctx:{sessions:{get:()=>({configurePermissions:true})}} };
  for (const command of ['git push origin main','npm test','echo a > output']) {
    assert.equal((await handleApprovalRequest(host,entry,{toolName:'bash',toolCallId:command,input:{command}})).approved,true);
    assert.equal(entry.activeApproval,null);
  }
  entry.mode='ask';
  assert.equal((await handleApprovalRequest(host,entry,{toolName:'bash',toolCallId:'deny',input:{command:'npm install'}})).approved,false);
  entry.mode='default';
  const pending=handleApprovalRequest(host,entry,{toolName:'write',toolCallId:'outside',input:{path:path.join(tmp,'..','outside'),content:'x'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(entry.activeApproval,'directory permission remains human controlled');
  respondApproval(host,'s',entry.activeApproval.approvalId,false);
  assert.equal((await pending).approved,false);
  console.log('ok gui-worker-safety-gates');
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
