import React from 'react';
import type { SessionMeta } from '../../../shared/types';
import { useSessionQuery, useSessionSelector } from '../store';
import { isWebGateway } from '../webGatewayEnvironment';
import type { Props } from './agentComposer/composerTypes';
import { useComposerSessionActions } from './agentComposer/useComposerSessionActions';
import { AgentComposer } from './AgentComposer';

function sameSessionActionFields(a: SessionMeta | undefined, b: SessionMeta | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.workspaceId === b.workspaceId &&
    a.type === b.type &&
    a.hidden === b.hidden &&
    a.retainedWorktreeOnly === b.retainedWorktreeOnly &&
    a.worktreeCleanupPending === b.worktreeCleanupPending &&
    a.archived === b.archived &&
    a.pinned === b.pinned &&
    a.name === b.name &&
    a.cwd === b.cwd &&
    a.worktreePath === b.worktreePath &&
    a.runtime === b.runtime &&
    a.sourceRoot?.rootId === b.sourceRoot?.rootId &&
    a.sourceRoot?.path === b.sourceRoot?.path &&
    a.workerDelivery?.deliveryRef === b.workerDelivery?.deliveryRef
  );
}

/** Only a live chat mounts session commands, which can themselves open a task form. */
export const SessionComposer = React.memo(function SessionComposer(props: Props) {
  const { workspaceId, sessionId, surfaceKind, creation, interactionActive = true, disabled } = props;
  const enabled = !creation && interactionActive && !disabled && !isWebGateway() && (!!sessionId || surfaceKind === 'dispatch');
  const sessionQuery = useSessionQuery();
  const currentSession = useSessionSelector(
    enabled ? sessionId : undefined,
    session => session,
    sameSessionActionFields
  );
  const sessionActions = useComposerSessionActions({
    workspaceId,
    sessionId,
    currentSession,
    getSessions: sessionQuery.getSessions,
    workCommands: surfaceKind === 'gui-session' ? 'gui' : undefined,
    enabled
  });
  return <AgentComposer {...props} sessionActions={sessionActions} />;
});
