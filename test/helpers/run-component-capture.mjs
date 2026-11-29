import path from 'node:path';
import { execute } from './execute.mjs';
import { acquireTestLease } from './lease.mjs';

const root = path.resolve(import.meta.dirname, '../..');

export async function runComponentCapture(args, { timeoutMs = 60_000 } = {}) {
  const release = acquireTestLease(root);
  try {
    const result = await execute(process.execPath, [
      '.agents/skills/ui-verification/scripts/capture-component.mjs', ...args
    ], { cwd: root, timeoutMs });
    (result.code === 0 ? process.stdout : process.stderr).write(result.out);
    if (result.timedOut) console.error(`Component capture exceeded ${timeoutMs}ms (fixture: ${args[args.indexOf('--fixture') + 1]}); the process tree was terminated.`);
    process.exitCode = result.code;
  } finally {
    release();
  }
}
