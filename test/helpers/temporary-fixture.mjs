import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createTemporaryFixture(prefix, { workspaceRoot } = {}) {
  if (!/^[a-z\d][a-z\d-]*-$/i.test(prefix)) throw new Error('Invalid temporary fixture prefix');
  const root = workspaceRoot
    ? path.join(fs.realpathSync.native(workspaceRoot), '.tmp')
    : fs.realpathSync.native(os.tmpdir());
  if (workspaceRoot) fs.mkdirSync(root, { recursive: true });
  if (path.relative(root, fs.realpathSync.native(root))) throw new Error(`Linked temporary fixture root: ${root}`);
  const directory = fs.mkdtempSync(path.join(root, prefix));
  const resources = new AsyncDisposableStack();
  resources.defer(async () => {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, fs.realpathSync.native(directory))) {
      throw new Error(`Temporary fixture directory was replaced: ${directory}`);
    }
    await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  return {
    path: directory,
    defer: release => resources.defer(release),
    [Symbol.asyncDispose]: () => resources.disposeAsync()
  };
}
