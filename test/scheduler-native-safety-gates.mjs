/** Native Pi tools preserve directory boundaries and reject stale workspace scopes. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-native-safety-'));
const compile = createSharedCompiler(root, path.join(temp, 'compiled'));
const load = async name => import(pathToFileURL(compile(name)).href);
try {
  const { createSchedulerDirectoryExtension } = await load('main/agent/providers/directoryExtension.ts');
  const { META_AGENT_DIR, META_AGENT_TOOL_RULES } = await load('shared/metaAgent.ts');
  const { captureWorkspaceExecutionContext } = await load('main/workspaceExecutionContext.ts');
  const workspace = { id:'ws', name:'fixture', path:temp, controlRoot:temp, defaultRootId:'root', rootsRevision:1,
    roots:[{ id:'root', path:temp }] };
  const config = { workspaces:[workspace], activeWorkspaceId:'ws' };
  const context = captureWorkspaceExecutionContext(config, { id:'s', workspaceId:'ws', cwd:temp, sourceRoot:{rootId:'root',path:temp,cwd:temp} });
  let humans=0;
  const ctx = {config:{get:()=>config}, orchestrator: { requestUserQuestion: async () => { humans++; return { kind:'aborted' }; } }};
  let hook;
  createSchedulerDirectoryExtension(ctx,context)({on:(name,callback)=>{if(name==='tool_call') hook=callback;}});
  for (const command of ['npm test','git push origin main','echo a > out']) assert.equal((await hook({toolName:'bash',input:{command}}))?.block,undefined);
  fs.mkdirSync(path.join(temp, META_AGENT_DIR));
  fs.writeFileSync(path.join(temp, META_AGENT_DIR, META_AGENT_TOOL_RULES), JSON.stringify([
    { tool: 'bash', action: 'ask' }, { tool: 'write', action: 'deny' }
  ]));
  assert.equal((await hook({toolName:'bash',input:{command:'pwd'}}))?.block,undefined,'scheduler permissions do not enter manual mode');
  assert.equal(humans,0);
  assert.equal((await hook({toolName:'write',input:{path:path.join(temp,'inside'),content:'x'}})).block,true,'explicit deny preserved');
  fs.unlinkSync(path.join(temp, META_AGENT_DIR, META_AGENT_TOOL_RULES));
  assert.equal((await hook({toolName:'write',input:{path:path.join(temp,'..','outside'),content:'x'}})).block,true,'directory hard deny preserved');
  config.workspaces = [];
  assert.equal((await hook({toolName:'bash',input:{command:'pwd'}})).block,true,'stale directory scope preserved');
  console.log('ok scheduler-native-safety-gates');
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
