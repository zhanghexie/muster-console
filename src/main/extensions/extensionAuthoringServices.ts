import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import path from 'node:path';
import type { WorkspaceInfo } from '../../shared/types';
import { requireSourceRoot } from '../../shared/workspaceRoots';
import type { ExtensionDiscoveredExtension, ExtensionListing } from '../../shared/extension';
import { SAMPLE_IDS } from './extensionSampleInstaller';
import { ExtensionDraftStore, type ExtensionDraftCreate } from './extensionDrafts';
import { ExtensionProjectMappings } from './extensionProjectMappings';
import { resolveExtensionProjectBinding } from './extensionProjectBinding';
import type { ExtensionSourceLayout } from './extensionSourceLayout';
import type { ExtensionSourcePackage } from './extensionSourceLayout';
import type { ExtensionPackageCatalog } from './extensionPackageCatalog';
import type { ExtensionSourceScope } from './extensionSourceLayout';
import { ExtensionPublishConflict, captureExtensionPackageAsync, publishExtensionPackageDirectory } from './extensionPackageSnapshot';
import { checkExtensionPackageSyntax } from './extensionSyntax';
import type { ExtensionManifest } from '../../shared/extensionManifest';
import { localizeExtensionReason } from '../../shared/extensionReason';

export interface ExtensionAuthoringServicesOptions {
  userData: string;
  catalog: ExtensionPackageCatalog;
  sourceLayout: ExtensionSourceLayout;
  workspaces: () => readonly WorkspaceInfo[];
  changed: () => void;
  enabled?: (input: { workspaceId: string; scope: ExtensionSourceScope; extensionId: string; controlRoot?: string; fallback: boolean }) => boolean;
  enabledInAnyWorkspace?: (extensionId: string) => boolean;
  confirmPublish: (input: { manifest: ExtensionManifest; workspaceId: string; fingerprint: string; updating: boolean }, signal: AbortSignal) => Promise<{ approvalId: string; fingerprint: string } | undefined>;
  uninstallGlobal?: (workspaceId: string, id: string, fingerprint: string, signal: AbortSignal) => Promise<boolean>;
}

type ExtensionSubmitConfirmation = { confirmation: 'user-confirmed'; approvalId: string }
  | { confirmation: 'not-required' | 'not-requested' | 'not-obtained' };
export type ExtensionSubmitResult = ExtensionSubmitConfirmation & {
  status: 'published' | 'stale' | 'cancelled'; scope: ExtensionSourceScope; fingerprint: string; reason?: string;
};

/** Validates captured drafts and atomically publishes them into the source layout. */
export class ExtensionAuthoringServices {
  readonly mappings: ExtensionProjectMappings;
  readonly drafts: ExtensionDraftStore;
  private readonly shutdown = new AbortController();
  private readonly work = new Set<Promise<unknown>>();
  private readonly publishing = new Map<string, Promise<void>>();
  constructor(private readonly options: ExtensionAuthoringServicesOptions) {
    const base = userDataStorage(options.userData).resolve('app', 'extension');
    this.mappings = new ExtensionProjectMappings(path.join(base, 'project-mappings.json'));
    this.drafts = new ExtensionDraftStore(options.userData, options.workspaces, () => this.mappings.list(), options.sourceLayout);
  }
  get userDataDirectory(): string { return this.options.userData; }

  private workspace(id: string): WorkspaceInfo {
    const workspace = this.options.workspaces().find(item => item.id === id);
    if (!workspace) throw new Error('Workspace is not registered');
    return workspace;
  }

