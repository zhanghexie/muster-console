import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { writeTextAtomicSync } from '../atomicJson';
import { SshNotice } from '../sshWorkspace/profiles';

const key = z.string().regex(/^[a-f0-9]{64}$/);
const limit = z.number().int().min(1).max(4);
const workspaceId = z.string().min(1).max(512);
const incoming = z.strictObject({ workspaceId, source: key, limit });
const outgoing = incoming.extend({ profileId: z.string().uuid(), checkout: key });
const local = z.strictObject({ workspaceId, limit: z.number().int().min(1).max(50) });
const saved = z.strictObject({ incoming: z.array(incoming).max(64), outgoing: z.array(outgoing).max(512),
  local: z.array(local).max(512).default([]) });
export type Share = z.infer<typeof outgoing>;
export const deviceChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('limit'), limit: z.number().int().min(0).max(50) }),
  z.strictObject({ action: z.literal('receive'), source: key, limit: z.number().int().min(0).max(4) }),
  z.strictObject({ action: z.literal('share'), source: key, profileId: z.string().uuid(), checkout: key, limit: z.number().int().min(0).max(4) })
]);

/** Device-specific. Never synchronized to another user's settings or stored in the Git repository. */
export class DevicePreferences {
  private value?: z.infer<typeof saved>;
  constructor(private readonly file: string) {}
  read() {
    if (this.value) return this.value;
    try { return this.value = saved.parse(JSON.parse(readFileSync(this.file, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.value = saved.parse({ incoming: [], outgoing: [] });
      throw new SshNotice(t('无法读取设备授权，请检查 device-dispatch.json 和文件权限。'));
    }
  }
  private save(next: z.infer<typeof saved>) {
    const value = saved.parse(next);
    try { writeTextAtomicSync(this.file, JSON.stringify(value), { mode: 0o600 }); }
    catch { throw new SshNotice(t('无法保存设备授权，请检查应用数据目录和磁盘空间。')); }
    this.value = value;
  }
  limit(ws: string, limit: number) {
    const state = this.read();
    const local = state.local.filter(item => item.workspaceId !== ws);
    if (limit) local.push({ workspaceId: ws, limit });
    this.save({ ...state, local });
  }
  receive(ws: string, source: string, limit: number) {
    const state = this.read();
    const incoming = state.incoming.filter(item => item.workspaceId !== ws);
    if (limit) incoming.push({ workspaceId: ws, source, limit });
    this.save({ ...state, incoming });
  }
  share(change: Share) {
    const state = this.read();
    const outgoing = state.outgoing.filter(row => row.workspaceId !== change.workspaceId || row.profileId !== change.profileId);
    if (change.limit) outgoing.push(change);
    this.save({ ...state, outgoing });
  }
  forget(id: string) {
    const state = this.read();
    const outgoing = state.outgoing.filter(row => row.profileId !== id);
    if (outgoing.length !== state.outgoing.length) this.save({ ...state, outgoing });
  }
}
