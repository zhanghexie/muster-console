import { createHmac, randomBytes } from 'node:crypto';
import type { CredentialCipher } from '../credentialStorage';
import { assertCredentialStorage } from '../agentApps/credentialPolicy';
import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';
import { isModelKeyRef, MODEL_KEY_REF } from '../../shared/accountSync';
import type { AppConfig, LlmProviderConfig } from '../../shared/types';

export class LocalProtection {
  constructor(private readonly cipher: CredentialCipher, private readonly platform = process.platform) {}
  check(): void {
    try {
      assertCredentialStorage(this.cipher.isEncryptionAvailable(), this.platform,
        this.platform === 'linux' ? this.cipher.getSelectedStorageBackend() : undefined);
    } catch {
      throw new AccountNotice(t('系统凭据库不可用。Windows 请登录原账户，macOS 请解锁钥匙串，Linux 请启用 Secret Service 或 KWallet 后重试。'));
    }
  }
  seal(data: unknown): string {
    this.check();
    try { return this.cipher.encryptString(JSON.stringify(data)).toString('base64'); }
    catch { throw new AccountNotice(t('系统无法安全保存凭据，请解锁系统凭据库后重试。')); }
  }
  open(ciphertext: string): unknown {
    this.check();
    try { return JSON.parse(this.cipher.decryptString(Buffer.from(ciphertext, 'base64'))); }
    catch { throw new AccountNotice(t('无法读取加密凭据，请用原系统账户解锁凭据库后重试。')); }
  }
}

const handleSecret = randomBytes(32);
function handle(p: Pick<LlmProviderConfig, 'id' | 'baseUrl' | 'apiKey'>): string {
  if (!p.apiKey) return '';
  return MODEL_KEY_REF + createHmac('sha256', handleSecret)
    .update(JSON.stringify([p.id, p.baseUrl, p.apiKey])).digest('base64url');
}
export function forSettings(cfg: AppConfig): AppConfig {
  const providers = cfg.llm?.providers.map(p => ({ ...p, apiKey: handle(p) }));
  const active = providers?.find(p => p.id === cfg.llm?.activeProviderId);
  return { ...cfg, llm: cfg.llm && providers && { ...cfg.llm, providers },
    openai: { ...cfg.openai, apiKey: active?.apiKey ?? '' } };
}

/** A renderer-supplied reference is valid for just one current provider and exact destination. */
export function resolveKey(cfg: AppConfig, input: { id?: string; apiKey: string; baseUrl: string }): string {
  const key = input.apiKey?.trim();
  if (!isModelKeyRef(key)) return key ?? '';
  const saved = cfg.llm?.providers.find(p => (!input.id || p.id === input.id) && p.baseUrl === input.baseUrl && handle(p) === key);
  if (!saved) throw new AccountNotice(t('密钥或服务商地址已更改，请刷新设置或重新填写 API Key。'));
  return saved.apiKey;
}
export function resolveSettingsPatch(cfg: AppConfig, patch: Partial<AppConfig>): Partial<AppConfig> {
  if (!patch.llm && !patch.openai) return patch;
  const next = { ...patch };
  if (patch.llm) {
    next.llm = { ...patch.llm, providers: patch.llm.providers.map(p => ({ ...p, apiKey: resolveKey(cfg, p) })) };
    delete next.openai;
  } else if (patch.openai) {
    next.openai = { ...patch.openai, apiKey: resolveKey(cfg, { ...patch.openai, id: cfg.llm?.activeProviderId }) };
  }
  return next;
}

type StoredConfig = AppConfig & { protectedModelKeys: string };
function lockedError(): Error { return new AccountNotice(t('已保护的模型密钥无法读取，请解锁系统凭据库并重启。原配置已保留。')); }

/** Stored alongside the sanitized configuration so a single atomic rename commits both halves. */
export class ModelKeyProtection {
  private ciphertext?: string;
  private protection?: LocalProtection;
  private unreadable = false;
  private lockedConfig?: string;
  private cachedRows?: string;
  get active(): boolean { return this.ciphertext !== undefined; }
  get locked(): boolean { return this.unreadable; }
  attach(protection: LocalProtection): void { this.protection = protection; }

  read(cfg: AppConfig, encrypted: unknown): AppConfig {
    if (encrypted === undefined && !this.active) return cfg;
    if (encrypted === undefined && this.active) throw lockedError();
    this.unreadable = true;
    this.cachedRows = undefined;
    // Never trust an injected plaintext fallback alongside a damaged or locked encrypted record.
    cfg = { ...cfg, openai: { ...cfg.openai, apiKey: '' },
      llm: cfg.llm && { ...cfg.llm, providers: cfg.llm.providers.map(p => ({ ...p, apiKey: '' })) } };
    this.lockedConfig = JSON.stringify(cfg.llm);
    if (typeof encrypted !== 'string' || !encrypted) {
      this.ciphertext ??= '';
      return cfg;
    }
    this.ciphertext = encrypted;
    // ConfigManager is created before Electron is ready. No keychain access until attach().
    if (!this.protection) return cfg;
    try {
      const rows = this.protection.open(encrypted);
      if (!Array.isArray(rows) || rows.length !== cfg.llm?.providers.length) throw lockedError();
      const providers = cfg.llm.providers.map((provider, i) => {
        const row = rows[i];
        if (row?.id !== provider.id || row.baseUrl !== provider.baseUrl || typeof row.key !== 'string') throw lockedError();
        return { ...provider, apiKey: row.key };
      });
      this.cachedRows = JSON.stringify(rows);
      this.unreadable = false;
      return { ...cfg, llm: { ...cfg.llm, providers },
        openai: { ...cfg.openai, apiKey: providers.find(p => p.id === cfg.llm?.activeProviderId)?.apiKey ?? '' } };
    } catch { return cfg; }
  }
  begin(): void {
    if (this.unreadable || !this.protection) throw lockedError();
    this.protection.check();
    this.ciphertext ??= '';
  }
  cancelBegin(): void { if (!this.unreadable) { this.ciphertext = undefined; this.cachedRows = undefined; } }

  serialize(cfg: AppConfig): AppConfig | StoredConfig {
    if (!this.active) return cfg;
    if (this.unreadable) {
      if (this.ciphertext && this.lockedConfig === JSON.stringify(cfg.llm)) return { ...cfg, protectedModelKeys: this.ciphertext };
      throw lockedError();
    }
    if (!this.protection) throw lockedError();
    const keys = cfg.llm?.providers.map(p => ({ id: p.id, baseUrl: p.baseUrl, key: p.apiKey })) ?? [];
    const contents = JSON.stringify(keys);
    const protectedModelKeys = this.cachedRows === contents && this.ciphertext
      ? this.ciphertext : this.protection.seal(keys);
    this.cachedRows = contents;
    this.ciphertext = protectedModelKeys;
    return { ...cfg, protectedModelKeys, openai: { ...cfg.openai, apiKey: '' },
      llm: cfg.llm && { ...cfg.llm, providers: cfg.llm.providers.map(p => ({ ...p, apiKey: '' })) } };
  }
}
