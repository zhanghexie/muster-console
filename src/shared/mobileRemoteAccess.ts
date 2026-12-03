export interface PairedMobileDevice {
  id: string;
  name: string;
  pairedAt: number;
  connected: boolean;
}

export interface MobileRemoteStatus {
  running: boolean;
  canPair: boolean;
  disabledReason: string;
  rendezvousReady?: boolean;
  rendezvousMessage?: string;
  devices: PairedMobileDevice[];
}

export interface MobilePairingInvite {
  link: string;
  expiresAt: number;
  qrDataUrl: string;
}

export type MobileRemoteResult<T> = ({ ok: true } & T) | { ok: false; error: string };
