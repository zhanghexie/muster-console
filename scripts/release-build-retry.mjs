import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const transientCodes = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const downloadRetryDelays = [4_000, 12_000];
const dmgDetachBusy = /\bDMGError: Unable to detach device cleanly: hdiutil:[^\r\n]*\bResource busy\b/i;

export async function retryDownload(attempt, name, pause = delay) {
  for (let index = 0; ; index++) {
    try {
      return await attempt(index);
    } catch (error) {
      const wait = downloadRetryDelays[index];
      if (wait === undefined || ![error, error?.cause].some(failure =>
        transientCodes.has(failure?.code) || transientStatuses.has(failure?.status))) throw error;
      console.warn(`[release download] ${name} failed temporarily. Retrying in ${wait / 1_000}s.`);
      await pause(wait);
    }
  }
}

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio: ['inherit', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      process.stdout.write(chunk);
      stdout = (stdout + chunk).slice(-64_000);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk).slice(-64_000);
    });
    child.once('error', reject);
    child.once('close', status => resolve({ status, output: `${stdout}\n${stderr}` }));
  });
}

function bundledNpm() {
  const directory = path.dirname(process.execPath);
  // setup-node supplies npm beside Node. Run its JS directly to avoid a
  // platform shell or the Windows npm.cmd launcher.
  return process.platform === 'win32'
    ? path.join(directory, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : path.join(directory, 'npm');
}

export function installReleaseDependencies(args, { run = runNode, pause, npm = bundledNpm() } = {}) {
  return retryDownload(async () => {
    const result = await run([npm, 'ci', ...args]);
    if (result.status === 0) return;
    const codes = new Set(Array.from(result.output.matchAll(/^npm (?:error|ERR!) code (\S+)[ \t]*\r?$/gmi), match => match[1]));
    const code = result.status !== null && codes.size === 1 ? [...codes][0] : undefined;
    const status = /^E\d{3}$/.test(code ?? '') ? Number(code.slice(1)) : undefined;
    throw Object.assign(new Error('npm ci failed.'), { code, status, exitCode: result.status ?? 1 });
  }, 'npm ci', pause);
}

function verifyPackagedApp(app) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', app], { stdio: 'inherit' });
}

export async function buildMacReleaseInstallers(args, {
  app, env = process.env, run = runNode, pause = delay, verify = verifyPackagedApp,
} = {}) {
  const result = await run(args, env);
  if (!app || args.includes('--prepackaged') || !result.status || !dmgDetachBusy.test(result.output)) {
    return result.status ?? 1;
  }

  // electron-builder already assembled and signed this app before dmgbuild ran.
  // Its public --prepackaged argument skips assembly and signing on the retry.
  const bundle = path.resolve(app);
  verify(bundle);
  console.warn('[mac package] The DMG volume was busy. Retrying from the verified app in 5s.');
  await pause(5_000);
  const retry = await run([...args, '--prepackaged', bundle], env);
  return retry.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [operation, ...args] = process.argv.slice(2);
  try {
    if (operation === 'npm-ci') {
      await installReleaseDependencies(args);
    } else if (operation === 'mac' && process.platform === 'darwin') {
      process.exitCode = await buildMacReleaseInstallers([bundledNpm(), 'exec', '--', 'electron-builder', ...args], {
        app: process.env.MUSTER_RELEASE_MAC_APP,
      });
    } else {
      throw new Error('Use npm-ci [options] or mac <electron-builder options> on macOS.');
    }
  } catch (error) {
    console.error(`[release build] ${error.message}`);
    process.exitCode = error.exitCode ?? 1;
  }
}
