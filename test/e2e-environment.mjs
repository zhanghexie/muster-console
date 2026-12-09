/**
 * e2e 子进程环境工厂自测。
 * 回归：宿主 shell 带 ELECTRON_RUN_AS_NODE=1 时，Electron 子进程会退化为 Node，
 * 拒绝 Playwright 注入的调试开关（"Process failed to launch!"）。
 * 运行: node test/e2e-environment.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { e2eEnvironment } from './helpers/e2eEnvironment.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 剥离 ELECTRON_RUN_AS_NODE，同时保留其余父环境 ----
{
  const parent = { PATH: '/usr/bin', HOME: '/home/u', ELECTRON_RUN_AS_NODE: '1' };
  const env = e2eEnvironment(parent, 175_000);
  assert.equal('ELECTRON_RUN_AS_NODE' in env, false, '不得把 ELECTRON_RUN_AS_NODE 传给 Electron');
  assert.equal(env.PATH, '/usr/bin', '保留父环境 PATH');
  assert.equal(env.HOME, '/home/u', '保留父环境其他变量');
  assert.equal(parent.ELECTRON_RUN_AS_NODE, '1', '不得修改调用方的 parent 对象');
  console.log('ok: e2eEnvironment strips ELECTRON_RUN_AS_NODE');
}

// ---- 预算与构建模式仍然注入并覆盖父环境 ----
{
  const env = e2eEnvironment({ TEST_DEADLINE: 'stale', NODE_ENV_ELECTRON_VITE: 'production' }, 90_000);
  assert.equal(env.TEST_DEADLINE, '90000');
  assert.equal(env.NODE_ENV_ELECTRON_VITE, 'development');
  console.log('ok: e2eEnvironment injects deadline and build mode');
}

// ---- 接线：test:e2e 入口必须继续走这个工厂 ----
{
  const entry = fs.readFileSync(path.join(root, 'scripts/test-e2e.mjs'), 'utf8');
  assert.match(entry, /e2eEnvironment\(process\.env,/, 'scripts/test-e2e.mjs 必须用 e2eEnvironment 产生子进程环境');
  console.log('ok: test:e2e entry uses e2eEnvironment');
}
