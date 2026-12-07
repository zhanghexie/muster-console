import { useEffect, useRef, type Dispatch, type MutableRefObject } from 'react';
import { flushSync } from 'react-dom';
import { activeRightTab, isDockedRightContent, visibleRightTabs, projectRightTabs, rightTabAppliesToSession, rightContentKey, RIGHT_UTILITY_TITLES as UTILITY_TITLES, type RightAction, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { rightPanelLayoutTabIds, validateRightPanelSplit, type RightPanelSplit } from '../../../shared/rightPanelLayout';
import type { RightPanelLayoutChange } from '../../../shared/panelState';
import type { SessionMeta, AgentRuntimeEntry } from '../../../shared/types';
import type { ExtensionNavigationSnapshot } from '../../../shared/extension';
import { runtimeSurface } from '../../../shared/types';
import { panelNavigationCurrent } from '../panelNavigationIdentity';
import type { useRightWorkspaceSplit } from './useRightWorkspaceSplit';
import type { usePendingAgentRightOpens } from './usePendingAgentRightOpens';
import { centerFileDockKey, releaseCenterFileDock, rightDockSnapshot } from '../rightDock';
import { readFileEditorStates } from '../fileEditorState';
import { registerRightPanelState, registerAgentRightClose, registerAgentRightFocus, registerAgentRightOpen, registerAgentRightLayout, readRightPanelState, rightLayoutMatches } from '../rightPanelState';

/** Own the agent's scoped right-panel snapshot, close and focus registrations. */
export function useAgentRightPanelControl(modelRef: MutableRefObject<RightWorkspaceModel>, rightSplitRef: MutableRefObject<RightPanelSplit | null>, panelReadRef: MutableRefObject<{ ready: boolean; configWorkspaceId: string | null }>, dispatch: Dispatch<RightAction>): void {
  useEffect(() => registerRightPanelState(() => {
    const current = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== current.workspaceId ||
        !current.hydrated.includes(current.workspaceId)) return null;
    return { workspaceId: current.workspaceId, sessionId: current.sessionId,
      selectedTabId: activeRightTab(current)?.id ?? null, split: structuredClone(rightSplitRef.current),
      tabs: visibleRightTabs(current).map(tab => ({ id: tab.id, pinned: tab.pinned,
        content: structuredClone(tab.content), origin: tab.origin ?? 'unknown', deferredDock: tab.deferredDock === true })),
      editors: readFileEditorStates(current.workspaceId) };
  }), [modelRef, rightSplitRef, panelReadRef, dispatch]);
  useEffect(() => registerAgentRightClose((requestedWorkspace, tabId, expectedContent) => {
    // Flush any already queued user pin/selection before taking the snapshot.
    flushSync(() => {});
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) {
      throw new Error('Right panel is unavailable for the requested workspace');
    }
    const tab = visibleRightTabs(currentModel).find(item => item.id === tabId);
    if (!tab) throw new Error('Panel tab not found');
    if (expectedContent !== undefined && JSON.stringify(tab.content) !== expectedContent) throw new Error('Panel tab changed; inspect before retrying');
    if (tab.pinned) throw new Error('Pinned tabs cannot be closed by an agent');
    if (tab.scope === 'workspace' && !isDockedRightContent(tab.content)) throw new Error('Workspace tabs cannot be closed by an agent');
    if ((tab.content.kind === 'session' || tab.content.kind === 'utility') && tab.origin !== 'agent') {
      throw new Error('User-docked views cannot be closed by an agent');
    }
    if (tab.content.kind === 'review' && tab.origin !== 'agent') throw new Error('User-owned reviews cannot be closed by an agent');
    if (tab.content.kind !== 'file' && tab.content.kind !== 'image' && tab.content.kind !== 'git' && tab.content.kind !== 'diff' && tab.content.kind !== 'session' && tab.content.kind !== 'utility' && tab.content.kind !== 'review') {
      throw new Error('Closing this panel content kind is not implemented');
    }
    if (tab.content.kind === 'file' || tab.content.kind === 'image') {
      const target = tab.content;
      if (rightDockSnapshot().docked.has(centerFileDockKey(tab.id))) throw new Error('File is in use in the center');
      if (target.external || !target.fileRef) throw new Error('Closing external file views is not implemented');
      if (readFileEditorStates(requestedWorkspace).some(editor => editor.unsaved && editor.path === target.path &&
          editor.fileRef?.rootId === target.fileRef?.rootId)) throw new Error('Cannot close a file with unsaved changes');
    }
    flushSync(() => dispatch({ type: 'close', ids: [tabId], record: false }));
    if (visibleRightTabs(modelRef.current).some(item => item.id === tabId)) throw new Error('Panel close outcome is unknown; inspect before retrying');
    return { tabId, closed: true };
  }), [modelRef, rightSplitRef, panelReadRef, dispatch]);
  useEffect(() => registerAgentRightFocus((requestedWorkspace, tabId, expectedContent) => {
    flushSync(() => {});
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) {
      throw new Error('Right panel is unavailable for the requested workspace');
    }
    const tab = visibleRightTabs(currentModel).find(item => item.id === tabId);
    if (!tab) throw new Error('Panel tab not found');
    if (expectedContent !== undefined && JSON.stringify(tab.content) !== expectedContent) throw new Error('Panel tab changed; inspect before retrying');
    if (activeRightTab(currentModel)?.id !== tabId && readFileEditorStates(requestedWorkspace).some(editor => editor.active && editor.unsaved)) {
      throw new Error('Cannot change the selected tab while the active editor has unsaved changes');
    }
    if ((tab.content.kind === 'file' || tab.content.kind === 'image') && rightDockSnapshot().docked.has(centerFileDockKey(tab.id))) {
      if (readFileEditorStates(requestedWorkspace).some(editor => editor.active && editor.unsaved)) throw new Error('Cannot move a file with unsaved changes');
      const result = releaseCenterFileDock(tab.id);
      if (!result.ok) throw new Error(result.error);
    }
    flushSync(() => dispatch({ type: 'select', id: tabId }));
    if (activeRightTab(modelRef.current)?.id !== tabId) throw new Error('Panel focus outcome is unknown; inspect before retrying');
    return { tabId, selected: true };
  }), [modelRef, rightSplitRef, panelReadRef, dispatch]);
}

