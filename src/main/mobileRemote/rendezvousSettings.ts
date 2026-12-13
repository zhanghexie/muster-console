import { readFileSync, rmSync } from 'node:fs';
import { MOBILE_GLOBAL_ORIGIN } from '../../../packages/mobile-protocol';
import { ownObject } from '../../../packages/mobile-protocol/wire';
import { t } from '../../shared/i18n';
import type { MobileRendezvousSettings } from '../../shared/mobileRemoteAccess';
import { assertCredentialStorage } from '../agentApps/credentialPolicy';
import { writeTextAtomicSync } from '../atomicJson';
import type { CredentialCipher } from '../credentialStorage';
import { rendezvousOrigin, validRendezvousKey } from './rendezvousClient';

type RendezvousEnvironment = {
  MUSTER_MOBILE_RENDEZVOUS_URL?: string;
  MUSTER_MOBILE_RENDEZVOUS_KEY?: string;
};

interface SavedRendezvous {
  origin: string;
  encryptedKey: string;
}

export const OFFICIAL_MOBILE_RENDEZVOUS_ORIGIN = MOBILE_GLOBAL_ORIGIN;

type RendezvousConnection = { origin: string; key: string } | { origin: string; official: true };

export interface ResolvedMobileRendezvous {
  settings: MobileRendezvousSettings;
  connection?: RendezvousConnection;
  error?: string;
}

function normalizedOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try { return rendezvousOrigin(value.trim()).origin; }
  catch { return undefined; }
}

function usesEnvironment(env: RendezvousEnvironment): boolean {
  return env.MUSTER_MOBILE_RENDEZVOUS_URL !== undefined || env.MUSTER_MOBILE_RENDEZVOUS_KEY !== undefined;
}

function emptyRendezvous(): ResolvedMobileRendezvous {
  return { settings: { source: 'none', hasKey: false } };
}

export class MobileRendezvousSettingsStore {
  constructor(
    private readonly file: string,
    private readonly cipher: CredentialCipher,
    private readonly platform: NodeJS.Platform,
    private readonly officialOrigin?: string
  ) {}

  private defaultSelection(connect: boolean): ResolvedMobileRendezvous {
    const origin = this.officialOrigin;
    if (!origin) return emptyRendezvous();
    return {
      settings: { source: 'official', hasKey: false },
      ...(connect ? { connection: { origin, official: true } } : {})
    };
  }

  resolve(env: RendezvousEnvironment, connect = true): ResolvedMobileRendezvous {
    if (usesEnvironment(env)) {
      const origin = normalizedOrigin(env.MUSTER_MOBILE_RENDEZVOUS_URL);
      const key = env.MUSTER_MOBILE_RENDEZVOUS_KEY?.trim();
      const settings: MobileRendezvousSettings = { source: 'environment', ...(origin ? { origin } : {}), hasKey: !!key };
      return origin && key && validRendezvousKey(key)
        ? { settings, connection: { origin, key } }
        : { settings, error: t('公网信令启动配置不完整，请检查环境变量中的信令地址和密钥。') };
    }

    let settings: MobileRendezvousSettings = { source: 'saved', hasKey: false };
    try {
      const stored = this.readSaved();
      if (!stored) return this.defaultSelection(connect);
      settings = { source: 'saved', origin: stored.origin, hasKey: true };
      return connect ? { settings, connection: { origin: stored.origin, key: this.decryptKey(stored) } } : { settings };
    } catch (error) {
      return { settings, error: error instanceof Error ? error.message : t('无法读取手机公网信令配置。') };
    }
  }

  save(change: unknown, env: RendezvousEnvironment): ResolvedMobileRendezvous {
    if (usesEnvironment(env)) throw new Error(t('公网信令由启动环境配置，请修改环境变量后重新启动桌面应用。'));
    if (change === null) {
      try { rmSync(this.file, { force: true }); }
      catch { throw new Error(t('无法清除手机公网信令配置，请检查应用数据目录权限后重试。')); }
      return this.defaultSelection(true);
    }

    const value = ownObject(change);
    const origin = normalizedOrigin(value?.origin);
    if (!origin) throw new Error(t('请输入信令服务的 HTTPS 地址，仅包含域名和可选端口。'));

    let key: string;
    if (value?.key === undefined) {
      const stored = this.readSaved();
      if (stored?.origin !== origin) throw new Error(t('首次配置或更换信令地址时，请输入该服务的密钥。'));
      key = this.decryptKey(stored);
    } else {
      if (typeof value.key !== 'string' || !validRendezvousKey(value.key.trim())) {
        throw new Error(t('信令密钥需要 32–128 个字母、数字、下划线或连字符。'));
      }
      key = value.key.trim();

      this.assertStorage();
      let encryptedKey: string;
      try { encryptedKey = this.cipher.encryptString(JSON.stringify({ origin, key })).toString('base64'); }
      catch { throw new Error(t('无法加密手机公网信令密钥，请检查系统凭据存储后重试。')); }
      try { writeTextAtomicSync(this.file, JSON.stringify({ version: 1, origin, encryptedKey }), { mode: 0o600 }); }
      catch { throw new Error(t('无法保存手机公网信令配置，请检查应用数据目录权限后重试。')); }
    }

    return { settings: { source: 'saved', origin, hasKey: true }, connection: { origin, key } };
  }

  private readSaved(): SavedRendezvous | undefined {
    let text: string;
    try { text = readFileSync(this.file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error(t('无法读取手机公网信令配置，请检查应用数据目录权限。'));
    }

    try {
      const value = ownObject(JSON.parse(text));
      const origin = normalizedOrigin(value?.origin);
      if (value?.version === 1 && origin && value.origin === origin && typeof value.encryptedKey === 'string' && value.encryptedKey) {
        return { origin, encryptedKey: value.encryptedKey };
      }
    } catch { /* Preserve the file until the user explicitly replaces or clears it. */ }
    throw new Error(t('已保存的手机公网信令配置无法读取，请重新输入地址和密钥。'));
  }

  private decryptKey(stored: SavedRendezvous): string {
    this.assertStorage();
    try {
      const value = ownObject(JSON.parse(this.cipher.decryptString(Buffer.from(stored.encryptedKey, 'base64'))));
      // The deployment origin must match the origin sealed with the key.
      if (value?.origin === stored.origin && typeof value.key === 'string' && validRendezvousKey(value.key)) return value.key;
    } catch { /* The ciphertext may have become unreadable after a system account change. */ }
    throw new Error(t('已保存的手机公网信令密钥无法解密，请重新输入密钥。'));
  }

  private assertStorage(): void {
    try {
      assertCredentialStorage(this.cipher.isEncryptionAvailable(), this.platform,
        this.platform === 'linux' ? this.cipher.getSelectedStorageBackend() : undefined);
    } catch {
      throw new Error(t('系统凭据存储不可用。Windows 请登录当前账户，macOS 请解锁钥匙串，Linux 请启用 Secret Service 或 KWallet 后重试。'));
    }
  }
}
