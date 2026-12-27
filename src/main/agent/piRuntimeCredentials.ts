import type { CredentialStore } from '@earendil-works/pi-ai';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { t } from '../../shared/i18n';

/** Scoped to a single SDK connection, never serialized to a task, log or command line. */
export interface RuntimeCredential { key: string; providerDigest: string }
export function piProviderDigest(entry: unknown): string {
  return createHash('sha256').update(JSON.stringify(entry ?? null)).digest('base64url');
}

export function runtimeCredentials(providerId: string, credential: RuntimeCredential, modelsPath: string): CredentialStore {
  if (!credential?.key) throw new Error(t('默认供应商还没填写 API Key。请填写并保存后继续。'));
  const checkTarget = () => {
    try {
      const entry = JSON.parse(readFileSync(modelsPath, 'utf8')).providers?.[providerId];
      if (entry && !Object.hasOwn(entry, 'apiKey') && piProviderDigest(entry) === credential.providerDigest) return;
    } catch { /* Never include a JSON parser excerpt in a diagnostic. */ }
    throw new Error(t('模型连接配置在准备期间变化，请重试'));
  };
  checkTarget();
  return {
    async read(id) {
      if (id !== providerId) return;
      checkTarget();
      return { type: 'api_key', key: credential.key };
    },
    async list() { return [{ providerId, type: 'api_key' }]; },
    async modify() { throw new Error('Read-only Muster credentials'); },
    async delete() { throw new Error('Read-only Muster credentials'); }
  };
}
