import type { AppContext } from '../context';
import { runAsAgentSession, runAsAgentWorkspace, runAsSchedulerTool } from '../agent/agentScope';
import { composerBrowserUrlDigest, composerObjectReferences, composerObjectReferenceText } from '../../shared/composerObjectReferences';
import fs from 'node:fs/promises';
import { withWorkspaceFileTarget } from '../workspaceFileAccess';
import { uploadScope } from '../browser/uploadScope';
import { pathInExecutionDirectories } from '../workspaceExecutionContext';
import { requireWorkspace } from '../workspacePaths';
import { composerFileReference } from '../../shared/noteAnnotations';
import { getChatCapabilities, isChatRuntimeId } from '../../shared/agentRuntimeCapabilities';
import { deviceTextError } from '../deviceDispatch/input';

/** Startup has no process/turn read lease yet. Never pass opaque draft tokens to a new engine. */
export function assertPendingTaskReferencesSupported(text: string): void {
  if (composerObjectReferences(text).length) throw new Error('新建或定时任务尚无可校验的接收会话，请使用文件路径，或在会话创建后引用对象');
}

/** User-entered locators are data, never grants. Revalidate at the actual delivery boundary. */
export async function prepareComposerObjectReferences(ctx: AppContext, workspaceId: string, text: string, actorSessionId?: string): Promise<string> {
  const refs = composerObjectReferences(text);
  if (!refs.length) return text;
  if (refs.length > 40) throw new Error('引用过多，请保留最多 40 个对象引用');
  if (!ctx.workspaces.list().some(w => w.id === workspaceId)) throw new Error('引用工作区已关闭，请重新选择');
  const actor = actorSessionId ? ctx.sessions.peek(actorSessionId) : undefined;
  if (actor?.deviceExecution) throw deviceTextError();
  const actorRuntime = actor?.runtime;
  if (actorSessionId && (!actor || actor.archived || actor.workspaceId !== workspaceId)) throw new Error('接收会话已变化，请重新选择引用');
  if (refs.some(item => item.reference.kind !== 'file') && actorRuntime && isChatRuntimeId(actorRuntime) &&
      getChatCapabilities(actorRuntime).hostToolsAvailable === false) throw new Error('当前接收者没有对象读取入口，请移除引用或选择支持宿主工具的会话');
  const tabs = refs.some(item => item.reference.kind === 'open-tab');
  // Dynamic import avoids a panel -> session routing -> object reference import cycle.
  const panel = tabs ? await (actorSessionId
    ? runAsAgentSession(actorSessionId, async () => (await import('../capabilities/hosts/panel')).readPanelSnapshot(ctx))
    : runAsAgentWorkspace(workspaceId, () => runAsSchedulerTool(async () => (await import('../capabilities/hosts/panel')).readPanelSnapshot(ctx)))) : null;
  if (panel && !panel.ok) throw new Error(panel.error);
  const readScope = refs.some(item => item.reference.kind === 'file') ? await (actorSessionId
    ? runAsAgentSession(actorSessionId, async () => uploadScope(ctx, workspaceId, 'Composer reference'))
    : runAsAgentWorkspace(workspaceId, () => runAsSchedulerTool(async () => uploadScope(ctx, workspaceId, 'Composer reference')))) : null;
  let out = '', cursor = 0;
  for (const { start, end, reference } of refs) {
    if (reference.workspaceId !== workspaceId) throw new Error('引用不属于接收者工作区，请重新选择');
    let current = reference;
    let rendered: string | undefined;
    if (reference.kind === 'session') {
      const session = ctx.sessions.get(reference.sessionId);
      if (!session || session.workspaceId !== workspaceId || session.hidden || session.retainedWorktreeOnly) throw new Error('引用会话已删除或不可见，请移除或重新选择');
      current = { ...reference, title: session.name || reference.title };
    } else if (reference.kind === 'file') {
      const workspace = requireWorkspace(ctx.config.get(), workspaceId);
      if (reference.rootsRevision !== undefined && reference.rootsRevision !== (workspace.rootsRevision ?? 0)) throw new Error('引用源目录已变化，请重新选择文件或文件夹');
      rendered = await withWorkspaceFileTarget(() => ctx.config.get(), reference, '', async (_root, _ref, absolute) => {
        if (absolute.split(/[\\/]/).some(part => part.toLowerCase() === '.muster')) throw new Error('引用路径属于工作区私有存储，请重新选择');
        const physical = await fs.realpath(absolute);
        if ([absolute, physical].some(path => path.split(/[\\/]/).some(part => part.toLowerCase() === '.muster'))) throw new Error('引用路径属于工作区私有存储，请重新选择');
        if (!readScope || !pathInExecutionDirectories(absolute, readScope.cwd, readScope.dirs)) throw new Error('引用路径不在接收者读取范围内，请在接收者的源目录中重新选择');
        const stat = await fs.stat(absolute);
        if (reference.directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('引用文件或文件夹类型已变化，请重新选择');
        readScope.assertCurrent();
        const path = reference.directory ? absolute.replace(/[\\/]?$/, '/') : absolute;
        return reference.format === 'file' ? composerFileReference(path) : '@' + path;
      });
    } else {
      const tab = panel?.ok ? panel.snapshot.right.tabs.find(t => t.id === reference.tabId && !t.deferredDock) : undefined;
      const c = tab?.content, t = reference.target;
      const matches = c?.kind === 'web' && t.kind === 'web' ? c.browserId === t.browserId && composerBrowserUrlDigest(c.url) === t.urlDigest
        : c?.kind === 'git' && t.kind === 'git' ? c.repoPath === t.repoPath
        : c?.kind === 'diff' && t.kind === 'diff' && c.repoPath === t.repoPath && c.filePath === t.filePath && c.staged === t.staged;
      if (!matches) throw new Error('引用页签已关闭、导航或超出读取范围，请重新选择');
    }
    out += text.slice(cursor, start) + (rendered ?? composerObjectReferenceText(current));
    cursor = end;
  }
  if (actorSessionId && (ctx.sessions.peek(actorSessionId) !== actor || actor?.archived || actor?.workspaceId !== workspaceId || actor?.runtime !== actorRuntime)) throw new Error('接收会话已变化，请重试');
  readScope?.assertCurrent();
  return out + text.slice(cursor);
}
