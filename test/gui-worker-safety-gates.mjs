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
  // base 的替身按真实 base.ts 的导出清单生成（产品新增/删除导出时不再靠手改清单跟进），
  // 且两种声明形态都认：`export function f` 与 `export const f = (…) => …`（源码改写法时不丢导出）。
  // 默认桩「调用即抛」：产品将来开始依赖某个 base 调用的返回值时，这里不会静默通过。
  // 登记为空实现的只有本用例不关心的横切副作用（持久化 / 推送 / 信号 / 注入队列）。
  const NOOP_BASE = new Set(['push', 'syncEntry', 'persistEntry', 'applySignal', 'applyInjectQueueChange']);
  const renderBaseStubs = (source) => {
    const found = [
      ...[...source.matchAll(/^export (async )?function (\w+)/gm)].map(([, isAsync, name]) => ({ name, isAsync: Boolean(isAsync) })),
      ...[...source.matchAll(/^export const (\w+)\s*=\s*(async\s+)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/gm)]
        .map(([, name, isAsync]) => ({ name, isAsync: Boolean(isAsync) }))
    ];
    return found.map(({ name, isAsync }) => (NOOP_BASE.has(name)
      ? `export const ${name}=${isAsync ? 'async ' : ''}()=>undefined;`
      : `export const ${name}=${isAsync ? 'async ' : ''}()=>{ throw new Error('unexpected base call: ${name}'); };`)).join('\n');
  };
  const baseStubs = renderBaseStubs(fs.readFileSync(path.join(root, 'src/main/agentSession/host/base.ts'), 'utf8'));
  for (const name of NOOP_BASE) {
    assert.match(baseStubs, new RegExp(`export const ${name}=(?:async )?\\(\\)=>undefined;`), `NOOP_BASE 里的 '${name}' 已不是 base.ts 的导出，删掉这条登记`);
  }
  fs.writeFileSync(path.join(tmp, 'main/agentSession/host/base.mjs'), baseStubs);
  // 生成器自检：const 形态同样被识别；登记之外的导出一旦被调用必须立刻抛错。
  const constForm = renderBaseStubs('export const probeProbe = async () => 1;\nexport function probeFn() {}\n');
  assert.match(constForm, /export const probeFn=\(\)=>\{ throw new Error\('unexpected base call: probeFn'\); \};/);
  assert.match(constForm, /export const probeProbe=async \(\)=>\{ throw new Error\('unexpected base call: probeProbe'\); \};/);
  const stubbedBase = await import('data:text/javascript,' + encodeURIComponent(baseStubs));
  assert.throws(() => stubbedBase.getDriver(), /unexpected base call: getDriver/);
  assert.equal(stubbedBase.push(), undefined, 'registered no-op stubs stay empty');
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
