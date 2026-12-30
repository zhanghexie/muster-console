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
