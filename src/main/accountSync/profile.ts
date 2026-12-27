import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';
import { writeTextAtomicSync } from '../atomicJson';
import { identifier } from './crypto';
import { baseSchema, selectionSchema, type PortableSettings } from './records';
import type { LocalProtection } from './protection';

const profile = z.strictObject({
  version: z.literal(1), passwordEnabled: z.boolean().optional(),
  email: z.string(), origin: z.string(), account: identifier, device: identifier, session: identifier,
  publicKey: z.string(), privateKey: z.string(), pin: z.string().length(20),
  revision: z.number().int().nonnegative(), selection: selectionSchema, enabled: z.boolean(), paused: z.boolean(),
  base: baseSchema, lastSync: z.number().optional(), needsReview: z.boolean().optional(),
  undo: z.strictObject({ after: identifier, before: z.custom<Partial<PortableSettings>>(v => !!v && typeof v === 'object') }).optional()
});
export type Profile = z.infer<typeof profile>;

export class ProfileStore {
  constructor(private file: string, private protection: LocalProtection) {}
  check(): void { this.protection.check(); }
  exists(): boolean { return existsSync(this.file); }
  load(): Profile | undefined {
    if (!this.exists()) return;
    this.protection.check();
    try {
      return profile.parse(this.protection.open(readFileSync(this.file, 'utf8')));
    } catch {
      throw new AccountNotice(t('无法读取账号凭据，请用原系统账户解锁凭据库后重试。'));
    }
  }
  save(value: Profile): void {
    this.protection.check();
    if (!profile.safeParse(value).success) throw new AccountNotice(t('账号数据格式不兼容，请更新应用后重试。'));
    const ciphertext = this.protection.seal(value);
    try { writeTextAtomicSync(this.file, ciphertext, { mode: 0o600 }); }
    catch { throw new AccountNotice(t('账号设置保存失败，请检查本机存储权限和可用空间。')); }
  }
  clear(): void {
    try { if (this.exists()) unlinkSync(this.file); }
    catch { throw new AccountNotice(t('无法清除本机账号信息，请检查文件权限。')); }
  }
}
