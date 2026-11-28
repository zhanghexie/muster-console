import { useIpcEvent } from '../hooks/useIpcEvent';
import { useUiStore } from '../store';

/** Reuse the existing AgentFloat request path and its presence/transition system. */
export function CliRunNavigation(): null {
  const { requestAgentPanel } = useUiStore();
  useIpcEvent('cli:openRun', event => {
    if (event.workspaceId && event.runId) requestAgentPanel(event.workspaceId);
  });
  return null;
}
