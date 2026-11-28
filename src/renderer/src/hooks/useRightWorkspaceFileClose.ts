import { useEffect, type Dispatch, type MutableRefObject } from 'react';
import { flushSync } from 'react-dom';
import type { RightWorkspaceModel, reduceRightWorkspace } from '../../../shared/rightWorkspace';
import { beginDockReturn, centerFileDockKey, centerFileHostKey, rightDockSnapshot } from '../rightDock';
import { readFileEditorStates } from '../fileEditorState';
import { prepareWorkspaceFiles, registerWorkspaceFileClose } from '../workspaceFileClose';

/** Own the transactional close registration for right-workspace file tabs. */
export function useRightWorkspaceFileClose(model: MutableRefObject<RightWorkspaceModel>, flushers: MutableRefObject<Map<string, () => Promise<void>>>, dispatch: Dispatch<Parameters<typeof reduceRightWorkspace>[1]>): void {
  useEffect(() => registerWorkspaceFileClose(async requestedWorkspace => {
    const read = () => model.current.tabs.filter(tab => tab.workspaceId === requestedWorkspace && !tab.suspended &&
      (tab.content.kind === 'file' || tab.content.kind === 'image')).map(tab => ({ id: tab.id,
        identity: JSON.stringify({ content: tab.content, scope: tab.scope, pinned: tab.pinned, centerOnly: tab.centerOnly, sessionId: tab.sessionId }),
        docked: rightDockSnapshot().docked.has(centerFileDockKey(tab.id)) }));
    return prepareWorkspaceFiles({ read, dirty: () => readFileEditorStates(requestedWorkspace).some(editor => editor.unsaved),
      flush: async id => { await flushers.current.get(id)?.(); },
      begin: ids => beginDockReturn(ids.map(id => ({ dockKey: centerFileDockKey(id), hostKey: centerFileHostKey(id) }))),
      remove: () => { flushSync(() => dispatch({ type: 'forgetWorkspaceFiles', workspaceId: requestedWorkspace })); }
    });
  }), [model, flushers, dispatch]);
}
