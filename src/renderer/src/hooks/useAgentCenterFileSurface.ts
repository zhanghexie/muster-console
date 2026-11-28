import { useEffect, type Dispatch, type MutableRefObject } from 'react';
import { flushSync } from 'react-dom';
import { projectRightTabs, rightContentKey, rightTabAppliesToSession, type RightAction, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { rightDockSnapshot } from '../rightDock';
import { readFileEditorStates } from '../fileEditorState';
import { registerAgentCenterFile, registerAgentCenterFileRead, registerAgentCenterFileRelease } from '../rightPanelState';

/** Own the agent's center-backed file preparation, snapshot and release registrations. */
export function useAgentCenterFileSurface(modelRef: MutableRefObject<RightWorkspaceModel>, panelReadRef: MutableRefObject<{ ready: boolean; configWorkspaceId: string | null }>, dispatch: Dispatch<RightAction>): void {
  useEffect(() => registerAgentCenterFile((requestedWorkspace, content) => {
    flushSync(() => {});
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) throw new Error('File surface is unavailable for the requested workspace');
    if (!content.fileRef || content.fileRef.workspaceId !== requestedWorkspace || content.fileRef.relativePath !== content.path || content.external || content.directory) {
      throw new Error('Center file requires a workspace file reference');
    }
    const key = rightContentKey(content);
    const find = () => projectRightTabs(modelRef.current).find(tab => !tab.suspended && rightTabAppliesToSession(tab, currentModel.sessionId) && rightContentKey(tab.content) === key);
    const existing = find();
    if (!existing) flushSync(() => dispatch({ type: 'openCenterOwned', workspaceId: requestedWorkspace, sessionId: currentModel.sessionId, content }));
    const tab = find();
    if (!tab) throw new Error('Center file preparation outcome is unknown; inspect before retrying');
    return { tabId: tab.id, existing: !!existing, centerOnly: tab.centerOnly === true };
  }), [modelRef, panelReadRef, dispatch]);
  useEffect(() => registerAgentCenterFileRead((requestedWorkspace, tabId) => {
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) throw new Error('File surface is unavailable for the requested workspace');
    const tab = projectRightTabs(currentModel).find(item => item.id === tabId && !item.suspended && rightTabAppliesToSession(item, currentModel.sessionId));
    if (!tab || (tab.content.kind !== 'file' && tab.content.kind !== 'image')) return null;
    return { tabId: tab.id, centerOnly: tab.centerOnly === true, pinned: tab.pinned, content: structuredClone(tab.content) };
  }), [modelRef, panelReadRef, dispatch]);
  useEffect(() => registerAgentCenterFileRelease((requestedWorkspace, tabId, expectedContent) => {
    flushSync(() => {});
    const currentModel = modelRef.current;
    if (!panelReadRef.current.ready || panelReadRef.current.configWorkspaceId !== currentModel.workspaceId ||
        requestedWorkspace !== currentModel.workspaceId || !currentModel.hydrated.includes(requestedWorkspace)) throw new Error('File surface is unavailable for the requested workspace');
    const tab = projectRightTabs(currentModel).find(item => item.id === tabId && !item.suspended);
    if (!tab || JSON.stringify(tab.content) !== expectedContent) throw new Error('File surface changed; inspect before retrying');
    if (!tab.centerOnly) return { released: false };
    if (tab.pinned || (tab.content.kind !== 'file' && tab.content.kind !== 'image') || !tab.content.fileRef) throw new Error('File surface cannot be released');
    if (rightDockSnapshot().docked.has(`center-file:${tab.id}`)) throw new Error('Cannot release a file while its center host is in use');
    const file = tab.content;
    if (readFileEditorStates(requestedWorkspace).some(editor => editor.path === file.path && editor.fileRef?.rootId === file.fileRef?.rootId && (editor.active || editor.unsaved))) {
      throw new Error('Cannot release an active or unsaved file');
    }
    flushSync(() => dispatch({ type: 'releaseCenterOwned', workspaceId: requestedWorkspace, id: tabId, expectedContent }));
    if (modelRef.current.tabs.some(item => item.id === tabId)) throw new Error('File release outcome is unknown; inspect before retrying');
    return { released: true };
  }), [modelRef, panelReadRef, dispatch]);
}
