import { useEffect } from 'react';
import { rightWebHistoryKeys, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { useUiStore } from '../store';

/** Keep native browser history records referenced by the right-panel navigation history. */
export function useRightBrowserHistoryRetention(model: RightWorkspaceModel, remote: boolean): void {
  const { flashTip } = useUiStore();
  useEffect(() => {
    if (remote) return;
    void window.api.browser.retainPanelHistory?.(rightWebHistoryKeys(model)).catch(error => flashTip(String(error)));
  }, [model.histories, flashTip, remote]);
}
