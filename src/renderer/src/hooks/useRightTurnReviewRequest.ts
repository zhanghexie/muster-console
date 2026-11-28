import { useEffect, type Dispatch, type MutableRefObject } from 'react';
import { activeRightTab, type RightAction, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import type { useUiStore } from '../store';

/** Consume one review navigation request only in its originating workspace and session. */
export function useRightTurnReviewRequest(request: ReturnType<typeof useUiStore>['openTurnReview'], clear: () => void,
  workspaceId: string, sessionId: string, model: MutableRefObject<RightWorkspaceModel>, dispatch: Dispatch<RightAction>): void {
  useEffect(() => {
    if (!request) return;
    clear();
    if (request.workspaceId !== workspaceId || request.sessionId !== sessionId) return;
    const current = activeRightTab(model.current)?.content;
    const repoPath = current && (current.kind === 'git' || current.kind === 'diff' || current.kind === 'review') ? current.repoPath : undefined;
    dispatch({ type: 'open', content: { ...request.content, repoPath }, source: 'keep', scope: 'session' });
  }, [request, clear, workspaceId, sessionId, model, dispatch]);
}
