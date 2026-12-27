import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import type { SessionMeta } from '../../shared/types';
import type { DeliveryCandidate } from '../../shared/workerDelivery';
import { pathKey } from '../pathKey';
import { resolveRealPathInsideRoot } from '../workspacePaths';
import { deliveryRepositoryKey } from './approvedIntegration';
import { gitCommandArgs, gitCommandEnvironment } from './gitEnvironment';
import { resolveRegisteredWorktree } from './repoIdentity';
import { taskWorktreeOwnership } from './worktreeTaskOperation';

const exec = promisify(execFile);

/** Read immutable bytes from the pinned source tree, without checkout, filters or lazy object downloads. */
export async function committedDeliveryArtifact(row: SessionMeta, candidates: DeliveryCandidate[], file: string, limit: number) {
  const tree = row.worktreePath, main = row.worktreeSource?.mainRepo;
  if (!tree || !main || !row.sourceRoot?.path) throw new Error('No owned task tree.');
  const nested = (row.worktreeRepoSet ?? []).filter(item => file.startsWith(item.path + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const branch = nested?.branch ?? row.worktreeBranch;
  const root = await resolveRealPathInsideRoot(tree, nested?.path || '.');
  const repository = await resolveRealPathInsideRoot(main, nested?.path || '.');
  await resolveRealPathInsideRoot(row.sourceRoot.path, repository);
  if (!branch || (await fs.lstat(root)).isSymbolicLink()) throw new Error('Task tree changed.');
  const ownership = taskWorktreeOwnership(row);
  const key = deliveryRepositoryKey(root, 'refs/heads/' + branch, ownership);
  const candidate = candidates.find(c => c.repository === key);
  if (!candidate || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(candidate.sourceCommit)) throw new Error('Unbound source.');
  const identity = await resolveRegisteredWorktree(root, [repository]);
  if (!identity?.linked || pathKey(identity.root) !== pathKey(await fs.realpath(root)) ||
      pathKey(await fs.realpath(identity.mainRepo)) !== pathKey(await fs.realpath(repository))) throw new Error('Repository changed.');
  const relative = nested ? file.slice(nested.path.length + 1) : file;
  const git = async (args: string[], maxBuffer: number) => (await exec('git',
    gitCommandArgs(['--no-replace-objects', '--literal-pathspecs', ...args]), {
      cwd: root, env: { ...gitCommandEnvironment(), GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      encoding: 'buffer', maxBuffer, timeout: 5000, windowsHide: true
    })).stdout;
  const entry = (await git(['ls-tree', '-z', candidate.sourceCommit, '--', relative], 4096)).toString('utf8');
  if (!entry) return { missing: true as const };
  const match = /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(entry);
  if (!match || match[2] !== relative) return { error: 'unsupported-git-entry' };
  const size = Number((await git(['cat-file', '-s', match[1]], 64)).toString().trim());
  if (!Number.isSafeInteger(size) || size < 0 || size > limit) return { error: 'size-limit' };
  const data = await git(['cat-file', 'blob', match[1]], size + 1);
  if (data.length !== size || taskWorktreeOwnership(row) !== ownership) throw new Error('Task tree changed.');
  return { data, blob: match[1] };
}
