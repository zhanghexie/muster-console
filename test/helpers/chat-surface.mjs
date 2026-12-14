import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** 与审计探针同款加载器：真实源码转译，仅在指定副本追加内部类 export */
export function loadAgentSessionStore() {
  const entry = 'src/renderer/src/chatSurface/agentSessionSurface.tsx';
  const overrides = { 'src/renderer/src/store.tsx': {}, 'src/renderer/src/sessionJump.ts': {} };
  const cache = new Map();
  const load = (abs) => {
    abs = path.resolve(abs);
    const rel = path.relative(root, abs).replaceAll('\\', '/');
    if (Object.hasOwn(overrides, rel)) return overrides[rel];
    if (cache.has(abs)) return cache.get(abs).exports;
    const module = { exports: {} };
    cache.set(abs, module);
    const source = fs.readFileSync(abs, 'utf8') + (rel === entry ? '\nexport { AgentSessionSurfaceStore as Store };' : '');
    const code = ts.transpileModule(source, {
      fileName: abs,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.React
      }
    }).outputText;
    const req = (spec) => {
      if (!spec.startsWith('.')) return require(spec);
      const base = path.resolve(path.dirname(abs), spec);
      const file = [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), base].find(
        (p) => fs.existsSync(p) && fs.statSync(p).isFile()
      );
      if (!file) throw new Error('missing dependency ' + spec);
      return /\.tsx?$/.test(file) ? load(file) : require(file);
    };
    new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
      req,
      module,
      module.exports,
      abs,
      path.dirname(abs)
    );
    return module.exports;
  };
  return load(path.join(root, entry)).Store;
}

export const delay = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const deferred = () => {
  let resolve;
  const promise = new Promise((a) => {
    resolve = a;
  });
  return { promise, resolve };
};
