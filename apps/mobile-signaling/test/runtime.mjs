import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));
const runtime = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));

/** Start the production routes in Workerd. Optional instrumentation only exists in the test entry. */
export async function startLocalRendezvous(key, { observe = false, hosted = false, registrationLimit } = {}) {
  const options = observe ? {
    stdin: { resolveDir: appDirectory, loader: 'ts', contents: `
      import worker, { HostSignaling as ProductionHost } from './src/index';

      export class HostSignaling extends ProductionHost {
        private readonly generation = crypto.randomUUID();
        protected override readonly answerTimeoutMs = 1_500;
        generationForTest() { return this.generation; }
      }

      export default {
        fetch(request, env) {
          const url = new URL(request.url);
          if (url.pathname === '/test/generation') {
            return env.HOSTS.getByName(url.searchParams.get('host')).generationForTest()
              .then(id => new Response(id));
          }
          return worker.fetch(request, env);
        },
      };
    ` }
  } : { entryPoints: ['src/index.ts'] };
  const bundle = await build({
    ...options, absWorkingDir: appDirectory, bundle: true, write: false, target: 'es2022',
    format: 'esm', platform: 'neutral', external: ['cloudflare:workers']
  });
  const simulator = new Miniflare({
    host: '127.0.0.1', port: 0,
    workers: [{
      config: {
        name: runtime.name, compatibilityDate: runtime.compatibility_date,
        manifest: { mainModule: 'signaling.mjs', modulesRoot: appDirectory, modules: {
          'signaling.mjs': { type: 'esm', contents: bundle.outputFiles[0].text }
        } },
        env: {
          ...(key ? { MUSTER_MOBILE_RENDEZVOUS_KEY: { type: 'text', value: key } } : {}),
          MUSTER_MOBILE_HOSTED: { type: 'text', value: hosted ? '1' : '0' },
          HOSTS: { type: 'durable-object', worker: runtime.name, exportName: 'HostSignaling' },
          ...Object.fromEntries(runtime.ratelimits.map(({ name, namespace_id, simple }) => [name, {
            type: 'rate-limit', namespace: namespace_id, simple: { ...simple, limit: registrationLimit ?? simple.limit }
          }]))
        },
        exports: { HostSignaling: { type: 'durable-object', storage: 'sqlite' } }
      },
      dev: { rootPath: appDirectory, unsafeRegisterWorker: true }
    }]
  });
  try {
    return { origin: (await simulator.ready).origin, close: () => simulator.dispose() };
  } catch (error) {
    await simulator.dispose();
    throw error;
  }
}
