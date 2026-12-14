import React from 'react';
import { useSessionStore } from '../store';
import { isWebGateway } from '../webGatewayEnvironment';
import type { Props } from './agentComposer/composerTypes';
import { useComposerSessionActions } from './agentComposer/useComposerSessionActions';
import { AgentComposer } from './AgentComposer';

/** Only a live chat mounts session commands, which can themselves open a task form. */
export const SessionComposer = React.memo(function SessionComposer(props: Props) {
  const { workspaceId, sessionId, surfaceKind, creation, interactionActive = true, disabled } = props;
  const { sessions } = useSessionStore();
  const sessionActions = useComposerSessionActions({
    workspaceId, sessionId, sessions,
    workCommands: surfaceKind === 'gui-session' ? 'gui' : undefined,
    enabled: !creation && interactionActive && !disabled && !isWebGateway() && (!!sessionId || surfaceKind === 'dispatch')
  });
  return <AgentComposer {...props} sessionActions={sessionActions} />;
});
