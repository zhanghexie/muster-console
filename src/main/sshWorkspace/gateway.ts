import type { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import { SshNotice } from './profiles';
import type { Registration } from './registration';
import type { SshTransport } from './transport';

export class GatewayAccessError extends SshNotice {}
export function accessError(token: string): SshNotice {
  return new GatewayAccessError(token.startsWith('muster-ssh.')
    ? t('远端集序的自动发现授权已失效，请重新查找工作区。')
    : t('远端集序拒绝了网址。请在远端「设置 → 远程访问」重新复制网址。'));
}
export const gatewayError = () => new SshNotice(t('未能打开远端工作台。请确认远端集序正在运行、已开启网页访问且版本兼容。'));
const switchError = () => new SshNotice(t('无法切换到所选工作区。请确认它仍在远端打开，然后重新查找。'));

const workspaceList = z.object({
  activeWorkspaceId: z.string().optional(),
  workspaces: z.array(z.object({
    id: z.string().min(1).max(512),
    name: z.string().max(1024).optional(),
    path: z.string().max(32768).optional()
  })).max(256)
});
type WorkspaceList = z.infer<typeof workspaceList>;

export function gatewaySocket(stream: Duplex, port: number, token: string): WebSocket {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', {
    headers: { Authorization: 'Bearer ' + token }, createConnection: () => stream, perMessageDeflate: false
  });
  ws.on('error', () => ws.terminate());
  return ws;
}

/**
 * Workbench authentication is proven by a real list response. No switch on discovery,
 * reconnect or page reload. Check membership again on the same socket just before switching.
 */
export function verifyGateway(ws: WebSocket, target: string | undefined,
  ready: (list: WorkspaceList) => void, fail: (error: SshNotice) => void): void {
  let list: WorkspaceList | undefined;
  const timer = setTimeout(() => fail(gatewayError()), 10_000);
  ws.once('close', () => clearTimeout(timer));
  ws.once('open', () => ws.send(JSON.stringify({ t: 'invoke', id: -1, channel: 'workspaces:list', args: [] })));
  const verify = (data: Buffer) => {
    try {
      const reply = JSON.parse(data.toString());
      if (reply?.t !== 'result' || reply.id !== (list ? -2 : -1)) return;
      if (!list) {
        if (!reply.ok) throw gatewayError();
        list = workspaceList.parse(reply.result);
        if (target) {
          if (!list.workspaces.some(item => item.id === target)) throw switchError();
          if (list.activeWorkspaceId !== target) {
            ws.send(JSON.stringify({ t: 'invoke', id: -2, channel: 'workspaces:switch', args: [target] }));
            return;
          }
        }
      } else {
        if (!reply.ok || !reply.result?.ok || reply.result.activeWorkspaceId !== target) throw switchError();
        list.activeWorkspaceId = target;
      }
      ws.removeListener('message', verify);
      clearTimeout(timer);
      ready(list);
    } catch (error) { fail(error instanceof SshNotice ? error : gatewayError()); }
  };
  ws.on('message', verify);
}

/** Short-lived API socket used for discovery or focusing an existing window. */
export async function inspectGateway(transport: SshTransport, record: Registration,
  signal: AbortSignal, target?: string): Promise<WorkspaceList> {
  signal.throwIfAborted();
  const stream = await transport.forward(record.port);
  if (signal.aborted) { stream.destroy(); throw signal.reason; }
  return new Promise((resolve, reject) => {
    const ws = gatewaySocket(stream, record.port, record.ticket);
    const abort = () => fail(signal.reason);
    const clean = () => {
      signal.removeEventListener('abort', abort);
      ws.terminate();
    };
    const fail = (error: SshNotice) => { reject(error); clean(); };
    signal.addEventListener('abort', abort, { once: true });
    ws.once('close', (code: number) => {
      signal.removeEventListener('abort', abort);
      reject(code === 4001 ? accessError(record.ticket) : gatewayError());
    });
    verifyGateway(ws, target, result => { resolve(result); clean(); }, fail);
  });
}
