import fs from 'node:fs';
import { writeJsonAtomicSync } from '../atomicJson';
import { t } from '../../shared/i18n';
import { AUTO_MERGE_POLICY_VERSION, type AutoMergeAttempt, type AutoMergePolicyChange, type WorkspaceAutoMergeSnapshot } from '../../shared/workspaceAutoMerge';

interface WorkspaceEntry {
  workspaceId: string;
  changes: AutoMergePolicyChange[];
  recent: AutoMergeAttempt[];
}

const HISTORY_LIMIT = 30;

/** Desktop-owned consent and a bounded audit of requests for automatic integration. */
export class WorkspaceAutoMergeStore {
  private workspaces?: WorkspaceEntry[];
  private readonly listeners = new Set<(snapshot: WorkspaceAutoMergeSnapshot) => void>();

  constructor(private readonly file: string, private readonly previousSettings?: string) {}

  private readFile(): { version: number; workspaces: WorkspaceEntry[] } {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !this.previousSettings) throw error;
      const legacy = JSON.parse(fs.readFileSync(this.previousSettings, 'utf8'));
      if (Array.isArray(legacy.workspaces)) {
        legacy.workspaces = legacy.workspaces.map(({ workspaceId, changes }: WorkspaceEntry) => ({ workspaceId, changes, recent: [] }));
      }
      return legacy;
    }
  }

  private read(): WorkspaceEntry[] {
    if (this.workspaces) return this.workspaces;
    try {
      const { version, workspaces } = this.readFile();
      if (version !== AUTO_MERGE_POLICY_VERSION || !Array.isArray(workspaces)) throw new Error('Invalid automation state');
      const seen = new Set<string>();
      this.workspaces = workspaces.map((entry: WorkspaceEntry) => {
        if (!entry || typeof entry.workspaceId !== 'string' || seen.has(entry.workspaceId) ||
            !Array.isArray(entry.changes) || !Array.isArray(entry.recent) || entry.changes.some((change, i) =>
              typeof change?.enabled !== 'boolean' || !Number.isSafeInteger(change.revision) ||
              change.revision <= (entry.changes[i - 1]?.revision ?? 0) || !Number.isFinite(change.changedAt))) {
          throw new Error('Invalid automation state');
        }
        seen.add(entry.workspaceId);
        return { ...entry, recent: entry.recent.map(attempt => {
          if (!attempt?.id || !Array.isArray(attempt.repositories)) throw new Error('Invalid integration history');
          return ['pending', 'manual'].includes(attempt.status)
            ? { ...attempt, status: 'failed' as const, reason: t('宿主重启，合入结果待核实。') }
            : attempt;
        }) };
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.workspaces = [];
      throw new Error(t('无法读取自动合入设置与记录。'), { cause: error });
    }
    return this.workspaces;
  }

  private entry(workspaceId: string): WorkspaceEntry {
    return this.read().find(entry => entry.workspaceId === workspaceId) ?? { workspaceId, changes: [], recent: [] };
  }

  policy(workspaceId: string): WorkspaceAutoMergeSnapshot['policy'] {
    return this.entry(workspaceId).changes.at(-1) ?? { enabled: true, revision: 0 };
  }

  snapshot(workspaceId: string): WorkspaceAutoMergeSnapshot {
    return structuredClone({ workspaceId, policy: this.policy(workspaceId), recent: this.entry(workspaceId).recent });
  }

  onChanged(listener: (snapshot: WorkspaceAutoMergeSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setEnabled(workspaceId: string, enabled: boolean, revision: number): WorkspaceAutoMergeSnapshot {
    const current = this.policy(workspaceId);
    if (typeof enabled !== 'boolean' || current.revision !== revision) throw new Error(t('自动合入设置已变化，请重新打开工作区设置。'));
    if (current.enabled === enabled) return this.snapshot(workspaceId);
    const entry = this.entry(workspaceId);
    return this.save({ ...entry, changes: [...entry.changes, { enabled, revision: revision + 1, changedAt: Date.now() }].slice(-HISTORY_LIMIT) });
  }

  record(workspaceId: string, attempt: AutoMergeAttempt): void {
    const entry = this.entry(workspaceId);
    const recent = [...entry.recent.filter(prior => prior.id !== attempt.id), structuredClone(attempt)]
      .sort((a, b) => b.startedAt - a.startedAt).slice(0, HISTORY_LIMIT);
    this.save({ ...entry, recent });
  }

  private save(entry: WorkspaceEntry): WorkspaceAutoMergeSnapshot {
    const next = [...this.read().filter(prior => prior.workspaceId !== entry.workspaceId), entry];
    try { writeJsonAtomicSync(this.file, { version: AUTO_MERGE_POLICY_VERSION, workspaces: next }); }
    catch (error) { throw new Error(t('无法保存自动合入设置与记录。'), { cause: error }); }
    this.workspaces = next;
    const snapshot = this.snapshot(entry.workspaceId);
    for (const listener of this.listeners) {
      try { listener(snapshot); }
      catch (error) { console.error('[auto-merge] workspace update failed', error); }
    }
    return snapshot;
  }
}
