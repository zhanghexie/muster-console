import {
  constants, createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPair,
  privateDecrypt, publicEncrypt, randomBytes
} from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';

export const identifier = z.string().regex(/^[\w-]{43}$/);
const publicKey = z.string().regex(/^[\w-]{500,600}$/);
const device = z.strictObject({ id: identifier, label: z.string().min(1).max(120), publicKey, challenge: identifier, seen: z.number().int().nonnegative() });
export const member = device.pick({ id: true, publicKey: true }).extend({ pin: z.string().regex(/^[A-Z2-9]{20}$/) });
const vault = z.strictObject({
  id: identifier,
  sealed: z.string().max(1024 * 1024).regex(/^[\w-]{40,}$/),
  grants: z.array(z.strictObject({ device: identifier, wrapped: z.string().regex(/^[\w-]{512}$/) })).max(24)
});
export const passwordEnvelope = z.strictObject({
  kdf: z.literal('scrypt-v1'), salt: identifier, wrapped: z.string().regex(/^[\w-]{80}$/)
});
export type PasswordEnvelope = z.infer<typeof passwordEnvelope>;
export const snapshot = z.strictObject({
  password: passwordEnvelope.optional(),
  account: identifier, device: identifier, revision: z.number().int().nonnegative(), devices: z.array(device).max(24), vault: vault.nullable()
});
export type Snapshot = z.infer<typeof snapshot>;
export type Member = z.infer<typeof member>;
export type Vault = z.infer<typeof vault>;
export interface KeyPair { publicKey: string; privateKey: string }

const label = 'muster/account-sync/v1';
export const randomId = () => randomBytes(32).toString('base64url');
export const digest = (input: string) => createHash('sha256').update(input).digest('base64url');
export async function deviceKeys(): Promise<KeyPair> {
  const pair = await promisify(generateKeyPair)('rsa', { modulusLength: 3072 });
  return {
    publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    privateKey: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
  };
}

// Only the owner of the new device and the person approving it see the pin.
// The service cannot substitute a public key or deliver a vault of its own to a fresh device.
export function makePin(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...randomBytes(20)].map(n => alphabet[n & 31]).join('');
}
export function challenge(publicKey: string, pin: string): string {
  return createHmac('sha256', pin).update(label + '/pair/' + publicKey).digest('base64url');
}
export function recoveryCode(root: string): string {
  return 'MS1-' + Buffer.from(root, 'base64url').toString('hex').toUpperCase().match(/.{8}/g)!.join('-');
}
export function parseRecovery(code: string): string {
  const value = code.toUpperCase().replace(/[-\s]/g, '');
  if (!/^MS1[A-F0-9]{64}$/.test(value)) throw new AccountNotice(t('恢复码格式不正确，请输入完整的 MS1 恢复码。'));
  return Buffer.from(value.slice(3), 'hex').toString('base64url');
}
// Independent domain-separated keys, with a high-entropy random input (never a user password).
function subkey(root: string, purpose: string): Buffer {
  return createHmac('sha256', Buffer.from(root, 'base64url')).update(label + '/' + purpose).digest();
}
export function proof(root: string): string { return subkey(root, 'write').toString('base64url'); }

function wrapOptions(account: string, vaultId: string, deviceId: string) {
  return { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
    oaepLabel: Buffer.from(JSON.stringify([label, account, vaultId, deviceId])) };
}
export function unwrap(data: Snapshot, privateKey: string): string | undefined {
  const entry = data.vault?.grants.find(item => item.device === data.device);
  if (!data.vault || !entry) return;
  try {
    const value = privateDecrypt({
      key: createPrivateKey({ key: Buffer.from(privateKey, 'base64url'), format: 'der', type: 'pkcs8' }),
      ...wrapOptions(data.account, data.vault.id, data.device)
    }, Buffer.from(entry.wrapped, 'base64url'));
    if (value.length === 32) return value.toString('base64url');
  } catch { /* Suppress library details at the IPC boundary. */ }
  throw new AccountNotice(t('无法解锁这台设备，请核对账号后重新登录。'));
}

function context(account: string, id: string, revision: number): Buffer {
  return Buffer.from(JSON.stringify([label, account, id, revision]));
}
export function encryptVault(account: string, revision: number, id: string, root: string, content: { members: Member[] }): Vault {
  const grants = content.members.map(item => {
    const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(item.publicKey, 'base64url') });
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails?.modulusLength !== 3072 ||
        key.asymmetricKeyDetails.publicExponent !== 65537n) throw new AccountNotice(t('设备公钥无效，请重新登录。'));
    return { device: item.id, wrapped: publicEncrypt({ key, ...wrapOptions(account, id, item.id) },
      Buffer.from(root, 'base64url')).toString('base64url') };
  });
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', subkey(root, 'data'), nonce);
  cipher.setAAD(context(account, id, revision));
  const sealed = Buffer.concat([nonce, cipher.update(JSON.stringify(content), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  if (sealed.length > 768 * 1024) throw new AccountNotice(t('同步内容太大，请减少模型数量。'));
  return { id, grants, sealed: sealed.toString('base64url') };
}

export function decryptVault(data: Snapshot, root: string): unknown {
  try {
    const sealed = Buffer.from(data.vault!.sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', subkey(root, 'data'), sealed.subarray(0, 12));
    decipher.setAAD(context(data.account, data.vault!.id, data.revision));
    decipher.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new AccountNotice(t('同步数据校验失败，请检查解锁信息。本机设置未更改。'));
  }
}
