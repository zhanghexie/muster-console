import { scoreGotoText } from '../../../shared/commandPalette';
import { rightContentKey, rightContentLocation, rightContentTitle, RIGHT_UTILITY_TITLES, visibleRightTabs, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import type { BookmarkNode } from '../../../shared/bookmarks';
import type { ExtensionNavigationNode } from '../../../shared/extensionNavigation';
import { navigationPath } from '../../../shared/extensionNavigation';
import type { WorkflowNavigation } from '../../../shared/workflow';
import { bookmarkDisplayLabel, searchBookmarkTree } from '../bookmarkDisplay';
import { workflowDefinitionSelection } from '../workflowRunNavigation';

export type QuickOpenResource = { key: string; title: string; detail: string; searchText?: string } & (
  | { kind: 'bookmark'; workspaceId: string; url: string }
  | { kind: 'panel'; selection: string; beside: boolean }
  | { kind: 'panel-action'; actionId: string }
  | { kind: 'tab'; id: string; contentKey: string }
);

export function quickOpenBookmarkRows(trees: readonly { workspaceId: string; workspaceName?: string; nodes: readonly BookmarkNode[] }[], query: string, translate: (key: string) => string): QuickOpenResource[] {
  const label = (node: BookmarkNode) => bookmarkDisplayLabel(node, translate);
  return trees.flatMap(({ workspaceId, workspaceName, nodes }) => searchBookmarkTree(nodes, query, label).flatMap(({ node, path }) => node.url ? [{
    key: JSON.stringify(['bookmark', workspaceId, node.id]), kind: 'bookmark' as const, workspaceId, url: node.url,
    title: label(node), detail: [workspaceName, path.join(' / '), node.url].filter(Boolean).join(' · '),
    searchText: [node.label, node.description].filter(Boolean).join(' ')
  }] : []));
}

export function quickOpenPanelRows(workspaceId: string, nodes: ExtensionNavigationNode[], workflow: WorkflowNavigation | undefined,
  registered: (id: string) => boolean, translate: (key: string) => string): QuickOpenResource[] {
  const panel = (selection: string, title: string, detail: string, searchText?: string, beside = true): QuickOpenResource =>
    ({ key: `panel:${selection}`, kind: 'panel', selection, title, detail, searchText, beside });
  const builtin = Object.entries(RIGHT_UTILITY_TITLES).filter(([id]) => id !== 'settings').map(([id, title]) =>
    panel(id, translate(title), translate('实用工具'), id === 'memory' ? translate('记忆中心') : id === 'ext-manager' ? translate('扩展中心') : undefined));
  const actions = [
    ['scheduler.toggle', '调度 Agent'], ['scheduler.overview', '展开并排对话'], ['processMonitor.toggle', '运行监视器']
  ].filter(([id]) => registered(id)).map(([id, title]): QuickOpenResource => ({
    key: `panel-action:${id}`, kind: 'panel-action', actionId: id, title: translate(title), detail: translate('面板')
  }));
  const extensions = nodes.flatMap(node => node.kind === 'extension' ? [panel(`nav:${node.id}`, node.title,
    navigationPath(nodes, node.parentId).map(parent => parent.title).join(' / ') || translate('扩展'), node.description,
    !node.placement || node.placement === 'center')] : []);
  const workflows = (workflow?.definitions ?? []).filter(item => item.available || item.activeCount > 0).map(item =>
    panel(workflowDefinitionSelection(workspaceId, item.workflowId), item.name, translate('工作流')));
  return [...builtin, ...actions, ...workflows, ...extensions];
}

export function quickOpenTabRows(model: RightWorkspaceModel, archived: ReadonlySet<string>): QuickOpenResource[] {
  return visibleRightTabs(model).filter(({ content, sessionId, scope }) =>
    !(scope === 'session' && archived.has(sessionId)) && !(content.kind === 'session' && archived.has(content.sessionId)) &&
    !(content.kind === 'review' && content.owner.kind !== 'dispatch' && archived.has(content.owner.id))
  ).map(({ id, content }) => ({ key: `tab:${id}`, kind: 'tab', id, contentKey: rightContentKey(content),
    title: rightContentTitle(content), detail: rightContentLocation(content) }));
}

export function rankQuickOpenResources(rows: QuickOpenResource[], query: string, limit: number): QuickOpenResource[] {
  const term = query.trim().toLowerCase();
  if (!term) return rows.slice(0, limit);
  return rows.map(row => {
    const detail = `${row.detail} ${row.searchText ?? ''}`;
    const exactText = row.title.toLowerCase().includes(term) || detail.toLowerCase().includes(term);
    return { row, rank: Math.max(scoreGotoText(row.title, term), scoreGotoText(detail, term) - 1, exactText ? 1 : -1) };
  })
    .filter(item => item.rank >= 0).sort((a, b) => b.rank - a.rank).slice(0, limit).map(item => item.row);
}
