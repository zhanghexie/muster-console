import { useEffect } from 'react';
import { ensureOrchestratorHistory, setOrchestratorFallbackWs } from '../chatSurface/orchestratorSurface';

/** Load the displayed scheduler history and own fallback routing while its panel exists. */
export function useOrchestratorPanelScope(shownWorkspaceId: string | null, activeWorkspaceId: string | null | undefined, overviewMounted: boolean): void {
  useEffect(() => {
    if (shownWorkspaceId) ensureOrchestratorHistory(shownWorkspaceId);
  }, [shownWorkspaceId]);
  useEffect(() => {
    if (activeWorkspaceId === undefined) return;
    setOrchestratorFallbackWs(overviewMounted ? null : activeWorkspaceId);
    return () => setOrchestratorFallbackWs(null);
  }, [activeWorkspaceId, overviewMounted]);
}
