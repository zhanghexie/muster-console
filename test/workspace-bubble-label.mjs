/**
 * 工作区对话按钮实时文案与图标单测。
 * 运行: node test/workspace-bubble-label.mjs
 * 注：workspaceBubbleLabel.ts 迁移 i18n 后带相对依赖（shared/i18n），
 * 用 createSharedCompiler 编译入口+依赖（i18next 用临时 shim）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-bubble-label-'));
const compile = createSharedCompiler(root, tmp);
const outFile = compile('renderer/src/panels/workspaceBubbleLabel.ts');
const mod = await import(pathToFileURL(outFile).href);

assert.deepEqual(
  mod.resolveBubbleStatus({ status: 'tool', text: ' 执行工具 run_tests… ' }),
  { text: '执行工具 run_tests…', icon: 'working' }
);
assert.deepEqual(
  mod.resolveBubbleStatus({ status: 'confirm', text: '等你回答' }),
  { text: '等你回答', icon: 'waiting' }
);
assert.deepEqual(
  mod.resolveBubbleStatus({ status: 'error', text: '请求失败' }),
  { text: '操作失败', icon: 'error' }
);
assert.equal(mod.resolveBubbleStatus({ status: 'streaming', text: '  ' }), undefined);
assert.equal(mod.resolveBubbleStatus({ status: 'idle', text: '待命' }), undefined);
assert.equal(mod.resolveBubbleStatus(), undefined);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('workspace-bubble-label: ok');
