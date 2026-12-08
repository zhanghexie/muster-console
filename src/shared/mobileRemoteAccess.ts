export interface PairedMobileDevice {
  id: string;
  name: string;
  pairedAt: number;
  connected: boolean;
}

export interface MobileRendezvousSettings {
  source: 'official' | 'environment' | 'saved' | 'none';
  origin?: string;
  hasKey: boolean;
}

export interface MobileRendezvousChange {
  origin: string;
  key?: string;
}

export interface MobileRemoteStatus {
  running: boolean;
  canPair: boolean;
  disabledReason: string;
  rendezvousReady?: boolean;
  rendezvousMessage?: string;
  rendezvousSettings?: MobileRendezvousSettings;
  pairingEndpoints?: string[];
  pendingInviteId?: string;
  devices: PairedMobileDevice[];
}

export interface MobilePairingInvite {
  id: string;
  endpoint: string;
  link: string;
  expiresAt: number;
  qrDataUrl: string;
}

export type MobileRemoteResult<T> = ({ ok: true } & T) | { ok: false; error: string };
