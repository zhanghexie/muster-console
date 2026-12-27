import { constants, lstatSync, realpathSync, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SessionMeta } from '../../shared/types';
import type { DeliveryCandidate, DeliveryCheck, VersionedDelivery } from '../../shared/workerDelivery';
import type { AppContext } from '../context';
import { pathKey } from '../pathKey';
import { committedDeliveryArtifact } from '../git/deliveryArtifact';
import { requireSourceRoot, requireWorkspace, resolveRealPathInsideRoot } from '../workspacePaths';
import { readAgentMessageBody, readAgentMessageEntry } from '../metaAgent/messageStore';
import { deliveryDigest, safeArtifactPath, type EffectiveRequirements } from './deliveryRequirements';

const FILE_BUDGET = 256 * 1024;
const TOTAL_BUDGET = 1024 * 1024;
type Artifact = { text: string; fingerprint: string; validate?: () => void } | { missing: true } | { error: string };
interface CheckOptions {
  deadline?: AbortSignal;
  /** Ephemeral guards run at the synchronous registry commit. Never persist them with the checks. */
  snapshots?: Array<() => void>;
}

function checkedRoot(ctx: AppContext, row: SessionMeta): string {
  if (!row.workspaceId || !row.sourceRoot?.physicalPath) throw new Error('no source');
  const source = requireSourceRoot(requireWorkspace(ctx.config.get(), row.workspaceId), row.sourceRoot.rootId);
  if (pathKey(source.path) !== pathKey(row.sourceRoot.path)) throw new Error('source changed');
  return source.path;
}

async function snapshot(ctx: AppContext, row: SessionMeta, relative: string, remaining: number,
  candidates?: DeliveryCandidate[]): Promise<Artifact> {
  if (!safeArtifactPath(relative)) return { error: 'unsafe-path' };
  try {
    const source = checkedRoot(ctx, row);
    const sourcePath = await fs.realpath(source);
    if (pathKey(sourcePath) !== row.sourceRoot!.physicalPath) throw new Error('root changed');
    if (row.worktreePath) {
      const result = await committedDeliveryArtifact(row, candidates ?? [], relative, Math.min(FILE_BUDGET, remaining));
      if ('missing' in result && result.missing) return { missing: true };
      if (!result.data) return { error: result.error ?? 'unavailable' };
      if (checkedRoot(ctx, row) !== source || pathKey(await fs.realpath(source)) !== row.sourceRoot!.physicalPath) throw new Error('source changed');
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.data);
      if (text.includes('\0')) return { error: 'unsupported-encoding' };
      return { text, fingerprint: deliveryDigest([relative, result.blob]) };
    }
    const root = row.cwd || source;
    const physical = await fs.realpath(root);
    await resolveRealPathInsideRoot(source, root);
    // A task can start below its workspace root. Check the complete physical path as well as the submitted name.
    if (!safeArtifactPath(path.relative(sourcePath, path.join(physical, relative)).split(path.sep).join('/')))
      return { error: 'unsafe-path' };
    const abs = await resolveRealPathInsideRoot(physical, relative);
    let before: BigIntStats | undefined;
    try {
      let current = physical;
      for (const part of relative.split('/')) {
        current = path.join(current, part);
        const item = await fs.lstat(current, { bigint: true });
        if (item.isSymbolicLink()) return { error: 'linked-path' };
        before = item;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && pathKey(await fs.realpath(root)) === pathKey(physical)) {
        return { missing: true };
      }
      throw error;
    }
    if (!before?.isFile() || before.nlink !== 1n || !before.ino) return { error: 'unsafe-file' };
    if (before.size > Math.min(FILE_BUDGET, remaining)) return { error: 'size-limit' };
    const size = Number(before.size);
    const same = (after: BigIntStats) => before.dev === after.dev && before.ino === after.ino &&
      before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs && before.size === after.size &&
      after.nlink === 1n && after.isFile();
    const validate = () => {
      // The registry may wait behind an older rename. Guard only the bounded set of files already read.
      try {
        if (checkedRoot(ctx, row) === source && (row.cwd || source) === root &&
            pathKey(realpathSync.native(source)) === pathKey(sourcePath) &&
            pathKey(realpathSync.native(root)) === pathKey(physical) &&
            pathKey(realpathSync.native(abs)) === pathKey(abs) && same(lstatSync(abs, { bigint: true }))) return;
      } catch { /* disappeared or no longer an authorized path */ }
      throw new Error('stale_delivery: a file changed before the decision was committed.');
    };
    const handle = await fs.open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!same(await handle.stat({ bigint: true })) || pathKey(await fs.realpath(abs)) !== pathKey(abs)) return { error: 'changed' };
      const data = Buffer.alloc(size + 1);
      let read = 0;
      while (read < data.length) {
        const { bytesRead } = await handle.read(data, read, data.length - read, read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      if (read !== size || !same(await handle.stat({ bigint: true })) || !same(await fs.lstat(abs, { bigint: true })) ||
          checkedRoot(ctx, row) !== source || pathKey(await fs.realpath(root)) !== pathKey(physical)) return { error: 'changed' };
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, read));
      if (text.includes('\0')) return { error: 'unsupported-encoding' };
      return { text, fingerprint: deliveryDigest([relative, text]), validate };
    } finally { await handle.close(); }
  } catch { return { error: 'unavailable' }; }
}

