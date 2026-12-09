/**
 * electron 桩：给「esbuild 把 src/main 打成 ESM，再在临时目录里 import」的测试用。
 *
 * 为什么需要它：esbuild 对 platform=node 的 `electron` 一律 external，产物里留下的
 * `import { … } from 'electron'` 由 Node 在运行期解析；而临时目录里的桩是**我们手写的**，
 * 少一个具名导出就是整条测试在解析期崩（`does not provide an export named 'webContents'`），
 * 与测试想验证的 IPC 行为无关。
 *
 * 所以导出名单不再手写：从**产物源码**静态扫描 `from "electron"` 的具名导入得到
 * （esbuild 输出已规范化为 `import { a, b as c } from "electron"`），源码新增 electron
 * 导入时桩自动跟上。语义仍要按名字登记 `behaviours`；没登记的名字退化为宽松代理桩，
 * 并在 stderr 打一行提示——既不静默假绿，也不把「夹具没跟上」升级成解析期崩溃。
 * 调用方必须接收返回值并断言 `unknown.length === 0`（新导出要么登记语义，要么显式确认
 * 它不该被调用），否则未登记集合会长期沉默。
 */
import fs from 'node:fs';
import path from 'node:path';

/** esbuild 产物的 electron 具名导入/再导出：返回被导入的**原名**集合（忽略 `as` 别名与 type 前缀） */
export function electronImportNames(source) {
  const pattern = /(?:import|export)\s*\{([^}]*)\}\s*from\s*["']electron["']/g;
  const names = new Set();
  for (const text of Array.isArray(source) ? source : [source]) {
    for (const match of text.matchAll(pattern)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0]?.replace(/^type\s+/, '').trim();
        if (name) names.add(name);
      }
    }
  }
  return names;
}

/** 递归读取目录下所有 JS/TS 源码（同一测试里可能有多个产物树，导出面要取并集） */
export function readModuleSources(dir) {
  const texts = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) texts.push(readModuleSources(full));
    else if (/\.(?:mjs|cjs|js|ts)$/.test(entry.name)) texts.push(fs.readFileSync(full, 'utf8'));
  }
  return texts.join('\n');
}

/** 宽松代理桩：可调用、可 new、任意属性都继续返回代理（未登记导出的兜底） */
const LOOSE_STUB = `const loose = (name) => new Proxy(function () {}, {
  get: (_target, key) => (typeof key === 'symbol' || key === 'then' ? undefined : loose(name + '.' + String(key))),
  apply: () => loose(name + '()'),
  construct: () => loose('new ' + name)
});`;

/**
 * 在 `<packageDir>` 写一个能被 `import { … } from 'electron'` 解析的 ESM 桩。
 *
 * @param packageDir 目标包目录（如 `<tmp>/node_modules/electron`）
 * @param options.source 产物源码（esbuild 输出），用于推导导出名单；可传多份（多个产物树取并集）
 * @param options.behaviours 导出名 → 表达式源码（需要的真实语义）
 * @param options.prelude 追加在生成文件头部的源码行（如 `import { EventEmitter } from 'node:events';`）
 * @returns {{ names: string[], unknown: string[] }} 全部导出名与退化为代理桩（未登记）的名字
 */
export function writeElectronStub(packageDir, { source, behaviours = {}, prelude = [], label = 'electron-stub' } = {}) {
  const names = [...electronImportNames(source)].sort();
  if (!names.length) throw new Error(`[${label}] 产物里没有从 'electron' 导入任何具名导出，检查扫描目标`);
  const unknown = names.filter((name) => !(name in behaviours));
  for (const name of Object.keys(behaviours)) {
    if (!names.includes(name)) throw new Error(`[${label}] behaviours 登记了 '${name}'，但产物并未从 electron 导入它`);
  }
  if (unknown.length) {
    console.error(`[${label}] 未登记语义的 electron 导出退化为宽松桩：${unknown.join(', ')}（源码新增导入时请在此登记 behaviours）`);
  }
  const body = [
    `// 生成文件，勿手改；导出名单来自产物扫描（test/helpers/electron-stub.mjs）。`,
    ...prelude,
    LOOSE_STUB,
    ...names.map((name) => `export const ${name} = ${behaviours[name] ?? `loose(${JSON.stringify(name)})`};`)
  ].join('\n');
  fs.mkdirSync(packageDir, { recursive: true });
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: 'electron', type: 'module', main: 'index.mjs' }));
  fs.writeFileSync(path.join(packageDir, 'index.mjs'), `${body}\n`);
  return { names, unknown };
}
