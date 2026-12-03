import type { ComposerObjectReference } from '../../../../shared/composerObjectReferences';
import type { SessionMeta, WorkspaceInfo, WorkspaceFileRef } from '../../../../shared/types';
import { sourceRootsFor } from '../../../../shared/workspaceRoots';
import { t } from '../../../../shared/i18n';
import { focusAgentRightTab, readRightPanelState } from '../../rightPanelState';
import { jumpToSession } from '../../sessionJump';
import { isComposerObjectReferenceCurrent } from './composerObjectCandidates';

export function validateComposerObjectReference(reference: ComposerObjectReference, workspaceId: string | null, sessions: readonly SessionMeta[], workspaces: readonly WorkspaceInfo[] = []): boolean {
  if (!workspaceId) return false;
  if (reference.kind === 'file') {
    const workspace = workspaces.find(w => w.id === workspaceId);
    if (!workspace || reference.workspaceId !== workspaceId || reference.rootsRevision !== undefined && reference.rootsRevision !== (workspace.rootsRevision ?? 0)) return false;
    try { return sourceRootsFor(workspace).some(root => root.id === reference.rootId); } catch { return false; }
  }
  let panel = null;
  try { panel = readRightPanelState(workspaceId); } catch { /* Session references do not need a live panel. */ }
  return isComposerObjectReferenceCurrent(reference, { workspaceId, sessions, panel, canReadSessions: true, canReadTabs: true });
}
/** Click is an explicit navigation action; selecting a menu candidate never navigates. */
export async function navigateComposerObjectReference(reference: ComposerObjectReference, workspaceId: string | null, sessions: readonly SessionMeta[], navigation: {
  workspaces: readonly WorkspaceInfo[];
  openFile: (args: { path: string; fileRef: WorkspaceFileRef; ownerWorkspaceId: string; source: 'preview' }) => void;
  showWorkspace: () => void;
}): Promise<void> {
  if (!validateComposerObjectReference(reference, workspaceId, sessions, navigation.workspaces)) throw new Error(t('引用已失效，请移除或重新选择'));
  if (reference.kind === 'file') {
    const fileRef = { workspaceId: reference.workspaceId, rootId: reference.rootId, relativePath: reference.relativePath };
    const stat = await window.api.fs.statRef(fileRef);
    if (!stat.ok) throw new Error(stat.error || t('引用文件或文件夹不存在，请重新选择'));
    if (!!stat.isDirectory !== reference.directory) throw new Error(t('引用文件或文件夹类型已变化，请重新选择'));
    navigation.openFile({ path: reference.relativePath, fileRef, ownerWorkspaceId: reference.workspaceId, source: 'preview' });
    return;
  }
  if (reference.kind === 'session') {
    await jumpToSession({ sessionId: reference.sessionId, workspaceId: reference.workspaceId });
    return;
  }
  const panel = readRightPanelState(reference.workspaceId);
  const tab = panel.tabs.find(t => t.id === reference.tabId)!;
  focusAgentRightTab(reference.workspaceId, reference.tabId, JSON.stringify(tab.content));
  navigation.showWorkspace();
}