function report(ctx: AppContext, row: SessionMeta, d: VersionedDelivery, remaining: number): Artifact {
  const ws = row.workspaceId!;
  if (!d.mail || d.mail.mailboxWorkspaceId !== ws) return { error: 'handoff-required' };
  try {
    const msg = readAgentMessageEntry(ws, d.mail.messageId);
    if (!msg || msg.from !== row.id || msg.to !== `orchestrator:${ws}` || msg.kind !== 'handoff' ||
        msg.receipt !== 'stored' || msg.meta?.deliveryScope !== (d.origin.remoteScope ?? 'local') ||
        (msg.meta?.deliveryRound !== undefined ? msg.meta.deliveryRound !== d.round ||
          msg.meta.deliveryRequirementsRef !== d.requirementsRef || msg.meta.deliveryExecutionId !== d.execution?.turnId
          : !d.linked)) return { error: 'unbound-mail' };
    const text = readAgentMessageBody('', ws, msg);
    if (Buffer.byteLength(text) > Math.min(FILE_BUDGET, remaining)) return { error: 'size-limit' };
    return { text, fingerprint: deliveryDigest([msg.id, text]) };
  } catch { return { error: 'mail-unavailable' }; }
}

/** A timed-out read retains its slot until the actual file operation has settled. */
const waiters = new Set<() => void>();
let running = 0;
export async function checkDelivery(ctx: AppContext, row: SessionMeta, d: VersionedDelivery,
  q?: EffectiveRequirements, candidate?: DeliveryCandidate[], options: CheckOptions = {}): Promise<DeliveryCheck[]> {
  if (!q?.criteria.length) return [];
  const signal = options.deadline ?? AbortSignal.timeout(10_000);
  return new Promise((resolve, reject) => {
    const expire = () => {
      waiters.delete(start);
      resolve(q.criteria.map(c => ({ id: c.id, required: c.required !== false, status: 'unchecked', checker: 1, reason: 'check-timeout' })));
    };
    const start = () => {
      waiters.delete(start);
      running++;
      void checkOwned(ctx, row, d, q, candidate, signal, options.snapshots).then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', expire);
        running--;
        waiters.values().next().value?.();
      });
    };
    if (signal.aborted) { expire(); return; }
    signal.addEventListener('abort', expire, { once: true });
    if (running >= 2) waiters.add(start); else start();
  });
}

async function checkOwned(ctx: AppContext, row: SessionMeta, d: VersionedDelivery,
  q: EffectiveRequirements, candidate: DeliveryCandidate[] | undefined, signal: AbortSignal,
  snapshots?: CheckOptions['snapshots']): Promise<DeliveryCheck[]> {
  const files = new Map<string, Artifact>();
  const checks: DeliveryCheck[] = [];
  let remaining = TOTAL_BUDGET;
  const artifact = async (id: string) => {
    const previous = files.get(id);
    if (previous) return previous;
    const file = q.artifacts.find(item => item.id === id);
    const result = id === 'handoff' ? report(ctx, row, d, remaining)
      : !file || row.worktreePath && !candidate?.length ? { error: 'artifact-unavailable' }
        : await snapshot(ctx, row, file.path, remaining, candidate);
    if ('text' in result) remaining -= Buffer.byteLength(result.text);
    files.set(id, result);
    return result;
  };
  for (const c of q.criteria) {
    signal.throwIfAborted();
    const basis = c.kind === 'review' || c.kind === 'candidate' || c.kind === 'receipt' ? c.kind :
      c.artifact === 'handoff' ? 'handoff' : row.worktreePath ? 'commit' : 'snapshot';
    const rowCheck: DeliveryCheck = { id: c.id, required: c.required !== false, status: 'unchecked', checker: 1, basis,
      ...(c.artifact && { artifact: c.artifact }) };
    checks.push(rowCheck);
    if (c.kind === 'review') {
      rowCheck.manual = true;
      rowCheck.reason = 'review-required';
    } else if (c.kind === 'candidate') {
      if (candidate?.length) {
        rowCheck.status = 'pass';
        rowCheck.fingerprint = deliveryDigest(candidate.map(c => [c.repository, c.sourceCommit]));
      } else rowCheck.reason = 'candidate-unavailable';
    } else if (c.kind === 'receipt') {
      if (c.receipt === 'turn.completed' && d.turn && d.turn.messageId === d.execution?.replyId) {
        rowCheck.status = d.turn.status === 'completed' ? 'pass' : 'fail';
        rowCheck.fingerprint = deliveryDigest(d.turn);
      } else if (c.receipt === 'handoff.stored' && d.mail && 'text' in await artifact('handoff')) {
        rowCheck.status = 'pass';
        rowCheck.fingerprint = deliveryDigest(d.mail.messageId);
      } else rowCheck.reason = 'trusted-receipt-unavailable';
    } else {
      const result = await artifact(c.artifact!);
      if ('error' in result) rowCheck.reason = result.error;
      else if ('missing' in result) {
        rowCheck.status = 'fail';
        rowCheck.reason = 'file-missing';
      } else {
        rowCheck.fingerprint = result.fingerprint;
        const match = c.kind === 'exists' || result.text.includes(c.literal!) === (c.kind === 'contains');
        rowCheck.status = match ? 'pass' : 'fail';
        if (!match) rowCheck.reason = c.kind === 'contains' ? 'literal-missing' : 'forbidden-literal';
      }
    }
  }
  signal.throwIfAborted();
  if (snapshots) for (const file of files.values()) if ('text' in file && file.validate) snapshots.push(file.validate);
  return checks;
}
