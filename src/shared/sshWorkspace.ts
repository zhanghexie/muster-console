/** Desktop-only. A remote workbench never becomes a local WorkspaceInfo. */
export type SshAuth = 'agent' | 'password' | 'key';
export interface SshEndpoint {
  host: string;
  port: number;
  username: string;
}

export function sshAddress({ username, host, port }: SshEndpoint): string {
  return username + '@' + (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + port;
}

/** Port mappings often share a single loopback address. Keep the port in their short label. */
export function deviceLabel(endpoint: SshEndpoint): string {
  return endpoint.port === 22 ? endpoint.host : sshAddress(endpoint).slice(endpoint.username.length + 1);
}

export interface SshWorkspaceTarget extends SshEndpoint {
  webPort: number;
}

export interface SshWorkspaceProfile extends SshWorkspaceTarget {
  id: string;
  fingerprint: string;
  auth: SshAuth;
  keyName?: string;
  hasSavedLink: boolean;
  automatic?: boolean;
  state: 'offline' | 'connected' | 'interrupted';
  /** A live device can provide capacity even with no remote window. */
  windowOpen?: boolean;
  error?: string;
}

export interface SshConnectInput extends SshEndpoint {
  requestId: string;
  profileId?: string;
  auth: SshAuth;
  /** Native picker handle, never a renderer-supplied local path. */
  keyId?: string;
  /** SSH password or private key passphrase. Never persisted. */
  secret?: string;
  /** Manual fallback for a gateway without discovery. */
  link?: string;
  rememberLink: boolean;
  /** A first connection may proceed only with the exact fingerprint the user reviewed. */
  trust?: string;
}

export type SshReply<T = object> = ({ ok: true } & T) | { ok: false; error: string };
export type SshConnectReply = SshReply<{ id: string }> | {
  ok: false;
  error: string;
  fingerprint: string;
  /** On a mismatch the UI may only cancel, never blindly replace a pin. */
  previous?: string;
};
export type SshListReply = SshReply<{ profiles: SshWorkspaceProfile[] }>;
export type SshKeyReply = SshReply<{ key?: { id: string; name: string } }>;

export type SshDiscoverInput = Omit<SshConnectInput, 'link' | 'rememberLink'>;
export interface SshWorkspaceChoice {
  /** A short-lived, single-use handle. Only the desktop main process knows the remote ID and credential. */
  choiceId: string;
  name: string;
  path: string;
  webPort: number;
  active: boolean;
}
export type SshDiscoverReply = SshConnectReply | { ok: true; choices: SshWorkspaceChoice[]; warning?: string };
export type SshHostingStatus = { enabled: boolean; available: boolean; message?: string };

/** Opaque checkout handles bind an opened workspace, source root, physical path and origin. */
export interface DeviceCheckout {
  id: string;
  name: string;
  path: string;
  limit: number;
  hasBase: boolean;
}
export interface DeviceShare {
  enabled: boolean;
  limit: number;
  checkout?: string;
  candidates: DeviceCheckout[];
  message?: string;
}
export interface DeviceOverview {
  workspace: string;
  localLimit?: number;
  workspaceLimit?: number;
  source?: string;
  receive: number;
  message?: string;
  devices: Record<string, DeviceShare>;
}
export type DeviceChange =
  | { action: 'limit'; limit: number }
  | { action: 'receive'; source: string; limit: number }
  | { action: 'share'; profileId: string; source: string; checkout: string; limit: number };

/** Saved on the coordinator's own session. Contains no remote paths or credentials. */
export interface DeviceExecution {
  profileId: string;
  label: string;
  job: string;
  source: string;
  checkout: string;
  base: string;
}
