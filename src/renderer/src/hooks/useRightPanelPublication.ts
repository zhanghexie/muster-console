import { useEffect } from 'react';
import { projectRightTabs, rightContentKey, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { publishRightPins, rightDockKey } from '../rightDock';
import { publishAgentCenterFiles } from '../rightPanelState';

/** Publish committed right-panel file inventory and workspace-scoped dock pins. */
export function useRightPanelPublication(model: RightWorkspaceModel, workspaceId: string): void {
  const dockedTabs = projectRightTabs(model).filter(tab => tab.content.kind === 'session' || tab.content.kind === 'utility');
  const dockedKey = JSON.stringify(dockedTabs.map(tab => [rightContentKey(tab.content), !!tab.deferredDock]));
  useEffect(() => { publishAgentCenterFiles(); }, [model]);
  useEffect(() => {
    const keys = dockedTabs.filter(tab => !tab.deferredDock).flatMap(tab => {
      const content = tab.content;
      const key = content.kind === 'session' ? rightDockKey({ kind: 'session', sessionId: content.sessionId })
        : content.kind === 'utility' ? rightDockKey({ kind: 'utility', sel: content.sel }) : null;
      return key ? [key] : [];
    });
    publishRightPins(workspaceId, keys);
  }, [workspaceId, dockedKey]);
}
