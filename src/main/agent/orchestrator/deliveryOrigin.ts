import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { messagingAssistantIdForUserMessage } from '../../messaging/sessionAuthority';
import type { WsAgentBucket } from './types';

/** The host owns this scope. A quoted prompt or model tool argument can never mint a source. */
interface DeliveryTurn {
  workspaceId: string;
  schedulerSessionId?: string;
  remote: boolean;
  remoteScope?: string;
  remoteSignal?: AbortSignal;
  turnId: string;
  userInputId?: string;
  userInputDigest?: string;
  active: boolean;
  lifetime: AbortController;
}

const current = new AsyncLocalStorage<DeliveryTurn>();
const active = new WeakMap<WsAgentBucket, DeliveryTurn>();

export const deliveryDigest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function currentDeliveryTurn(workspaceId: string): Readonly<DeliveryTurn> | undefined {
  const turn = current.getStore();
  return turn?.active && turn.workspaceId === workspaceId ? turn : undefined;
}

export function runOutsideDeliveryTurn<T>(run: () => T): T {
  return current.exit(run);
}

/** Native tools arrive through the GUI gateway, which deliberately clears the
 * ambient scheduler identity. Re-enter only this connection's live origin. */
export function captureDeliveryTurn(workspaceId: string) {
  const captured = current.getStore();
  return <T>(run: () => T): T => {
    if (!captured) return current.exit(run);
    if (!captured.active || captured.workspaceId !== workspaceId) throw new Error('Scheduler delivery turn has ended');
    return current.run(captured, run);
  };
}

export function consumeDeliverySteer(bucket: WsAgentBucket, inputId: string, text: string): void {
  const turn = active.get(bucket);
  if (turn?.active && !turn.remote) {
    turn.userInputId = inputId;
    turn.userInputDigest = deliveryDigest(text);
  }
}

export async function runWithDeliveryOrigin<T>(bucket: WsAgentBucket, workspaceId: string, turnId: string,
  userInputId: string | undefined, remote: boolean, run: () => Promise<T>,
  options: { text?: string; remoteScope?: string; remoteSignal?: AbortSignal } = {}): Promise<T> {
  const previous = active.get(bucket);
  if (previous) { previous.active = false; previous.lifetime.abort(); }
  // Pin the exact pre-injection text. An edit under the same message ID must
  // not grant a running tool access to a new instruction it never received.
  // A retry carrying only an IM message ID, a desktop submission or a Worker
  // turn cannot recreate the live pairing and the exact host-owned ID pair.
  const paired = remote && options.remoteScope && options.remoteSignal && !options.remoteSignal.aborted &&
    userInputId?.startsWith('im-user-') && messagingAssistantIdForUserMessage(userInputId) === turnId &&
    bucket.workbenchRemoteAssistantId === turnId && typeof options.text === 'string';
  if (remote && !paired) userInputId = undefined;
  const text = userInputId ? options.text ?? bucket.schedulerSession?.deliverySource?.(userInputId)?.content : undefined;
  const turn = { workspaceId, turnId, schedulerSessionId: bucket.schedulerSession?.sessionId,
    remote, remoteScope: remote ? options.remoteScope : undefined, remoteSignal: remote ? options.remoteSignal : undefined, userInputId,
    lifetime: new AbortController(), userInputDigest: typeof text === 'string' ? deliveryDigest(text) : undefined, active: true };
  active.set(bucket, turn);
  try { return await current.run(turn, run); }
  finally {
    turn.active = false;
    turn.lifetime.abort();
    if (active.get(bucket) === turn) active.delete(bucket);
  }
}
