import { currentPrincipal } from '../../agent/agentScope';
import type { AppContext } from '../../context';
import { controlRootFor } from '../../../shared/workspaceRoots';
import { HOST_ACTOR_BOUND_TOOL_IDS } from '../../../shared/hostTools';

/** These fields are overwritten at the authenticated GUI/HTTP boundary. */
export const ACTOR_SESSION_ID_ARG = '__actorSessionId';
export const ACTOR_BOUND_TOOL_IDS: readonly string[] = HOST_ACTOR_BOUND_TOOL_IDS;
/** The envelope is for routing. Only the authenticated execution chooses the actor. */
export function resolveToolActor() {
  const principal = currentPrincipal();
  return principal.kind === 'worker' ? { role: 'worker' as const, id: principal.sessionId } : { role: 'host' as const, id: 'host' };
}
export function resolveActorWorkspaceId(ctx: AppContext, args?: Record<string, unknown>): string {
  const actor = resolveToolActor();
  if (actor.role === 'worker') {
    const parent = actor.id.startsWith('bg-')
      ? ctx.bgTasks?.taskParentPairs().find(task => task.id === actor.id.slice(3))?.parentSessionId : undefined;
    const workspaceId = ctx.sessions.get(parent ?? actor.id)?.workspaceId;
    if (!workspaceId) throw new Error('actor workspace is unavailable');
    return workspaceId;
  }
  const caller = currentPrincipal();
  if (caller.workspaceId) return caller.workspaceId;
  return (typeof args?.workspaceId === 'string' ? args.workspaceId.trim() : '') || ctx.resolveBubbleWorkspaceId();
}
export function resolveActorControlRoot(ctx: AppContext, args?: Record<string, unknown>): string {
  const workspaceId = resolveActorWorkspaceId(ctx, args);
  const matches = ctx.workspaces.list().filter(w => w.id === workspaceId);
  if (matches.length !== 1) throw new Error('workspace not found or ambiguous');
  return controlRootFor(matches[0]!);
}