  private discovered(pkg: ExtensionSourcePackage, workspaceId: string): ExtensionDiscoveredExtension {
    const record = this.options.catalog.get(pkg.descriptor.scope, pkg.descriptor.extensionId, pkg.descriptor.controlRoot);
    const fallback = record?.enabled ?? true;
    return {
      workspaceId, id: pkg.descriptor.extensionId, directory: pkg.descriptor.directory,
      fingerprint: pkg.fingerprint, manifest: pkg.manifest, enabled: this.options.enabled?.({ workspaceId, scope: pkg.descriptor.scope, extensionId: pkg.descriptor.extensionId, ...(pkg.descriptor.controlRoot ? { controlRoot: pkg.descriptor.controlRoot } : {}), fallback }) ?? fallback,
      status: 'installed',
      ...(pkg.descriptor.scope === 'global' ? {
        bundled: SAMPLE_IDS.some(id => id === pkg.descriptor.extensionId),
        sourceKind: record?.downloaded || record?.officialRelease ? 'center' : 'local',
        enabledInAnyWorkspace: this.options.enabledInAnyWorkspace?.(pkg.descriptor.extensionId),
      } : {}),
    };
  }

  async list(workspaceId: string, sourceRootId: string, mode: 'authoring' | 'installed' = 'authoring', scope?: ExtensionSourceScope): Promise<ExtensionListing> {
    const workspace = this.workspace(workspaceId);
    const controlRoot = requireSourceRoot(workspace, sourceRootId).path;
    const catalog = this.options.catalog;
    const installed = mode === 'installed';
    const [globalScan, projectScan] = await Promise.all([
      scope === 'project' ? { packages: [], errors: [] } : installed ? catalog.syncGlobal() : catalog.scanGlobal(),
      scope === 'global' ? { packages: [], errors: [] } : installed ? catalog.syncProject(controlRoot) : catalog.scanProject(controlRoot)
    ]);
    const global = globalScan.packages.map(pkg => this.discovered(pkg, workspaceId));
    const errors = [...globalScan.errors, ...projectScan.errors];
    const project: ExtensionDiscoveredExtension[] = [];
    for (const pkg of projectScan.packages) {
      try {
        if (resolveExtensionProjectBinding(workspace, pkg.manifest.project!, this.mappings.list()).id !== sourceRootId) throw new Error('Extension belongs to a different project');
        project.push(this.discovered(pkg, workspaceId));
      } catch (error) {
        errors.push({ extensionId: pkg.manifest.id, error: String(error) });
      }
    }
    const problems: ExtensionDiscoveredExtension[] = errors.map(item => ({
      workspaceId, id: item.extensionId, directory: '', status: 'error', enabled: false, reason: item.error
    }));
    return { global, project, problems, issues: errors.map(item => `${item.extensionId}: ${item.error}`), transactions: [] };
  }

  bindProject(workspaceId: string, key: string, sourceRootId: string, expectedRootId?: string): void {
    const workspace = this.workspace(workspaceId);
    this.shutdown.signal.throwIfAborted();
    this.mappings.bind(workspace, key, sourceRootId, expectedRootId);
    this.options.changed();
  }

  async createDraft(input: ExtensionDraftCreate) { this.shutdown.signal.throwIfAborted(); return this.drafts.create(input); }
  async writeDraft(workspaceId: string, draftId: string, file: string, contents: Buffer, owner?: string): Promise<void> { this.shutdown.signal.throwIfAborted(); await this.drafts.write(draftId, workspaceId, file, contents, owner); }
  removeDraftFile(workspaceId: string, draftId: string, file: string, owner?: string): void { this.shutdown.signal.throwIfAborted(); this.drafts.remove(draftId, workspaceId, file, owner); }
  discardDraft(workspaceId: string, draftId: string, owner?: string, signal?: AbortSignal): Promise<void> {
    return this.run(signal, () => this.drafts.discard(draftId, workspaceId, owner));
  }

  uninstallGlobal(workspaceId: string, id: string, fingerprint: string, signal?: AbortSignal): Promise<boolean> {
    const uninstall = this.options.uninstallGlobal;
    if (!uninstall) throw new Error('Extension uninstall is unavailable');
    return this.run(signal, active => uninstall(workspaceId, id, fingerprint, active));
  }

  private targetDirectory(scope: 'global' | 'project', extensionId: string, controlRoot: string): string {
    return this.options.sourceLayout.resolve({ scope, extensionId, ...(scope === 'project' ? { controlRoot } : {}) }).directory;
  }

