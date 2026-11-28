import { useEffect } from 'react';

const sinks = new Map<symbol, (message: string) => void>();

/** Register a UI notification sink while its orchestrator surface is mounted. */
export function useOrchestratorFeedback(notify: (message: string) => void): void {
  useEffect(() => {
    const owner = Symbol('orchestrator feedback');
    sinks.set(owner, notify);
    return () => { sinks.delete(owner); };
  }, [notify]);
}

export function reportOrchestratorFeedback(message: string): void {
  const active = Array.from(sinks.values()).at(-1);
  active?.(message);
}
