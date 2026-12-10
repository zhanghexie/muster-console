/** Exercise the real registry filter: Codex GUI must retain widgets and memory. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { rewriteImports } from './helpers/import-stubs.mjs';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-toolset-'));
try {
  const compile = createSharedCompiler(process.cwd(), tmp);
  const ids = ['ui.render', 'ui.inspect', 'memory.search', 'memory.list', 'memory.note', 'memory.journal', 'memory.correct', 'memory.correctionStatus', 'memory.remember', 'sessions.setStatus'];
  const outputIds = ['workflow.submitOutput', 'workflow.readOutput'];
  // 真实模块走编译；其余按 registry.ts 实际 import 的具名导出开桩（名单变化不再是脆正则失配）。
  // 值写成 compile('…') 调用而非裸路径：test/helpers/impact.mjs 靠这类字面量计算影响面。
  const source = rewriteImports({
    file: path.join(process.cwd(), 'src/main/agentSession/tools/registry.ts'),
    compile,
    stubDir: tmp,
    realModules: {
      '../../../shared/agentRuntimeCapabilities': compile('shared/agentRuntimeCapabilities.ts'),
      '../../../shared/hostTools': compile('shared/hostTools/index.ts'),
      '../../../shared/workflowOutputTools': compile('shared/workflowOutputTools.ts'),
      './discovery': compile('main/agentSession/tools/discovery.ts')
    },
    stubModules: {
      './catalogHostTools': {
        preamble: [`const catalog = ${JSON.stringify([...ids, ...outputIds])}.map(id => ({ id, description: id, permissionClass: 'read' }));`],
        values: {
          buildCatalogHostTools: '() => catalog',
          catalogHostTool: '(_ctx, id) => catalog.find(tool => tool.id === id)'
        }
      },
      '../../expertFriendPolicy': { values: { EXPERT_GUI_TOOLS: 'new Set()', EXPERT_ONLY_TOOLS: '[]' } },
      './backgroundTasks': { values: { buildBgTaskTools: '() => []' } },
      './nodeRepl': { values: { buildNodeReplTools: '() => []' } },
      './identity': { values: { bindSessionHostTools: 'tools => tools' } }
    }
  });
  const output = path.join(tmp, 'registry.mjs');
  fs.writeFileSync(output, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
  const { buildSessionToolset } = await import(pathToFileURL(output));
  for (const runtimeId of ['codex-gui', 'pi', 'claude']) {
    const result = buildSessionToolset({}, { runtimeId });
    for (const id of ids) {
      assert.ok(result.hostTools.some(tool => tool.id === id), `${runtimeId} exposes ${id}`);
    }
    for (const id of outputIds) assert.ok(!result.hostTools.some(tool => tool.id === id));
  }
  for (const runtimeId of ['codex-gui', 'pi', 'claude', 'acp']) {
    const workflow = buildSessionToolset({}, { runtimeId, workflowOutput: true });
    for (const id of outputIds) assert.ok(workflow.hostTools.some(tool => tool.id === id), `${runtimeId} exposes ${id} to workflow sessions`);
  }
  const acp = buildSessionToolset({}, { runtimeId: 'acp' });
  assert.deepEqual(acp.hostTools.map(tool => tool.id), ids.filter(id => id.startsWith('memory.') || id === 'sessions.setStatus'));
  const denied = buildSessionToolset({}, { runtimeId: 'codex-gui', hostToolDeny: ['ui.render'], excludeHostTools: ['memory.note'] });
  assert.ok(!denied.hostTools.some(tool => ['ui.render', 'memory.note'].includes(tool.id)));
  console.log('ok: GUI tool registration, ACP boundary and deny filters');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
