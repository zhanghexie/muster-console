/** 夹具根目录必须留在仓库内：编译产物的裸包 import 只沿父目录链解析 node_modules。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = createFixtureDirectory(root, 'shared-compile-fixture-dir-');
try {
  assert.equal(path.dirname(path.resolve(dir)), path.join(root, '.tmp'), 'fixture root stays inside the checkout');
  assert.ok(path.basename(dir).startsWith('shared-compile-fixture-dir-'), 'fixture root keeps its prefix');

  // 回归：根目录落 os.tmpdir() 时，编译产物里的裸包 import 解析不到仓库 node_modules
  // （`Cannot find package 'playwright-core' imported from /var/folders/…`，曾让 14 个离线测试全红）。
  const compiled = createSharedCompiler(root, path.join(dir, 'compiled'));
  assert.ok(fs.existsSync(compiled('main/browser/agentTools.ts')), 'compiled main/browser graph lands in the fixture');
  const probe = path.join(dir, 'compiled', 'bare-package-probe.mjs');
  fs.writeFileSync(probe, "export { chromium } from 'playwright-core';\n");
  const { chromium } = await import(pathToFileURL(probe).href);
  assert.equal(typeof chromium.launch, 'function', 'compiled fixtures inside the checkout resolve repository node_modules');

  // 断言失败不会走测试自己的 finally；进程退出兜底必须删掉残留目录。
  // 所有夹具共用单个 exit handler：否则每个夹具都注册一个，线程上夹具多了会撞 MaxListeners 警告。
  const child = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { createFixtureDirectory } from ${JSON.stringify(pathToFileURL(path.join(root, 'test/helpers/shared-compile.mjs')).href)};
    const dirs = Array.from({ length: 3 }, () => createFixtureDirectory(${JSON.stringify(root)}, 'exit-cleanup-probe-'));
    console.log(JSON.stringify({ dirs, exitListeners: process.listenerCount('exit') }));
  `], { encoding: 'utf8' }).trim();
  const { dirs, exitListeners } = JSON.parse(child);
  assert.equal(exitListeners, 1, 'all fixture directories share one exit handler');
  const asUrlPath = value => value.replaceAll('\\', '/');
  assert.equal(dirs.length, 3);
  for (const childDir of dirs) {
    assert.ok(asUrlPath(childDir).startsWith(`${asUrlPath(path.join(root, '.tmp'))}/`), 'child fixture root stays inside the checkout');
    assert.equal(fs.existsSync(childDir), false, 'fixture directories are removed when the process exits');
  }
  console.log('shared-compile fixture root: inside checkout, resolves node_modules, one exit handler removes all on exit');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