  private async sync(scope: 'global' | 'project', controlRoot: string): Promise<void> {
    if (scope === 'global') await this.options.catalog.syncGlobal();
    else await this.options.catalog.syncProject(controlRoot);
  }

  private async run<T>(signal: AbortSignal | undefined, operation: (active: AbortSignal) => Promise<T>): Promise<T> {
    this.shutdown.signal.throwIfAborted();
    const active = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
    active.throwIfAborted();
    const pending = operation(active);
    this.work.add(pending);
    try { return await pending; } finally { this.work.delete(pending); }
  }

  async stop(): Promise<void> {
    this.shutdown.abort(new Error('Extension authoring has stopped'));
    await Promise.allSettled([...this.work]);
  }

  submitDraft(workspaceId: string, draftId: string, owner?: string, signal?: AbortSignal): Promise<ExtensionSubmitResult> {
    return this.run(signal, active => this.publishDraft(workspaceId, draftId, owner, active));
  }

  private async publishDraft(workspaceId: string, draftId: string, owner: string | undefined, signal: AbortSignal): Promise<ExtensionSubmitResult> {
    const captured = await this.drafts.captureAsync(draftId, workspaceId, owner).catch(error => {
      throw new Error(localizeExtensionReason(error instanceof Error ? error.message : String(error)), { cause: error });
    });
    const { info, snapshot, manifest } = captured;
    const isCurrent = (): boolean => this.drafts.isCurrent(info) && !signal.aborted;
    let confirmation: ExtensionSubmitConfirmation = { confirmation: info.scope === 'global' ? 'not-requested' : 'not-required' };
    const receipt = (status: ExtensionSubmitResult['status'], reason?: string): ExtensionSubmitResult => ({
      status, scope: info.scope, fingerprint: snapshot.fingerprint, ...confirmation, ...(reason ? { reason } : {})
    });
    const staleReason = 'Extension draft or project changed during validation';
    const stale = () => receipt('stale', staleReason);
    if (!isCurrent()) return stale();
    try { await checkExtensionPackageSyntax(snapshot, signal); }
    catch (error) { if (!isCurrent()) return stale(); throw error; }
    if (!isCurrent()) return stale();
    if (info.scope === 'global') {
      const approval = await this.options.confirmPublish({ manifest, workspaceId, fingerprint: snapshot.fingerprint, updating: !!info.expectedFingerprint }, signal);
      if (!approval?.approvalId || approval.fingerprint !== snapshot.fingerprint || signal.aborted) {
        confirmation = { confirmation: 'not-obtained' };
        return receipt('cancelled');
      }
      confirmation = { confirmation: 'user-confirmed', approvalId: approval.approvalId };
    }
    if (!isCurrent()) return stale();
    const projectPath = requireSourceRoot(this.workspace(workspaceId), info.sourceRootId).path;
    const target = this.targetDirectory(info.scope, info.extensionId, info.sourceRoot);
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    const previous = this.publishing.get(key);
    const pending = (async () => {
      await previous?.catch(() => {});
      if (!isCurrent()) throw new ExtensionPublishConflict(staleReason);
      const current = await captureExtensionPackageAsync(captured.directory).catch(() => undefined);
      if (current?.fingerprint !== snapshot.fingerprint || !isCurrent()) throw new ExtensionPublishConflict(staleReason);
      await publishExtensionPackageDirectory(target, snapshot, {
        root: info.scope === 'project' ? info.sourceRoot : this.options.userData,
        expectedFingerprint: info.expectedFingerprint, isCurrent
      });
      await this.sync(info.scope, projectPath);
    })();
    this.publishing.set(key, pending);
    try { await pending; }
    catch (error) {
      if (error instanceof ExtensionPublishConflict) return receipt('stale', error.message);
      throw error;
    } finally { if (this.publishing.get(key) === pending) this.publishing.delete(key); }
    this.options.changed();
    return receipt('published');
  }
}
