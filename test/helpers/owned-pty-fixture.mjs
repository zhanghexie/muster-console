import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execute } from './execute.mjs';
import { createSharedCompiler } from './shared-compile.mjs';

const require = createRequire(import.meta.url);

export function readPtyRecords(file) {
  if (!fs.existsSync(file)) return [];
  const contents = fs.readFileSync(file, 'utf8');
  const end = contents.lastIndexOf('\n');
  return end < 0 ? [] : contents.slice(0, end).split('\n').map(line => JSON.parse(line));
}

export async function runPtyFixtureChild(testUrl, marker, { executable = process.execPath, args = [], env = process.env, timeoutMs = 35000 } = {}) {
  const result = await execute(executable, [fileURLToPath(testUrl), ...args], { env, timeoutMs });
  assert.equal(result.timedOut, false, `${marker} timed out:\n${result.out}`);
  assert.equal(result.code, 0, result.out);
  assert.doesNotMatch(result.out, /AttachConsole failed/i, 'teardown must not enumerate a dead Windows console');
  assert.ok(result.out.includes(marker), result.out);
  process.stdout.write(result.out);
}

export async function loadOwnedPtyFixture(resources, compiledDir) {
  const compile = createSharedCompiler(process.cwd(), compiledDir);
  const load = file => import(pathToFileURL(compile(file)).href);
  const shim = path.join(compiledDir, 'node_modules', 'node-pty');
  fs.mkdirSync(shim, { recursive: true });
  fs.writeFileSync(path.join(shim, 'package.json'), '{"main":"index.cjs"}');
  fs.writeFileSync(path.join(shim, 'index.cjs'), `exports.spawn=require(${JSON.stringify(require.resolve('node-pty'))}).spawn;`);
  if (process.versions.electron) {
    const scope = pathToFileURL(compiledDir + path.sep).href;
    const electronStub = pathToFileURL(path.join(compiledDir, 'node_modules', 'electron', 'index.cjs')).href;
    const hook = registerHooks({
      resolve(specifier, context, next) {
        return next(specifier === 'electron' && context.parentURL?.startsWith(scope) ? electronStub : specifier, context);
      }
    });
    resources.defer(() => hook.deregister());
  }
  const { createOwnedInteractivePty } = await load('main/pty/interactiveOwner.ts');
  const { PtyManager, disposePtyAsync } = await load('main/pty/manager.ts');
  const createOwner = options => createOwnedInteractivePty({ koffiPath: require.resolve('koffi'), ...options });
  const createManager = (lifetime, create = createOwner) => {
    const manager = new PtyManager(() => null, create);
    lifetime.defer(() => manager.killAllAndWait());
    return manager;
  };
  return { load, pty: require('node-pty'), createManager, createOwner, disposePtyAsync };
}
