import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';

const scratch=path.resolve('.tmp');fs.mkdirSync(scratch,{recursive:true});
const temp=fs.mkdtempSync(path.join(scratch,'journal-host-binding-'));
try {
  const executor=fs.readFileSync('src/main/capabilities/executor.ts','utf8');
  const otherHosts=new Map([...executor.matchAll(/import \{([^}]+)\} from '\.\/hosts\/([^']+)'/g)]
    .filter(match=>match[2]!=='memory').map(match=>[match[2],match[1].split(',').map(s=>s.trim())]));
  const bundle=path.join(temp,'api.cjs');
  await build({stdin:{contents:`
    export {buildCatalogHostTools} from './src/main/agentSession/tools/catalogHostTools';
    export {executeTool} from './src/main/capabilities/executor';
    export {runAsAgentWorkspace,runAsSchedulerTool} from './src/main/agent/agentScope';
    export {setMemoryService} from './src/main/memory/serviceRef';
    export {readJournalDay,hasJournalForActor,writeJournal} from './src/main/memory/journal';
  `,resolveDir:process.cwd()},outfile:bundle,bundle:true,platform:'node',format:'cjs',packages:'external',plugins:[{
    name:'unrelated-services',setup(b){
      b.onResolve({filter:/^\.\/hosts\//},args=>{
        const name=args.path.slice('./hosts/'.length);
        if(args.importer.endsWith('executor.ts')&&otherHosts.has(name))return {path:name,namespace:'unused-host'};
      });
      b.onLoad({filter:/.*/,namespace:'unused-host'},args=>({contents:otherHosts.get(args.path).map(name=>`export const ${name}={};`).join('\n'),loader:'js'}));
      const stubs={
        'memory/curatorBindings':'export function bindMemoryCurator() {} export function memoryCurator(){throw Error("unused")}',
        'memory/knowledgeTools':'export function noteKnowledge(){throw Error("unused")} export function rememberKnowledge(){throw Error("unused")} export function correctKnowledge(){throw Error("unused")}',
        'git/identity':'export async function readGitIdentity(){return null}',
        'browser/turnShotCapture':'export function recordBrowserToolUse(){}',
        'extensions/safetyEvidence':'export function extensionSafetyEvidence(){throw Error("unused")}'
      };
      b.onResolve({filter:/memory\/curatorBindings$|memory\/knowledgeTools$|git\/identity$|browser\/turnShotCapture$|safety\/bindings$|extensions\/safetyEvidence$/},args=>{
        const key=Object.keys(stubs).find(key=>args.path.endsWith(key));return {path:key,namespace:'fixture'};
      });
      b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:stubs[args.path],loader:'js'}));
    }
  }]});
  const api=createRequire(import.meta.url)(bundle);
  const roots={one:path.join(temp,'one'),two:path.join(temp,'two')};
  const sessions={a:{id:'a',workspaceId:'one',cwd:roots.one},peer:{id:'peer',workspaceId:'one',cwd:roots.one},b:{id:'b',workspaceId:'two',cwd:roots.two},orphan:{id:'orphan'}};
  const ctx={sessions:{get:id=>sessions[id]},config:{get:()=>({activeWorkspaceId:'two',workspaces:Object.entries(roots).map(([id,root])=>({id,path:root}))})}};
  api.setMemoryService({queryKnowledge:async()=>[],knowledge:()=>({integrityIssues:()=>[],list:()=>({records:[]})})});
  const tools=api.buildCatalogHostTools(ctx),journal=tools.find(tool=>tool.id==='memory.journal');
  const input={topic:'身份回归',status:'已完成',problem:'GUI未绑定workspace ALS',points:['使用会话所属工作区']};
  const call=(id,args=input)=>journal.execute(args,{sessionId:id}).then(JSON.parse);
  // Actual GUI adapter -> actor binding -> executor session ALS -> host -> SQLite/Markdown.
  // No workspace ALS: this is the user-reported production path.
  const a=await call('a',{...input,workspaceId:'two',__actorSessionId:'b'});
  assert.equal(a.ok,true,JSON.stringify(a));assert.equal(a.result.saved,true);
  assert.equal(api.hasJournalForActor(roots.one,'a'),true);
  assert.equal(fs.existsSync(roots.two),false,'active UI workspace and forged arguments cannot redirect the write');
  assert.match(api.readJournalDay(roots.one,a.result.day).content,/身份回归/);
  const retry=await call('a');assert.equal(retry.result.entryId,a.result.entryId);
  const [same,other]=await Promise.all([
    api.runAsAgentWorkspace('two',()=>call('a')),
    call('b',{...input,topic:'另一区域'})
  ]);
  assert.equal(same.result.entryId,a.result.entryId,'session wins over stale workspace ALS');
  assert.equal(other.ok,true);assert.equal(api.hasJournalForActor(roots.two,'b'),true);
  const search=tools.find(tool=>tool.id==='memory.search');
  const recalled=JSON.parse(await search.execute({query:'身份回归',mode:'journal',workspaceId:'two'},{sessionId:'a'}));
  assert.equal(recalled.ok,true);assert.equal(recalled.result.hits.length,1);
  const receipts=new Map();
  for(const [topic,day] of [['第一条','2026-01-15'],['第二条','2026-01-15'],['日期范围外','2026-01-16']]){
    receipts.set(topic,api.writeJournal(roots.one,'a',{...input,topic,topicId:'cursor',problem:'journal-pagination'},new Date(`${day}T12:00:00`)));
  }
  const history=async args=>JSON.parse(await search.execute({mode:'history',query:'journal-pagination',...args},{sessionId:'a'}));
  const page=(await history({limit:1})).result.journal;
  assert.equal(page.hits[0].topic,'日期范围外');assert.ok(page.nextCursor);
  const after=(await history({limit:1,cursor:page.nextCursor})).result.journal;
  assert.equal(after.hits[0].topic,'第一条');assert.notEqual(after.nextCursor,page.nextCursor);
  const range={fromDate:'2026-01-15',toDate:'2026-01-15',topicId:'cursor'};
  const first=(await history({...range,limit:1})).result.journal;
  assert.equal(first.hits[0].topic,'第一条');assert.equal(first.truncated,true);assert.ok(first.nextCursor);
  const second=(await history({...range,cursor:first.nextCursor})).result.journal;
  assert.equal(second.hits[0].topic,'第二条');assert.equal(second.truncated,false);assert.equal(second.nextCursor,null);
  const multiple=(await history({...range,limit:5})).result.journal;
  assert.deepEqual(multiple.hits.map(hit=>hit.entryId),['第一条','第二条'].map(topic=>receipts.get(topic).entryId));
  assert.ok(multiple.hits.every(hit=>hit.revision===1&&hit.totalPoints===1));
  assert.equal(multiple.nextCursor,null);

  const invoke=(id,args,sessionId='a')=>tools.find(tool=>tool.id===id).execute(args,{sessionId}).then(JSON.parse);
  const target=multiple.hits[0];
  const readEntry=args=>invoke('memory.journalGet',{entryId:target.entryId,...args});
  const partial=await readEntry({maxChars:9});
  assert.equal(partial.ok,true,JSON.stringify(partial));
  assert.equal(partial.result.entryId,target.entryId);
  assert.equal(partial.result.revision,1);
  assert.equal(partial.result.date,'2026-01-15');
  assert.match((await readEntry({offset:partial.result.nextOffset})).error,/revision/);
  const tail=await readEntry({revision:partial.result.revision,offset:partial.result.nextOffset});
  assert.equal(tail.result.nextOffset,null);
  const entryText=partial.result.text+tail.result.text;
  assert.match(entryText,/第一条.*已完成/);
  assert.doesNotMatch(entryText,/第二条|muster-journal/);
  assert.match((await readEntry({offset:entryText.length+1,revision:1})).error,new RegExp(`totalChars=${entryText.length}`));
  assert.equal((await invoke('memory.journalGet',{entryId:target.entryId},'peer')).ok,true,'readable in the same workspace');
  assert.match((await invoke('memory.journalGet',{entryId:target.entryId},'b')).error,/当前工作区日志条目不存在/);
  assert.match((await invoke('memory.get',{id:target.entryId})).error,/2026-01-15.*host\.memory\.journalRead/);
  assert.match((await invoke('memory.get',{id:target.entryId},'b')).error,/host\.memory\.search.*host\.memory\.list/);
  assert.match((await invoke('memory.get',{id:'note:unknown'})).error,/host\.memory\.candidate/);
  assert.match((await invoke('memory.correct',{memoryId:'note:unknown',revision:1,problem:'问题',evidence:'依据'})).error,/host\.memory\.candidate/);
  const updated=await call('a',{...input,topic:target.topic,topicId:'cursor',problem:'changed journal-pagination',entryId:target.entryId,revision:1});
  assert.equal(updated.result.revision,2);
  assert.match((await readEntry({offset:partial.result.nextOffset,revision:1})).error,/当前 revision=2/);
  const legacyPath=path.join(roots.one,receipts.get('第一条').path);
  fs.appendFileSync(legacyPath,'\r\n## [旧式记录] 已完成\r\n- 问题：旧式查找\r\n- 要点：兼容范围\r\n');
  const legacy=(await history({query:'旧式查找',date:'2026-01-15'})).result.journal.hits[0];
  assert.equal(legacy.entryId,undefined,'legacy markdown receives an offset, never a generated ID');
  const legacyRead=await invoke('memory.journalGet',{date:legacy.day,offset:legacy.entryOffset});
  assert.match(legacyRead.result.text,/^## \[旧式记录\]/);
  assert.equal((await history({date:'2026-13-45'})).error,'日志日期必须为有效的YYYY-MM-DD');
  const wrongPagination=JSON.parse(await search.execute({query:'journal-pagination',mode:'journal',offset:1},{sessionId:'a'}));
  assert.match(wrongPagination.error,/nextCursor/);
  assert.match((await call('a',{...input,entryId:'00000000-0000-4000-8000-000000000000',revision:1})).error,/条目不存在.*entryId/);
  assert.match((await call('peer',{...input,entryId:a.result.entryId,revision:1})).error,/不属于当前会话/);
  for(const id of ['missing','orphan'])assert.equal((await call(id)).ok,false,'invalid actors fail closed');
  assert.equal((await call('b',{...input,entryId:a.result.entryId,revision:1})).ok,false,'other workspace cannot edit this entry');
  assert.equal((await call('a',{...input,points:{text:'wrong'}})).ok,false,'object points do not save');
  assert.equal((await call('a',{...input,points:[{text:'wrong'}]})).ok,false,'points must be strings');
  assert.equal((await api.executeTool(ctx,'memory.journal',JSON.stringify({...input,workspaceId:'one'}))).ok,false,'model workspace alone is not identity');
  const scheduled=await api.runAsAgentWorkspace('one',()=>api.runAsSchedulerTool(()=>api.executeTool(ctx,'memory.journal',JSON.stringify({...input,topic:'调度记录'}))));
  assert.equal(scheduled.ok,true);assert.equal(api.hasJournalForActor(roots.one,'scheduler:one'),true);
  console.log('memory-journal-host-binding: GUI adapter/executor writes and recalls; scope isolation, scheduler, malformed points passed');
} finally {
  assert.equal(path.dirname(path.resolve(temp)),scratch);
  assert.ok(path.basename(temp).startsWith('journal-host-binding-'));
  fs.rmSync(temp,{recursive:true,force:true});
}
