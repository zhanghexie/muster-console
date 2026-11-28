import { useEffect } from 'react';
import type { AgentPaneControl } from './AgentChatView';

/** Register a compact session pane's current control with its owning shell. */
export function usePaneControlRegistration(enabled: boolean, register: ((sessionId: string, control: AgentPaneControl | null) => void) | undefined, sessionId: string, on: boolean, toggle: () => void): void {
  useEffect(() => {
    if (!enabled || !register) return;
    register(sessionId, { on, toggle });
    return () => register(sessionId, null);
  }, [enabled, register, sessionId, on, toggle]);
}