/** Own agent open and layout operations alongside right-panel state and focus registrations. */
export function useAgentRightPanelCommands(options: {
  modelRef: MutableRefObject<RightWorkspaceModel>; panelReadRef: MutableRefObject<{ ready: boolean; configWorkspaceId: string | null }>;
  dispatch: Dispatch<RightAction>; sessionsRef: MutableRefObject<SessionMeta[]>; runtimesRef: MutableRefObject<AgentRuntimeEntry[]>;
  requestScopeRef: MutableRefObject<string>; trackAgentOpen: ReturnType<typeof usePendingAgentRightOpens>;
  transitioning: boolean; full: boolean; operation: MutableRefObject<unknown>; snap: boolean;
  splitBody: MutableRefObject<HTMLDivElement | null>; navigation: ExtensionNavigationSnapshot; split: ReturnType<typeof useRightWorkspaceSplit>;
}): void {
  const current = useRef(options); current.current = options;
  useEffect(() => registerAgentRightOpen((requestedWorkspace, content, focus, origin = 'agent') => {
    const { modelRef, panelReadRef, dispatch, sessionsRef, runtimesRef, requestScopeRef, trackAgentOpen } = current.current;
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) {
      return Promise.reject(new Error('Right panel is unavailable for the requested workspace'));
    }
    if (content.kind === 'session') {
      const sessionId = content.sessionId;
      const session = sessionsRef.current.find(item => item.id === sessionId && !item.archived && item.workspaceId === requestedWorkspace);
      if (!session) return Promise.reject(new Error('Session is not available in the requested workspace'));
      content = { kind: 'session', sessionId: session.id, title: session.name,
        chat: runtimeSurface(runtimesRef.current.find(runtime => runtime.id === session.runtime)) === 'chat' };
    } else if (content.kind === 'utility') {
      if (!Object.hasOwn(UTILITY_TITLES, content.sel)) return Promise.reject(new Error('Utility is not available'));
      content = { kind: 'utility', sel: content.sel, title: UTILITY_TITLES[content.sel] };
    } else if (content.kind === 'review') {
      if (!content.owner || !['gui', 'dispatch'].includes(content.owner.kind) || !content.owner.id ||
          (content.owner.kind === 'dispatch' && content.owner.id !== requestedWorkspace)) return Promise.reject(new Error('Invalid review owner'));
    } else if (content.kind === 'git' || content.kind === 'diff') {
      if (!content.repoPath) return Promise.reject(new Error('Agent Git open requires a repository path'));
      if (content.kind === 'diff' && (!content.filePath || typeof content.staged !== 'boolean')) return Promise.reject(new Error('Agent diff open requires a file path and stage'));
    } else if (content.kind === 'web') {
      // Trusted main-process presentation; checked against the full tab model below.
    } else if (!content.fileRef || content.fileRef.workspaceId !== requestedWorkspace || content.fileRef.relativePath !== content.path ||
        content.external || content.directory) return Promise.reject(new Error('Agent file open requires a workspace file reference'));
    if (content.kind === 'web') {
      if (!focus || !content.ownerSessionId || !/^https?:/i.test(content.url)) return Promise.reject(new Error('Browser presentation requires an owned HTTP(S) tab and focus'));
      const matches = currentModel.tabs.filter(tab => tab.workspaceId === requestedWorkspace && !tab.suspended && tab.sessionId === content.ownerSessionId &&
        tab.content.kind === 'web' && tab.content.browserId === content.browserId && tab.content.url === content.url);
      if (matches.length !== 1) return Promise.reject(new Error('Owned browser tab is unavailable or changed'));
      if (readFileEditorStates(requestedWorkspace).some(editor => editor.active && editor.unsaved)) return Promise.reject(new Error('Cannot change the selected tab while the active editor has unsaved changes'));
      flushSync(() => dispatch({ type: 'presentWeb', browserId: content.browserId, url: content.url, ownerSessionId: content.ownerSessionId }));
      const shown = visibleRightTabs(modelRef.current).find(tab => tab.id === matches[0].id);
      if (!shown || activeRightTab(modelRef.current)?.id !== shown.id) return Promise.reject(new Error('Browser presentation outcome is unknown'));
      return Promise.resolve({ tabId: shown.id, existing: true, selected: true });
    }
    const key = rightContentKey(content);
    const centerBacked = projectRightTabs(currentModel).find(tab => !tab.suspended && rightTabAppliesToSession(tab, currentModel.sessionId) && rightContentKey(tab.content) === key && rightDockSnapshot().docked.has(centerFileDockKey(tab.id)));
    if (!focus && projectRightTabs(currentModel).some(tab => tab.centerOnly && !tab.suspended && tab.sessionId === currentModel.sessionId && rightContentKey(tab.content) === key)) {
      return Promise.reject(new Error('Content is already open in the center; focus is required to move it'));
    }
    if (!focus && centerBacked) return Promise.reject(new Error('Content is already open in the center; focus is required to move it'));
    const existing = visibleRightTabs(currentModel).find(tab => rightContentKey(tab.content) === key);
    const selected = activeRightTab(currentModel);
    const changedReview = content.kind === 'review' && existing && (existing.content.kind !== 'review' ||
      existing.content.owner.kind !== content.owner.kind || existing.content.owner.id !== content.owner.id ||
      existing.content.messageId !== content.messageId || existing.content.filePath !== content.filePath || existing.content.repoPath !== content.repoPath);
    if (changedReview && (existing.scope === 'workspace' || existing.pinned || existing.origin !== 'agent')) {
      return Promise.reject(new Error('Cannot replace a workspace-scoped, pinned or user-owned review'));
    }
    if (changedReview && !focus && existing.id === selected?.id) return Promise.reject(new Error('Cannot change the visible review in the background'));
    if (focus && selected?.id !== existing?.id && readFileEditorStates(requestedWorkspace).some(editor => editor.active && editor.unsaved)) {
      return Promise.reject(new Error('Cannot change the selected tab while the active editor has unsaved changes'));
    }
    if (focus && centerBacked) {
      if (readFileEditorStates(requestedWorkspace).some(editor => editor.active && editor.unsaved)) return Promise.reject(new Error('Cannot move a file with unsaved changes'));
      const result = releaseCenterFileDock(centerBacked.id);
      if (!result.ok) return Promise.reject(new Error(result.error));
    }
    if (existing && !changedReview && (!focus || existing.id === selected?.id)) {
      return Promise.resolve({ tabId: existing.id, existing: true, selected: selected?.id === existing.id });
    }
    const pending = trackAgentOpen({ key, ...(changedReview ? { expected: JSON.stringify(content) } : {}),
      scope: requestScopeRef.current, focus, existing: !!existing });
    if (existing && !changedReview) dispatch({ type: 'select', id: existing.id });
    else dispatch({ type: 'openOwned', workspaceId: requestedWorkspace, sessionId: currentModel.sessionId, content, focus, origin });
    return pending;
  }), []);
  const applyLayout = (owner: string, change: RightPanelLayoutChange): void => {
    const { transitioning, full, operation, snap, splitBody, navigation, split, dispatch } = current.current;
    if (transitioning || full || operation.current || snap || splitBody.current?.hasAttribute('data-snap-resizing')) {
      throw new Error('Right panel is busy or fullscreen');
    }
    const snapshot = readRightPanelState(owner);
    if (!rightLayoutMatches(snapshot, change, change.expected)) throw new Error('Right split or tab identity changed; inspect before retrying');
    const target = change.next.selectedTabId;
    if (!target || change.next.split && !change.next.split.tabIds.includes(target)) throw new Error('Invalid right split focus');
    if (change.next.split) validateRightPanelSplit(change.next.split);
    const involved = snapshot.tabs.filter(tab => change.tabs.some(binding => binding.id === tab.id));
    const extensions = involved.flatMap(({ content }) => content.kind === 'extension'
      ? [{ kind: 'utility' as const, sel: `nav:${content.nodeId}` }] : []);
    if (!panelNavigationCurrent(owner, extensions, change.navigation, navigation)) throw new Error('Right split extension changed');
    const shownIds = new Set(rightPanelLayoutTabIds(change.next));
    const hiddenFiles = involved.flatMap(tab => {
      const content = tab.content;
      if (content.kind !== 'file' && content.kind !== 'image') return [];
      if (shownIds.has(tab.id)) {
        if (rightDockSnapshot().docked.has(centerFileDockKey(tab.id))) throw new Error('File is in use in the center');
        return [];
      }
      return [content];
    });
    if (snapshot.editors.some(editor => editor.unsaved && (editor.active || hiddenFiles.some(content =>
      editor.path === content.path && editor.fileRef?.rootId === content.fileRef?.rootId)))) {
      throw new Error('Cannot change the right split while an affected editor has unsaved changes');
    }
    flushSync(() => {
      if (snapshot.selectedTabId !== target) dispatch({ type: 'select', id: target });
      split.apply(change.next);
    });
    if (!rightLayoutMatches(readRightPanelState(owner), change, change.next)) {
      throw new Error('Right split outcome is unknown; inspect before retrying');
    }
  };
  useEffect(() => registerAgentRightLayout((owner, change) => {
    flushSync(() => {});
    applyLayout(owner, change);
  }), []);
}
