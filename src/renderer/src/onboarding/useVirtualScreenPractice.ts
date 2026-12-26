import { useScopedState } from '../hooks/useScopedState';

export type PracticePhase = 'outbound' | 'return' | 'complete';

/** Only the two explicit page activations count. Layout changes, hover and restored
 * page preferences never advance practice. Restart a partial trip on re-entry. */
export function useVirtualScreenPractice(active: boolean, workspaceId: string | null) {
  const [phase, setPhase] = useScopedState<PracticePhase>([active, workspaceId], 'outbound');
  return {
    phase,
    page: phase === 'return' ? 'git' as const : 'terminal' as const,
    show: {
      git: () => { if (active && phase === 'outbound') setPhase('return'); },
      terminal: () => { if (active && phase === 'return') setPhase('complete'); }
    }
  };
}
