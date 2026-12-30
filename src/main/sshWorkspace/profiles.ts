import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import type { SshConnectInput, SshDiscoverInput, SshEndpoint, SshWorkspaceProfile } from '../../shared/sshWorkspace';
import { instanceKey, type Registration } from './registration';
import { writeTextAtomicSync } from '../atomicJson';
import type { CredentialCipher } from '../credentialStorage';
import { assertCredentialStorage } from '../agentApps/credentialPolicy';
import { isValidTokenShape } from '../webAccess/credentials';

/** Only translated, explicitly classified errors may cross the IPC boundary. */
export class SshNotice extends Error {}

const port = z.number().int().min(1).max(65535);
const id = z.string().uuid();
const fingerprint = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);
const endpoint = {
  host: z.string().trim().min(1).max(253).transform(host => host.startsWith('[') && host.endsWith(']')
    ? host.slice(1, -1) : host).refine(host => isIP(host) !== 0 ||
    host.replace(/\.$/, '').split('.').every(label => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(label)))
    .transform(host => host.toLowerCase()),
  port,
  username: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/),
  auth: z.enum(['agent', 'password', 'key'])
};
const inputSchema = z.strictObject({
  ...endpoint, requestId: id, profileId: id.optional(), keyId: id.optional(),
  secret: z.string().max(8192).optional(), link: z.string().max(2048).optional(),
  rememberLink: z.boolean(), trust: fingerprint.optional()
});
const profileSchema = z.strictObject({
  ...endpoint, id, webPort: port, fingerprint,
  instance: instanceKey.optional(),
  keyPath: z.string().max(32768).optional(),
  encryptedLink: z.string().min(1).max(16384).optional()
});
type SavedProfile = z.infer<typeof profileSchema>;
const discoverySchema = inputSchema.omit({ link: true, rememberLink: true });

export function parseDiscoverInput(raw: unknown): SshDiscoverInput {
  const parsed = discoverySchema.safeParse(raw);
  if (!parsed.success) throw new SshNotice(t('请检查 SSH 主机名、用户名和端口（1–65535）。'));
  return parsed.data;
}

export function parseInput(raw: unknown): SshConnectInput {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) throw new SshNotice(t('请检查 SSH 主机名、用户名和端口（1–65535）。'));
  return parsed.data;
}

