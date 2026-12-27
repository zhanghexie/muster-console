import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { validNewAccountPassword } from '../../shared/accountSync';
import { t } from '../../shared/i18n';
import { randomId, type PasswordEnvelope } from './crypto';
import { AccountNotice } from './notice';
import { AccountFailure } from './transport';

export type PasswordCredential = PasswordEnvelope & { auth: string };
const format = 'scrypt-v1';
const context = (email: string, salt: string) =>
  Buffer.from(JSON.stringify(['muster/account-password', format, email.trim().toLowerCase(), salt]));

/** Fixed locally, never take memory or work factors from a network response.
 * Split a single KDF output into a login credential and a local encryption key.
 * The latter never leaves the callback or enters the persisted device profile. */
export async function withPassword<T>(email: string, password: string, salt: string,
  use: (keys: { auth: string; wrap(root: string): PasswordCredential; open(lock: PasswordEnvelope): string }) => T | Promise<T>
): Promise<T> {
  const aad = context(email, salt);
  const material = Buffer.from(password.normalize('NFC'), 'utf8');
  let bytes: Buffer | undefined;
  try {
    bytes = await new Promise<Buffer>((resolve, reject) => {
      scrypt(material, aad, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
        (error, key) => error ? reject(error) : resolve(key));
    });
    const auth = bytes.subarray(0, 32).toString('base64url');
    const key = bytes.subarray(32);
    return await use({
      auth,
      wrap(root) {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, nonce);
        cipher.setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(Buffer.from(root, 'base64url')), cipher.final()]);
        const wrapped = Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64url');
        return { kdf: format, salt, wrapped, auth };
      },
      open(lock) {
        if (lock.kdf !== format || lock.salt !== salt) throw new AccountFailure('credentials');
        try {
          const input = Buffer.from(lock.wrapped, 'base64url');
          if (input.length !== 60) throw new Error();
          const cipher = createDecipheriv('aes-256-gcm', key, input.subarray(0, 12));
          cipher.setAAD(aad);
          cipher.setAuthTag(input.subarray(-16));
          return Buffer.concat([cipher.update(input.subarray(12, -16)), cipher.final()]).toString('base64url');
        } catch { throw new AccountFailure('credentials'); }
      }
    });
  } finally {
    bytes?.fill(0);
    material.fill(0);
  }
}

export function newPassword(email: string, password: string, root: string): Promise<PasswordCredential> {
  if (!validNewAccountPassword(password, email)) {
    throw new AccountNotice(t('请设置至少 15 个字符的独立密码，避免使用常见密码或邮箱地址。'));
  }
  return withPassword(email, password, randomId(), keys => keys.wrap(root));
}
