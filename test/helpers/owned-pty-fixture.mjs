import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execute } from './execute.mjs';
import { createSharedCompiler } from './shared-compile.mjs';

const require = createRequire(import.meta.url);

/**
 * Mirror the dev-build prep in src/main/pty/spawnHelper.ts for plain-node fixtures: npm's
 * macOS prebuild can ship spawn-helper without its execute bits, and node-pty then fails with
 * "posix_spawnp failed." The Electron main repairs it at startup; a node test process never
 * reaches that code, so the fixture repairs the same file before spawning.
 */
function prepareDarwinSpawnHelper() {
  if (process.platform !== 'darwin') return;
  const packageRoot = path.dirname(require.resolve('node-pty/package.json'));
  const candidates = [path.join(packageRoot, 'build', 'Release', 'spawn-helper'),
    ...(fs.existsSync(path.join(packageRoot, 'prebuilds'))
      ? fs.readdirSync(path.join(packageRoot, 'prebuilds')).map(name => path.join(packageRoot, 'prebuilds', name, 'spawn-helper'))
      : [])];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const stat = fs.statSync(file);
    if (!(stat.mode & 0o111)) fs.chmodSync(file, (stat.mode & 0o777) | 0o111);
    fs.accessSync(file, fs.constants.X_OK);
    return;
  }
}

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
  prepareDarwinSpawnHelper();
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
