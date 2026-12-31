import { randomBytes } from 'node:crypto';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { t } from '../../shared/i18n';
import { SSH_BRIDGE_PREFIX } from '../../shared/wsProtocol';
import { serveStatic } from '../webAccess/static';
import { SshNotice } from './profiles';
import { forwardError, type SshTransport } from './transport';
import { accessError, gatewayError, gatewaySocket, verifyGateway } from './gateway';

export const LINK_HEADER = 'x-muster-ssh-window';
const loopback = '127.0.0.1';

interface Link {
  transport: SshTransport;
  token: string;
  target?: string;
  ready(): void;
  fail(error: SshNotice): void;
}

/**
 * One private, loopback-only origin per window. The web client gets an ephemeral cookie.
 * Only this adapter can replace it with the real bearer credential, inside the SSH channel.
 * No arbitrary destinations, proxy CONNECT, webhook, uploads or redirects.
 */
export class WorkspaceBridge {
  private readonly server = createServer((req, res) => this.serve(req, res));
  private readonly ws = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  private readonly sockets = new Set<Socket>();
  private link?: Link;
  private disposed = false;
  readonly windowKey = randomBytes(32).toString('hex');
  readonly cookie = SSH_BRIDGE_PREFIX + randomBytes(32).toString('hex');
  origin = '';

  constructor(readonly webPort: number, private readonly interrupted: (error: string) => void) {
    this.server.on('error', () => this.link?.fail(gatewayError()));
    this.server.on('connection', socket => {
      if (this.disposed) { socket.destroy(); return; }
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    this.ws.on('error', () => this.link?.fail(gatewayError()));
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const failed = () => reject(new SshNotice(t('无法建立本机 SSH 隧道，请检查防火墙和回环网络。')));
      this.server.once('error', failed);
      this.server.listen(0, loopback, () => {
        this.server.removeListener('error', failed);
        const address = this.server.address();
        if (!address || typeof address === 'string' || this.disposed) {
          this.server.close(); failed(); return;
        }
        this.origin = 'http://' + loopback + ':' + address.port;
        resolve();
      });
    });
  }

