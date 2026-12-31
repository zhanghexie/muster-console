/** Catalog dispatch preserves direct business routing without generic approval dialogs. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-safety-'));
try {
  const compile = createSharedCompiler(root, tmp);
  const entry = compile('main/capabilities/executor.ts');
  const source = fs.readFileSync(path.join(root, 'src/main/capabilities/executor.ts'), 'utf8');
  for (const [, exports, name] of source.matchAll(/import \{ ([^}]+) \} from '\.\/hosts\/([^']+)';/g)) {
    fs.writeFileSync(path.join(tmp, `main/capabilities/hosts/${name}.mjs`), exports.split(',').map(x => `export const ${x.trim()} = {};`).join('\n'));
  }
  fs.writeFileSync(path.join(tmp, 'main/capabilities/hosts/themes.mjs'), `export const themesHost = {'themes.remove': (ctx,args) => {ctx.effects.push(args); return 'done';}};`);
  fs.writeFileSync(path.join(tmp, 'main/capabilities/hosts/sessions.mjs'), `export const sessionsHost = {'sessions.integrate': (ctx,args) => {ctx.effects.push(args); return 'done';}};`);
  fs.writeFileSync(path.join(tmp, 'main/capabilities/hosts/runtimes.mjs'), `export const runtimesHost = {'runtimes.update': (ctx,args) => {ctx.effects.push(args); return 'done';}};`);
  fs.writeFileSync(path.join(tmp, 'main/capabilities/hosts/services.mjs'), `export const servicesHost = {'automations.update': (ctx,args) => {ctx.effects.push(args); return 'done';}};`);
  const { executeTool: executeBoundTool } = await import(pathToFileURL(entry).href);
  const { runAsSchedulerTool } = await import(pathToFileURL(compile('main/agent/agentScope.ts')));
  const executeTool = (context, name, json, options = {}) =>
    runAsSchedulerTool(execution => executeBoundTool(context, name, json, { execution }), options);
  const catalog = await import(pathToFileURL(compile('main/capabilities/catalog.ts')).href);
  const effects = [];
  let confirms = 0;
  const ctx = { effects, resolveBubbleWorkspaceId: () => 'ws',
    ui: { confirm: async () => { confirms++; return { confirmed: true }; } },
    workspaces: { list: () => [] }, isOrchestratorBusy: () => true,
    themes: { list: () => [] }, sessions: { resolveSessionRef: () => { throw Error('missing'); }, list: () => [], get: () => null } };
  assert.equal((await executeTool(ctx, 'themes.run', JSON.stringify({ action: 'remove', params: { id: 'one' } }))).ok, true);
  assert.equal(effects.length, 1);
  assert.equal(confirms, 0);
  const before = effects.length;
  for (const [name, args] of [
    ['runtimes.run', { action: 'update', params: { id: 'fixture', scriptSource: 'export {}' } }],
    ['automations.run', { action: 'update', params: { automationId: 'fixture', prompt: 'new instructions' } }]
  ]) assert.equal((await executeTool(ctx, name, JSON.stringify(args))).ok, true);
  assert.equal(effects.length, before + 2);
  assert.equal(confirms, 0, 'catalog does not introduce a generic dangerous-tool dialog');
  console.log('ok capability-safety-gates');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
