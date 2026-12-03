import { isChatRuntimeId } from '../../../../shared/agentRuntimeCapabilities';
import { t } from '../../../../shared/i18n';
import type { SessionMeta, WorkspaceFileRef } from '../../../../shared/types';
import type { RightPanelSnapshot } from '../../../../shared/panelState';
import type { ComposerObjectReference } from '../../../../shared/composerObjectReferences';
import { composerBrowserLabel, composerBrowserUrlDigest } from '../../../../shared/composerObjectReferences';

export interface ComposerObjectCandidate {
  id: string;
  kind: 'session' | 'open-tab' | 'file';
  label: string;
  secondary: string;
  openSessionTab?: boolean;
  reference?: ComposerObjectReference;
  file?: { path: string; fileRef: WorkspaceFileRef; directory: boolean };
  disabledReason?: string;
}
export interface ComposerObjectCandidateSource {
  workspaceId: string;
  sessions: readonly SessionMeta[];
  panel?: RightPanelSnapshot | null;
  includeArchived?: boolean;
  /** Capability, never an authorization grant. Host still validates actual reads. */
  canReadSessions: boolean;
  canReadTabs: boolean;
}
/** Small in-memory projection of already visible UI metadata; never reads transcript/body. */
export function composerObjectCandidates(source: ComposerObjectCandidateSource, query = ''): ComposerObjectCandidate[] {
  const result: ComposerObjectCandidate[] = [];
  const sessions = source.sessions.filter(s => s.workspaceId === source.workspaceId && !s.hidden && !s.retainedWorktreeOnly && (source.includeArchived || !s.archived));
  const byId = new Map(sessions.map(s => [s.id, s]));
  const sessionCandidate = (s: SessionMeta): ComposerObjectCandidate => ({
    id: `session:${s.id}`, kind: 'session', label: s.name || s.id,
    secondary: [isChatRuntimeId(s.runtime ?? '') ? t('GUI 会话') : t('终端输出'), s.runtime, s.archived ? t('已归档') : s.phase?.value || s.status].filter(Boolean).join(' · '),
    reference: { kind: 'session', workspaceId: source.workspaceId, sessionId: s.id, title: s.name || s.id },
    ...(!source.canReadSessions ? { disabledReason: t('当前接收者没有会话读取入口') } : {})
  });
  if (source.panel?.workspaceId === source.workspaceId) for (const tab of source.panel.tabs) {
    if (tab.deferredDock) continue;
    const c = tab.content;
    if (c.kind === 'session') {
      const session = byId.get(c.sessionId);
      if (session) result.push({ ...sessionCandidate(session), openSessionTab: true });
      continue;
    }
    if (c.kind === 'file' || c.kind === 'image') {
      if (!c.fileRef || c.external || c.fileRef.workspaceId !== source.workspaceId) continue;
      result.push({ id: `file:${JSON.stringify(c.fileRef)}`, kind: 'file', label: c.path.replace(/\\/g, '/').split('/').pop() || c.path,
        secondary: `${c.directory ? t('文件夹') : t('文件')} · ${c.path}`, file: { path: c.path, fileRef: c.fileRef, directory: !!c.directory } });
      continue;
    }
    if (c.kind === 'web' || c.kind === 'git' || c.kind === 'diff') {
      const target = c.kind === 'web' ? { kind: c.kind, browserId: c.browserId, urlDigest: composerBrowserUrlDigest(c.url) } : c.kind === 'git' ? { kind: c.kind, repoPath: c.repoPath } : { kind: c.kind, repoPath: c.repoPath, filePath: c.filePath, staged: c.staged };
      const title = c.kind === 'web' ? composerBrowserLabel(c.title, c.url) : c.kind === 'git' ? c.repoPath.split(/[\\/]/).pop() || c.repoPath : c.filePath;
      result.push({ id: `tab:${tab.id}`, kind: 'open-tab', label: title,
        secondary: c.kind === 'web' ? t('网页') : c.kind === 'git' ? t('Git 仓库') : t('Git 差异'),
        reference: { kind: 'open-tab', workspaceId: source.workspaceId, tabId: tab.id, title, target },
        ...(!source.canReadTabs ? { disabledReason: t('当前接收者没有页签读取入口') } : {}) });
      continue;
    }
    result.push({ id: `tab:${tab.id}`, kind: 'open-tab', label: 'title' in c ? c.title : t('审阅'), secondary: c.kind,
      disabledReason: t('此页签尚无受支持的只读内容入口') });
  }
  // Source owns recency order, memoized by the session-array identity in the Composer hook.
  result.push(...sessions.map(sessionCandidate));
  const seen = new Set<string>();
  const q = query.trim().toLocaleLowerCase();
  return result.filter(c => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return !q || `${c.label} ${c.secondary} ${c.kind}`.toLocaleLowerCase().includes(q);
  }).slice(0, 40);
}

/** Revalidate restored tokens against a fresh UI projection, never just a reused tab ID. */
export function isComposerObjectReferenceCurrent(reference: ComposerObjectReference, source: ComposerObjectCandidateSource): boolean {
  if (reference.workspaceId !== source.workspaceId) return false;
  if (reference.kind === 'file') return false; // File refs require root metadata and statRef, owned by composerObjectNavigation.
  if (reference.kind === 'session') return source.canReadSessions && source.sessions.some(s => s.id === reference.sessionId && s.workspaceId === source.workspaceId && !s.hidden && !s.retainedWorktreeOnly);
  if (!source.canReadTabs || source.panel?.workspaceId !== source.workspaceId) return false;
  const tab = source.panel.tabs.find(t => t.id === reference.tabId && !t.deferredDock);
  if (!tab) return false;
  const c = tab.content, t = reference.target;
  return c.kind === 'web' && t.kind === 'web' ? c.browserId === t.browserId && composerBrowserUrlDigest(c.url) === t.urlDigest
    : c.kind === 'git' && t.kind === 'git' ? c.repoPath === t.repoPath
    : c.kind === 'diff' && t.kind === 'diff' && c.repoPath === t.repoPath && c.filePath === t.filePath && c.staged === t.staged;
}
