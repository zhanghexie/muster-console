/**
 * 夹具用的 import 改写器：按 TypeScript AST 处理**顶层相对 import**，
 * 真实模块交给调用方的 compile()，其余模块按 import 子句里实际出现的名字生成 .mjs 桩。
 *
 * 为什么不用正则：`/import \{ buildCatalogHostTools \}[^;]+;/` 这类写法在源码
 * 增加一个具名导入（`{ buildCatalogHostTools, catalogHostTool }`）时静默失配，
 * 于是桩不生效、测试报 MODULE_NOT_FOUND 或加载真实重模块。AST 改写只看
 * 模块名与导入名，导入名单变化只会走到「桩缺该名字」的明确报错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

/** 顶层 import 的 { spec, names, defaultName, namespaceName, start, end }（跳过 `import type` 与无子句 import）。 */
export function readModuleImports(file) {
  const text = fs.readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const imports = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const spec = statement.moduleSpecifier.text;
    const names = [];
    let namespaceName = null;
    if (clause.namedBindings) {
      if (ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (element.isTypeOnly) continue;
          names.push((element.propertyName ?? element.name).text);
        }
      } else {
        namespaceName = clause.namedBindings.name.text;
      }
    }
    imports.push({
      spec,
      names,
      defaultName: clause.name?.text ?? null,
      namespaceName,
      start: statement.moduleSpecifier.getStart(source) + 1,
      end: statement.moduleSpecifier.getEnd() - 1
    });
  }
  return { text, imports };
}

function replaceSpecifiers(text, imports, resolve) {
  let output = text;
  for (const entry of [...imports].sort((a, b) => b.start - a.start)) {
    if (!entry.spec.startsWith('.')) continue;
    const next = resolve(entry.spec);
    if (!next || next === entry.spec) continue;
    output = output.slice(0, entry.start) + next.replace(/'/g, "\\'") + output.slice(entry.end);
  }
  return output;
}

function writeStubModule({ dir, spec, index, behaviour, imports, label }) {
  const requested = imports.filter(entry => entry.spec === spec);
  const lines = [...(behaviour.preamble ?? [])];
  for (const entry of requested) {
    if (entry.namespaceName) {
      throw new Error(`[${label}] '${spec}' 用 namespace import（import * as ${entry.namespaceName}）；夹具不支持，请改用具名导入或补真实模块`);
    }
    if (entry.defaultName) {
      throw new Error(`[${label}] '${spec}' 用 default import（${entry.defaultName}）；夹具不支持，请补真实模块或改用具名导入`);
    }
    for (const name of entry.names) {
      const expression = behaviour.values[name];
      if (!expression) {
        throw new Error(`[${label}] registry 从 '${spec}' 导入了 '${name}'，但夹具没有对应行为；请在 stubModules['${spec}'].values 里补上，或把它登记为真实模块`);
      }
      lines.push(`export const ${name} = ${expression};`);
    }
  }
  const base = spec.split('/').filter(Boolean).pop().replace(/[^\w.-]/g, '_');
  const file = path.join(dir, `stub-${index}-${base}.mjs`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

/**
 * 改写 file 的顶层相对 import：
 * - realModules: { specifier: 'src 相对路径' | 已编译的绝对路径 } → file URL
 * - stubModules: { specifier: { preamble?: string[], values: { 名字: JS 表达式 } } } → 生成桩 .mjs
 * 未登记的相对依赖直接报错（避免静默加载真实重模块或落到 MODULE_NOT_FOUND）。
 */
export function rewriteImports({ file, compile, realModules = {}, stubModules = {}, stubDir, label = path.basename(file) }) {
  const { text, imports } = readModuleImports(file);
  const stubFiles = new Map();
  const missing = [];
  const rewritten = replaceSpecifiers(text, imports, spec => {
    const real = realModules[spec];
    if (real) return pathToFileURL(path.isAbsolute(real) ? real : compile(real)).href;
    const behaviour = stubModules[spec];
    if (!behaviour) {
      missing.push(spec);
      return null;
    }
    if (!stubFiles.has(spec)) {
      stubFiles.set(spec, writeStubModule({ dir: stubDir, spec, index: stubFiles.size, behaviour, imports, label }));
    }
    return pathToFileURL(stubFiles.get(spec)).href;
  });
  if (missing.length) {
    throw new Error(`[${label}] 未登记的相对依赖: ${[...new Set(missing)].join(', ')}；请在 realModules（真实源码）或 stubModules（桩）里登记`);
  }
  return rewritten;
}
