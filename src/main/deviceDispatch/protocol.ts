import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { parseWorkerTargetConfig } from '../../shared/workerTargetConfig';
import { SshNotice } from '../sshWorkspace/profiles';
import type { SshWorkspaces } from '../sshWorkspace/service';
import { MAX_BUNDLE, objectName } from './repository';

export const DEVICE_ENDPOINT = '/ssh-dispatch/v1';
const maxRequest = 768 * 1024;
const maxResponse = MAX_BUNDLE * 1.4 + 1024 * 1024;
const id = z.string().uuid();
const key = z.string().regex(/^[a-f0-9]{64}$/);
const sha = z.string().regex(objectName);
const job = { job: id, checkout: key, base: sha };
const turn = { ...job, turn: key };
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inspect'), origin: key, base: sha }),
  z.strictObject({ action: z.literal('reserve'), ...job, config: z.record(z.string(), z.unknown()).refine(value => {
    try {
      const config = parseWorkerTargetConfig(value);
      return config.surface === 'gui' && !config.cliLaunchOptions;
    } catch { return false; }
  }) }),
  z.strictObject({ action: z.literal('release'), ...job }),
  z.strictObject({ action: z.literal('start'), ...turn, from: sha, name: z.string().max(512), text: z.string().min(1).max(160_000) }),
  z.strictObject({ action: z.literal('status'), ...turn }),
  z.strictObject({ action: z.literal('abort'), ...turn }),
  z.strictObject({ action: z.literal('result'), ...turn, from: sha })
]);
export type DeviceCommand = z.infer<typeof command>;
const response = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('matches'), checkouts: z.array(z.strictObject({
    id: key, name: z.string().max(1024), path: z.string().max(32768), limit: z.number().int().min(0).max(4), hasBase: z.boolean()
  })).max(64) }),
  z.strictObject({ state: z.enum(['reserved', 'busy', 'released', 'missing', 'cancelled']) }),
  z.strictObject({ state: z.enum(['starting', 'running', 'finished']), text: z.string().max(256_000), attention: z.boolean().optional() }),
  z.strictObject({ state: z.literal('result'), from: sha, head: sha, bundle: z.string().max(maxResponse).optional(),
    dirty: z.boolean(), declaration: z.enum(['done', 'needs_you']).optional() }),
  z.strictObject({ state: z.literal('failed'), error: z.string().min(1).max(2048) })
]);
export type DeviceResponse = z.infer<typeof response>;
export type DeviceCall = (profileId: string, input: DeviceCommand) => Promise<DeviceResponse>;
export type DeviceHandler = (input: DeviceCommand, authorized: () => boolean) => Promise<DeviceResponse>;

async function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('device message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Separate from browser IPC, with no redirects, renderer authority, long-lived web token or arbitrary method names. */
export async function receiveDeviceCommand(req: IncomingMessage, res: ServerResponse,
  authorized: () => boolean, handle?: DeviceHandler): Promise<void> {
  if (!handle || !authorized() || req.method !== 'POST' || req.url !== DEVICE_ENDPOINT ||
      req.headers['content-type'] !== 'application/json') { res.writeHead(403).end(); return; }
  let reply: DeviceResponse;
  try {
    const input = command.parse(await readBody(req, maxRequest));
    if (!authorized()) { res.writeHead(403).end(); return; }
    reply = await handle(input, authorized);
  } catch (error) {
    reply = { state: 'failed', error: error instanceof SshNotice ? error.message : t('执行设备无法处理请求，请检查工作区、模型和 Git 状态。') };
  }
  if (!authorized()) { res.writeHead(403).end(); return; }
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
  res.end(JSON.stringify(reply));
}

export class DeviceOffline extends SshNotice {
  constructor() { super(t('设备连接中断，请在「设备与连接」重新连接。')); }
}
export function deviceCaller(service: Pick<SshWorkspaces, 'device' | 'invalidateDevice'>): DeviceCall {
  return async (profileId, input) => {
    const link = service.device(profileId);
    if (!link) throw new DeviceOffline();
    const data = Buffer.from(JSON.stringify(command.parse(input)));
    if (data.length > maxRequest) throw new SshNotice(t('任务正文过长，无法发送到执行设备。'));
    const { record, transport } = link;
    const stream = await transport.forward(record.port).catch(() => { throw new DeviceOffline(); });
    if (service.device(profileId) !== link) { stream.destroy(); throw new DeviceOffline(); }
    try {
      return await new Promise<DeviceResponse>((resolve, reject) => {
        const req = request({
          host: '127.0.0.1', port: record.port, path: DEVICE_ENDPOINT, method: 'POST',
          createConnection: () => stream, signal: AbortSignal.timeout(
            input.action === 'inspect' || input.action === 'reserve' ? 10_000 : 60_000),
          headers: { connection: 'close', authorization: 'Bearer ' + record.ticket,
            'content-type': 'application/json', 'content-length': data.length }
        }, res => {
          if (res.statusCode !== 200) {
            res.resume();
            if (res.statusCode === 403 || res.statusCode === 401) {
              service.invalidateDevice(profileId, link);
              reject(new DeviceOffline());
            } else reject(new SshNotice(t('远端未支持任务分担，请更新两端集序。')));
            return;
          }
          void readBody(res, input.action === 'result' ? maxResponse : 2 * 1024 * 1024).then(body => {
            const parsed = response.safeParse(body);
            if (!parsed.success) reject(new SshNotice(t('执行设备返回的结果无效，请核对两端版本。')));
            else resolve(parsed.data);
          }, () => reject(new DeviceOffline()));
        });
        req.on('error', () => reject(new DeviceOffline()));
        req.end(data);
      });
    } finally { stream.destroy(); }
  };
}