/** The pasted LAN address is never fetched. SSH always targets the remote loopback. */
export function parseGatewayLink(link: string): { webPort: number; token: string } {
  const raw = link.trim();
  // Require an explicit port as emitted by Web Access. Never send a bearer to an
  // implicit port 80 if the user pastes a partial address or a different link.
  const url = /^http:\/\/(?:\[[^\]]+\]|[^\s\\/:@?#]+):\d{1,5}\/(?:index\.html)?\?token=[A-Za-z0-9_-]+$/i.test(raw)
    ? URL.parse(raw) : null;
  const token = url?.searchParams.get('token');
  if (!url || !isValidTokenShape(token) || url.port === '0') {
    throw new SshNotice(t('请从远端集序的「设置 → 远程访问 → 用网址打开」复制完整网址。'));
  }
  return { webPort: Number(url.port || 80), token };
}

export function sameServer(a: SshEndpoint, b: SshEndpoint): boolean {
  return a.host === b.host && a.port === b.port;
}
function sameLogin(a: SshEndpoint, b: SshEndpoint): boolean {
  return sameServer(a, b) && a.username === b.username;
}

function binding(profile: SavedProfile): string {
  return JSON.stringify([profile.id, profile.host, profile.port, profile.username, profile.webPort, profile.fingerprint]);
}

export interface PreparedLogin {
  profile: Omit<SavedProfile, 'fingerprint' | 'encryptedLink'>;
  pinned?: string;
  token: string;
}
export interface SshIdentity {
  profile: Pick<SavedProfile, 'host' | 'port' | 'username' | 'auth' | 'keyPath'>;
  pinned?: string;
  previous?: Pick<SavedProfile, 'id' | 'webPort' | 'instance'>;
}

/** Tracked separately from synchronized app settings. Removing the last login for a server also removes its pin. */
export class SshProfiles {
  constructor(private readonly file: string, private readonly cipher: CredentialCipher,
    private readonly platform: NodeJS.Platform = process.platform) {}

  private read(): SavedProfile[] {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      const rows = z.array(profileSchema).parse(raw);
      const ids = new Set<string>();
      const pins = new Map<string, string>();
      for (const row of rows) {
        const host = JSON.stringify([row.host, row.port]);
        if (ids.has(row.id) || (pins.has(host) && pins.get(host) !== row.fingerprint)) throw new Error();
        ids.add(row.id);
        pins.set(host, row.fingerprint);
      }
      return rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new SshNotice(t('无法读取 SSH 连接记录。请检查应用数据目录中的 ssh-workspaces.json 和文件权限。'));
    }
  }

  private write(rows: SavedProfile[]): void {
    try { writeTextAtomicSync(this.file, JSON.stringify(rows), { mode: 0o600 }); }
    catch { throw new SshNotice(t('无法保存 SSH 连接记录，请检查磁盘空间和应用数据目录的权限。')); }
  }

  list(): SshWorkspaceProfile[] {
    return this.read().map(({ id, host, port, username, webPort, fingerprint, auth, keyPath, encryptedLink, instance }) => ({
      id, host, port, username, webPort, fingerprint, auth, state: 'offline',
      automatic: !!instance,
      keyName: keyPath ? path.basename(keyPath) : undefined, hasSavedLink: Boolean(encryptedLink)
    }));
  }

  forget(profileId: string): void {
    const rows = this.read();
    const kept = rows.filter(row => row.id !== profileId);
    if (kept.length !== rows.length) this.write(kept);
  }

  private protect<T>(task: () => T): T {
    try {
      assertCredentialStorage(this.cipher.isEncryptionAvailable(), this.platform,
        this.platform === 'linux' ? this.cipher.getSelectedStorageBackend() : undefined);
      return task();
    } catch {
      throw new SshNotice(t('无法使用系统凭据库。请重新粘贴网址并取消保存，或解锁 Windows 账户、macOS 钥匙串或 Linux Secret Service / KWallet。'));
    }
  }

  identity(input: SshDiscoverInput, pickedPath?: string, rows = this.read()): SshIdentity {
    const saved = input.profileId ? rows.find(row => row.id === input.profileId) : undefined;
    if (input.profileId && (!saved || !sameLogin(saved, input))) {
      throw new SshNotice(t('SSH 连接记录已变更，请重新选择或新建连接。'));
    }
    const keyPath = input.auth === 'key' ? (input.keyId ? pickedPath : saved?.keyPath) : undefined;
    if (input.auth === 'key' && !keyPath) throw new SshNotice(t('请重新选择本机的 SSH 私钥文件。'));
    if (input.auth === 'password' && !input.secret) throw new SshNotice(t('请输入 SSH 登录密码。'));
    const { host, port, username, auth } = input;
    return {
      profile: { host, port, username, auth, keyPath },
      pinned: rows.find(row => sameServer(row, input))?.fingerprint,
      previous: saved && { id: saved.id, webPort: saved.webPort, instance: saved.instance }
    };
  }

  discovered(identity: SshIdentity, record: Registration): PreparedLogin {
    const existing = this.read().find(row => sameLogin(row, identity.profile) && row.instance === record.instance);
    return {
      profile: { ...identity.profile, id: existing?.id ?? randomUUID(), webPort: record.port, instance: record.instance },
      pinned: identity.pinned, token: record.ticket
    };
  }

  prepare(input: SshConnectInput, pickedPath?: string): PreparedLogin {
    const rows = this.read();
    const { profile, pinned } = this.identity(input, pickedPath, rows);
    const saved = rows.find(row => row.id === input.profileId);

    let webPort: number, token: string;
    if (input.link?.trim()) {
      ({ webPort, token } = parseGatewayLink(input.link));
      if (saved && webPort !== saved.webPort) {
        throw new SshNotice(t('网址端口与此记录不符。请核对远端网址，或新建 SSH 连接。'));
      }
    } else if (saved?.encryptedLink) {
      webPort = saved.webPort;
      const encrypted = saved.encryptedLink;
      token = this.protect(() => {
        const decoded = JSON.parse(this.cipher.decryptString(Buffer.from(encrypted, 'base64')));
        if (decoded.binding !== binding(saved) || !isValidTokenShape(decoded.token)) throw new Error();
        return decoded.token as string;
      });
    } else {
      throw new SshNotice(t('请粘贴远端集序的网页访问网址。'));
    }
    const existing = rows.find(row => sameLogin(row, input) && row.webPort === webPort && !row.instance);
    return {
      profile: { ...profile, id: existing?.id ?? randomUUID(), webPort }, pinned, token
    };
  }

  save(login: PreparedLogin, verified: string, rememberLink: boolean): void {
    const rows = this.read();
    const row: SavedProfile = { ...login.profile, fingerprint: verified };
    if (rows.some(item => sameServer(row, item) && verified !== item.fingerprint)) {
      throw new SshNotice(t('SSH 主机指纹已变更，连接已阻止。请先向管理员核实。'));
    }
    if (rememberLink && !row.instance) {
      const data = JSON.stringify({ binding: binding(row), token: login.token });
      row.encryptedLink = this.protect(() => this.cipher.encryptString(data).toString('base64'));
    }
    this.write([row, ...rows.filter(item => item.id !== row.id)]);
  }
}
