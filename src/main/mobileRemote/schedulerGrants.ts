import { createHmac, timingSafeEqual } from 'node:crypto';

/** Passed only by the authenticated transport, never decoded from a mobile request. */
export interface MobileSchedulerBinding {
  readonly remoteScope: string;
  readonly signal: AbortSignal;
}

export interface MobileSchedulerGrant extends MobileSchedulerBinding {
  signQueuedInput(digest: string): string;
}

/** The pairing outlives any one WebRTC connection. Revocation retires its signal
 * even if the phone disconnected before the scheduler started using a tool. */
export class MobileSchedulerGrants {
  private readonly devices = new Map<string, { grant: MobileSchedulerGrant; controller: AbortController }>();

  constructor(private readonly hostId: string) {}

  register({ id, secret }: { id: string; secret: string }): void {
    const sign = (purpose: string, digest?: string) => createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(JSON.stringify([purpose, this.hostId, id, digest])).digest('hex');
    const controller = new AbortController();
    const grant: MobileSchedulerGrant = {
      remoteScope: sign('mobile-delivery-v1'),
      signal: controller.signal,
      signQueuedInput: digest => sign('mobile-scheduler-queue-v1', digest)
    };
    this.revoke(id);
    this.devices.set(id, { grant, controller });
  }

  forDevice(id: string): MobileSchedulerGrant | undefined {
    return this.devices.get(id)?.grant;
  }

  signalFor(scope: string): AbortSignal | undefined {
    for (const { grant } of this.devices.values()) if (grant.remoteScope === scope) return grant.signal;
  }

  /** A queue row carries only a one-message proof, never a device ID, scope or key. */
  restore(digest: string, proof: string): MobileSchedulerBinding | undefined {
    if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)) return;
    const provided = Buffer.from(proof, 'hex');
    for (const { grant } of this.devices.values()) {
      if (timingSafeEqual(provided, Buffer.from(grant.signQueuedInput(digest), 'hex'))) {
        return { remoteScope: grant.remoteScope, signal: grant.signal };
      }
    }
  }

  revoke(id: string): void {
    const device = this.devices.get(id);
    this.devices.delete(id);
    device?.controller.abort();
  }

  close(): void {
    for (const id of this.devices.keys()) this.revoke(id);
  }
}