  /** Keep the same private origin after a dropped connection, so the open page retains unsent edits. */
  attach(transport: SshTransport, token: string, signal: AbortSignal, loadPage?: () => Promise<void>, target?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.disposed || this.link || transport.closed.aborted || signal.aborted) {
        transport.close(); reject(gatewayError()); return;
      }
      let established = false;
      let pageReady = !loadPage;
      let gatewayReady = false;
      const timeout = setTimeout(() => link.fail(gatewayError()), 40_000);
      const cancel = () => link.fail(signal.reason);
      const closed = () => link.fail(transport.closed.reason);
      const clean = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
      };
      // A live gateway can precede the browser load event. Keep cancellation and the
      // connection deadline active until both have succeeded, in either order.
      const finish = () => {
        if (this.link !== link || established || !pageReady || !gatewayReady) return;
        clean();
        established = true;
        resolve();
      };
      const link: Link = {
        transport, token, target,
        ready: () => { gatewayReady = true; finish(); },
        fail: error => {
          if (this.link !== link) return;
          this.link = undefined;
          clean();
          transport.closed.removeEventListener('abort', closed);
          for (const socket of this.sockets) socket.destroy();
          transport.close();
          if (!established) reject(error);
          else if (!this.disposed) this.interrupted(error.message);
        }
      };
      this.link = link;
      signal.addEventListener('abort', cancel, { once: true });
      transport.closed.addEventListener('abort', closed, { once: true });
      if (loadPage) void Promise.resolve().then(loadPage).then(() => {
        pageReady = true;
        finish();
      }, error => link.fail(error instanceof SshNotice ? error : gatewayError()));
    });
  }

  invalidate(ticket: string): void {
    if (this.link?.token === ticket) this.link.fail(accessError(ticket));
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.link?.fail(gatewayError());
    for (const socket of this.sockets) socket.destroy();
    this.ws.close();
    this.server.close();
  }

  private accept(req: IncomingMessage): URL | undefined {
    if (!this.link || req.headers[LINK_HEADER] !== this.windowKey || 'http://' + req.headers.host !== this.origin ||
        !req.url?.startsWith('/') || req.url.startsWith('//') ||
        (req.method !== 'GET' && req.method !== 'HEAD')) return;
    const url = URL.parse(req.url, this.origin);
    if (url?.origin === this.origin) return url;
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const link = this.link;
    const url = this.accept(req);
    const entry = url?.pathname === '/' || url?.pathname === '/index.html';
    if (!link || !url || !(entry || /^\/(?:assets|media)\//.test(url.pathname))) {
      res.writeHead(403).end(); return;
    }
    res.setHeader('referrer-policy', 'no-referrer');
    // Run our own unprivileged web client. Only media and authenticated IPC cross SSH.
    if (entry || url.pathname.startsWith('/assets/')) {
      if (!await serveStatic(url.pathname, res)) {
        res.writeHead(503).end();
        link.fail(new SshNotice(t('本机缺少集序界面文件，请重新安装。开发环境请先运行 npm run build。')));
      }
      return;
    }
    url.searchParams.delete('token');
    let stream: Duplex | undefined;
    const fail = () => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
      stream?.destroy();
    };
    try {
      stream = await link.transport.forward(this.webPort);
      if (res.destroyed || this.link !== link) { stream.destroy(); return; }
      const upstream = request({
        host: loopback, port: this.webPort, method: req.method, path: url.pathname + url.search,
        createConnection: () => stream!,
        headers: {
          connection: 'close', authorization: 'Bearer ' + link.token,
          ...(req.headers.range ? { range: req.headers.range } : {}),
          ...(req.headers.origin === 'null' ? { origin: 'null' } : {})
        }
      }, response => {
        const code = response.statusCode ?? 502;
        // Never let the peer set cookies, redirect the browser, or persist credentials in an HTTP cache.
        for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges',
          'content-security-policy', 'access-control-allow-origin', 'x-content-type-options']) {
          const value = response.headers[header];
          if (value !== undefined) res.setHeader(header, value);
        }
        res.setHeader('cache-control', 'no-store');
        res.writeHead(code);
        response.on('error', () => res.destroy());
        response.pipe(res);
      });
      upstream.on('error', fail);
      res.once('close', () => upstream.destroy());
      upstream.end();
    } catch { fail(); }
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const link = this.link;
    const url = this.accept(req);
    if (!link || url?.pathname !== '/ws' || url.searchParams.get('token') !== this.cookie ||
        req.headers.origin !== this.origin || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.destroy(); return;
    }
    socket.on('error', () => socket.destroy());
    try {
      const stream = await link.transport.forward(this.webPort);
      if (socket.destroyed || link !== this.link) { stream.destroy(); return; }
      const remote = gatewaySocket(stream, this.webPort, link.token);
      socket.once('close', () => remote.terminate());
      remote.on('close', code => {
        if (code === 4001) link.fail(accessError(link.token));
        else if (!socket.destroyed) link.fail(gatewayError());
        socket.destroy();
      });
      verifyGateway(remote, link.target, () => {
        if (this.link !== link || socket.destroyed) { remote.terminate(); return; }
        link.target = undefined;
        this.ws.handleUpgrade(req, socket, head, local => {
          local.on('error', () => local.terminate());
          local.on('close', () => remote.terminate());
          relay(local, remote);
          relay(remote, local);
          link.ready();
        });
      }, link.fail);
    } catch { link.fail(forwardError()); socket.destroy(); }
  }
}

function relay(from: WebSocket, to: WebSocket): void {
  from.on('message', (data, binary) => {
    if (to.readyState !== 1 || to.bufferedAmount > 32 * 1024 * 1024) { from.terminate(); return; }
    to.send(data, { binary });
  });
}
