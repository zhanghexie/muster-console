import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { t } from '../../shared/i18n';
import type { SessionMeta } from '../../shared/types';
import { defaultRootFor } from '../../shared/workspaceRoots';
import { gitCommandArgs, gitCommandEnvironment } from '../git/gitEnvironment';
import { resolveRepoIdentity } from '../git/repoIdentity';
import { beginTaskWorktreeOperation, taskWorktreeOwnership } from '../git/worktreeTaskOperation';
import { requireWorkspace, sourcePathKey } from '../workspacePaths';
import { assertSessionTargetCurrent, type SessionTarget } from '../sessions/targets';
import { SshNotice } from '../sshWorkspace/profiles';

const exec = promisify(execFile);
export const objectName = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const MAX_BUNDLE = 16 * 1024 * 1024;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Never forward raw URLs, credentials, remotes pointing at local disks or ambiguous repository names. */
export function originId(value: string): string | undefined {
  const raw = value.trim();
  if (!raw || /[\s\\?#\x00-\x1f]/.test(raw) || /^[a-z]:/i.test(raw) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw)) return;
  const scp = !raw.includes('://') && /^(?:[^@/:]+@)?(\[[^\]]+\]|[^@/:]+):(.+)$/.exec(raw);
  let url: URL;
  try { url = new URL(scp ? 'ssh://' + scp[1] + '/' + scp[2] : raw); } catch { return; }
  if (!['ssh:', 'https:', 'http:', 'git:'].includes(url.protocol) || !url.hostname || /%/.test(url.pathname)) return;
  const host = url.hostname.toLowerCase();
  const port = url.port === (url.protocol === 'ssh:' ? '22' : url.protocol === 'git:' ? '9418' : '') ? '' : url.port;
  const repo = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
  if (!/^\/[^/]+(?:\/[^/]+)*$/.test(repo)) return;
  return digest(JSON.stringify([host, port, host === 'github.com' ? repo.toLowerCase() : repo]));
}

async function gitBytes(cwd: string, args: string[], maxBuffer = 1024 * 1024): Promise<Buffer> {
  const { stdout } = await exec('git', gitCommandArgs(args), {
    cwd, encoding: 'buffer', windowsHide: true, timeout: 30_000, maxBuffer,
    env: { ...gitCommandEnvironment(), GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
  });
  return stdout;
}
const git = async (cwd: string, args: string[]) => (await gitBytes(cwd, args)).toString('utf8').trim();

export interface Checkout {
  id: string;
  origin: string;
  head: string;
  target: SessionTarget;
}
export function assertDefaultCheckout(config: Parameters<typeof assertSessionTargetCurrent>[0], repo: Checkout): void {
  assertSessionTargetCurrent(config, repo.target);
  if (defaultRootFor(requireWorkspace(config, repo.target.workspaceId)).id !== repo.target.sourceRoot.rootId) {
    throw new SshNotice(t('工作区、仓库或设备已变化，请刷新后重试。'));
  }
}
export async function checkout(target: SessionTarget): Promise<Checkout> {
  try {
    const cwd = target.sourceRoot.path;
    const repo = await resolveRepoIdentity(cwd, [cwd]);
    if (!repo || repo.linked || sourcePathKey(repo.root) !== target.sourceKey) throw new Error();
    const origin = originId(await git(cwd, ['remote', 'get-url', 'origin']));
    const head = await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
    if (!origin || !objectName.test(head)) throw new Error();
    return { origin, head, target, id: digest(JSON.stringify([target.workspaceId, target.sourceRoot.rootId, target.sourceKey, origin])) };
  } catch {
    throw new SshNotice(t('请选择以 Git 仓库为默认源目录的工作区，确认已安装 Git 并配置网络 origin。'));
  }
}
export async function hasCommit(cwd: string, sha: string): Promise<boolean> {
  try { return objectName.test(sha) && await git(cwd, ['rev-parse', '--verify', sha + '^{commit}']) === sha; }
  catch { return false; }
}
export async function cleanCheckout(cwd: string): Promise<boolean> {
  // Opening a project creates the host's private directory. Ignore only its untracked contents.
  // A tracked edit (including one in that directory) still prevents a handoff.
  if (await git(cwd, ['status', '--porcelain', '--untracked-files=no'])) return false;
  return !(await gitBytes(cwd, ['ls-files', '-z', '--others', '--exclude-standard',
    '--exclude=/.muster/', '--directory', '--no-empty-directory'])).length;
}

/** Pin the checkout and branch at both ends. No caller-supplied directory, ref name or shell. */
export async function taskTree(session: SessionMeta, base: string): Promise<string> {
  const groups = session.worktreeGroups;
  const group = groups?.groups[0];
  const cwd = session.worktreePath;
  if (!cwd || session.archived || !group || groups!.groups.length !== 1 || groups?.borrowedFrom || group.repos.length ||
      group.baseCommit !== base || group.path !== cwd || !session.sourceRoot?.path || group.branch !== session.worktreeBranch ||
      !objectName.test(base)) throw new SshNotice(t('任务工作树已变化，请检查两端工作区。'));
  const repo = await resolveRepoIdentity(cwd, [session.sourceRoot.path]);
  if (!repo?.linked || sourcePathKey(repo.mainRepo) !== sourcePathKey(session.sourceRoot.path) ||
      sourcePathKey(repo.root) !== sourcePathKey(cwd) ||
      await git(cwd, ['symbolic-ref', 'HEAD']) !== 'refs/heads/' + group.branch) throw new SshNotice(t('任务工作树已变化，请检查两端工作区。'));
  return cwd;
}

export async function treeHead(session: SessionMeta, base: string): Promise<string> {
  const cwd = await taskTree(session, base);
  const head = await git(cwd, ['rev-parse', 'HEAD']);
  if (!objectName.test(head)) throw new Error('invalid task head');
  return head;
}

export interface DeviceResult { from: string; head: string; bundle?: string; dirty: boolean }
export async function exportResult(session: SessionMeta, base: string, from: string): Promise<DeviceResult> {
  const cwd = await taskTree(session, base);
  const head = await git(cwd, ['rev-parse', 'HEAD']);
  if (!objectName.test(from) || !objectName.test(head)) throw new Error('invalid task baseline');
  await git(cwd, ['merge-base', '--is-ancestor', base, from]);
  await git(cwd, ['merge-base', '--is-ancestor', from, head]);
  const dirty = !await cleanCheckout(cwd);
  if (head === from) return { from, head, dirty };
  // Only commits made in this task. Never scan or copy untracked files, .env, or local application state.
  const bytes = await gitBytes(cwd, ['bundle', 'create', '-q', '-', 'HEAD', '^' + from], MAX_BUNDLE);
  if (await treeHead(session, base) !== head) throw new Error('device task head changed');
  return { from, head, dirty, bundle: bytes.toString('base64') };
}

/** Import committed objects only. Fast-forward the coordinator's registered task branch, never its source checkout. */
export async function importResult(config: object, current: () => SessionMeta | undefined, base: string, result: DeviceResult): Promise<void> {
  const session = current();
  if (!session || !objectName.test(result.from) || !objectName.test(result.head)) throw new Error('invalid task result');
  const owner = taskWorktreeOwnership(session);
  const lock = beginTaskWorktreeOperation(config, session.id, 'device-result');
  let dir: string | undefined;
  try {
    const cwd = await taskTree(session, base);
    const repo = await resolveRepoIdentity(cwd, [session.sourceRoot!.path]);
    if (!repo) throw new Error('missing task repository');
    lock.holdRepository(sourcePathKey(repo.commonDir));
    const check = async () => {
      const live = current();
      if (!live || live.archived || taskWorktreeOwnership(live) !== owner || !await cleanCheckout(cwd) ||
          await treeHead(live, base) !== result.from) throw new SshNotice(t('本机任务树有新的改动，已保留远端结果，请核对后重试。'));
    };
    await check();
    if (result.head === result.from) return;
    const bytes = Buffer.from(result.bundle ?? '', 'base64');
    if (!bytes.length || bytes.length > MAX_BUNDLE) throw new Error('invalid bundle size');
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muster-result-'));
    const file = path.join(dir, 'changes.bundle');
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    if (await git(cwd, ['bundle', 'list-heads', file]) !== result.head + ' HEAD') throw new Error('invalid bundle identity');
    await git(cwd, ['bundle', 'verify', file]);
    await git(cwd, ['-c', 'fetch.fsckObjects=true', '-c', 'core.hooksPath=' + dir, 'fetch', '--quiet', '--no-tags',
      '--no-write-fetch-head', '--no-auto-maintenance', '--no-recurse-submodules', '--', file, 'HEAD']);
    if (!await hasCommit(cwd, result.head)) throw new Error('missing result commit');
    await git(cwd, ['merge-base', '--is-ancestor', result.from, result.head]);
    await check();
    // Provisioning may have created ignored, machine-local files in the task tree.
    // A fast-forward must not overwrite one even when the remote branch tracks it.
    await git(cwd, ['-c', 'core.hooksPath=' + dir, 'merge', '--ff-only', '--no-edit',
      '--no-autostash', '--no-overwrite-ignore', result.head]);
    if (await treeHead(session, base) !== result.head) throw new Error('task branch did not advance');
  } finally {
    lock.release();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
}
