import { createHash, randomUUID } from 'node:crypto';
import { currentAgentSessionId, isSchedulerInvocation } from '../agent/agentScope';
import { currentDeliveryTurn } from '../agent/orchestrator/deliveryOrigin';
import { currentToolInvocation } from '../runtimeKernel/toolInvocation';
import type { DelegateTaskInput } from './delegate';

export interface DelegatePrincipal {
  owner: 'scheduler' | 'worker' | 'desktop' | 'host';
  callerSessionId?: string;
  schedulerSessionId?: string;
  remote?: boolean;
  remoteScope?: string;
}

export interface DelegateRequest {
  principal: DelegatePrincipal;
  fingerprint: string;
}

export function delegateDigest(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The same model turn may contain several intentional requests with identical text. */
export function delegateCreationKey(workspaceId: string): string {
  const call = currentToolInvocation();
  if (!call?.turnId || !call.toolCallId) return 'delegate:' + randomUUID();
  return 'delegate:' + delegateDigest(JSON.stringify([workspaceId, call.sessionId, call.schedulerSessionId, call.remoteScope,
    call.turnId, call.toolCallId, call.actionId, currentAgentSessionId(), isSchedulerInvocation()]));
}

export function delegatePrincipal(input: DelegateTaskInput): DelegatePrincipal {
  const actor = currentAgentSessionId();
  const call = (!actor && isSchedulerInvocation() && input.workspaceId
    ? currentDeliveryTurn(input.workspaceId) : undefined) ?? currentToolInvocation();
  const remote = call?.remote === true || input.extensionMeta?.deliveryRemote === '1';
  const remoteScope = call?.remoteScope ?? input.extensionMeta?.deliveryRemoteScope;
  const origin = remote ? { remote: true, remoteScope } : {};
  if (actor) return { owner: 'worker', callerSessionId: actor, ...origin };
  if (isSchedulerInvocation()) return { owner: 'scheduler', schedulerSessionId: call?.schedulerSessionId ?? input.extensionMeta?.deliveryBranch,
    ...origin };
  return { owner: input.desktopUserInstruction ? 'desktop' : 'host', ...origin };
}

/** Compare normalized input before dynamic choices (avatar, queue position, model route) are sampled. */
export function delegateFingerprint(value: unknown): string {
  return delegateDigest(JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item));
}

export function delegateRequest(input: DelegateTaskInput): DelegateRequest {
  const principal = delegatePrincipal(input);
  const { isCancelled, select, creationKey, attachments, queueControl, queueRequest, ...args } = input;
  return { principal, fingerprint: delegateFingerprint([principal, args, attachments?.map(file => [
    file.id, file.mimeType, file.name, delegateDigest(file.data)
  ])]) };
}
