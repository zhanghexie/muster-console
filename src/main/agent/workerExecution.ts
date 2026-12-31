import type { AppContext } from '../context';

/** Pin the session generation before any approval or slow transport read. The
 * host rotates the token on archive even if the same row is later restored. */
export function captureWorkerSession(ctx: Pick<AppContext, 'sessions'>, sessionId: string) {
  const { sessions } = ctx;
  const row = sessions.peek(sessionId);
  const workspaceId = row?.workspaceId;
  const token = sessions.sessionScopeToken(sessionId);
  const isCurrent = () => !!row && !!token && !row.archived && row.workspaceId === workspaceId &&
    sessions.peek(sessionId) === row && sessions.sessionScopeToken(sessionId) === token;
  return {
    sessionId, workspaceId, isCurrent,
    assertCurrent() {
      if (!isCurrent()) throw new Error('The originating Worker session has closed or changed.');
    }
  };
}
