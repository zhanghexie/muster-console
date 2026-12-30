import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { Socket } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { ConnectConfig } from 'ssh2';
import { t } from '../../shared/i18n';
import type { SshDiscoverInput, SshAuth } from '../../shared/sshWorkspace';
import { SshNotice, type PreparedLogin, type SshIdentity } from './profiles';
import type { Registration } from './registration';
import { readRegistrations } from './sftp';

export interface SshTransport {
  readonly fingerprint: string;
  readonly closed: AbortSignal;
  registrations(): Promise<Registration[]>;
  forward(webPort: number): Promise<Duplex>;
  close(): void;
}

export class HostCheck extends SshNotice {
  constructor(readonly fingerprint: string, readonly previous?: string) {
    super(previous
      ? t('SSH 主机指纹已变更，连接已阻止。请先向管理员核实。')
      : t('首次连接，请通过可信渠道核对远端主机的 SHA256 指纹。'));
  }
}

export function agentSocket(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  const socket = env.SSH_AUTH_SOCK;
  if (platform === 'win32') return socket || '\\\\.\\pipe\\openssh-ssh-agent';
  if (!socket) throw new SshNotice(t('未找到 SSH Agent。请启动 ssh-agent 并加载密钥，或改用私钥文件或密码。'));
  return socket;
}

async function privateKey(file: string): Promise<Buffer> {
  const limit = 256 * 1024;
  try {
    // Named pipes, devices, network shares and unbounded files are not identity files.
    if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file) || !(await stat(file)).isFile()) throw new Error();
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size || info.size > limit) throw new Error();
      const data = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(data);
      if (bytesRead !== info.size) throw new Error();
      return data;
    } finally { await handle.close(); }
  } catch {
    throw new SshNotice(t('无法读取私钥。请重新选择可读的本机私钥文件（最大 256 KB）。'));
  }
}

function connectionError(error: unknown, auth: SshAuth): SshNotice {
  const { code, level } = error as { code?: string; level?: string };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new SshNotice(t('找不到 SSH 主机，请检查主机名或网络。'));
  if (code === 'ECONNREFUSED') return new SshNotice(t('SSH 连接被拒绝，请检查远端 SSH 服务和端口。'));
  if (code === 'ETIMEDOUT' || level === 'client-timeout') return new SshNotice(t('SSH 连接超时，请检查网络、端口和防火墙。'));
  if (level === 'client-authentication' || level === 'agent') return new SshNotice(auth === 'agent'
    ? t('SSH Agent 认证失败。请确认代理已启动、密钥已加载，或改用私钥文件或密码。')
    : t('SSH 认证失败。请检查用户名、密码或公钥授权，确认服务器支持所选方式。'));
  return new SshNotice(t('SSH 连接已中断，请检查网络和远端 SSH 服务后重连。'));
}

export function forwardError(): SshNotice {
  return new SshNotice(t('无法转发到远端集序。请检查网页访问端口、远端回环地址和 SSH 的 AllowTcpForwarding 设置。'));
}

export async function connectSsh(login: PreparedLogin | SshIdentity, input: SshDiscoverInput, signal: AbortSignal): Promise<SshTransport> {
  const { Client } = (await import('ssh2')).default;
  signal.throwIfAborted();
  const { host, port, username, keyPath, auth } = login.profile;
  const allowed = new Set<number>('token' in login ? [login.profile.webPort] : []);
  const authentication: ConnectConfig = auth === 'agent'
    ? { agent: agentSocket(process.platform, process.env), authHandler: ['agent'] }
    : auth === 'key'
      ? { privateKey: await privateKey(keyPath!), passphrase: input.secret || undefined, authHandler: ['publickey'] }
      : { password: input.secret, authHandler: ['password'] };
  signal.throwIfAborted();
  const expected = login.pinned ?? input.trust;
  const client = new Client();
  const socket = new Socket();
  const stopped = new AbortController();
  let verified = '';
  let refusal: HostCheck | undefined;
  const stop = (error: Error) => {
    if (!stopped.signal.aborted) stopped.abort(error);
    socket.destroy();
  };
  const cancel = () => stop(signal.reason);
  const close = () => stop(connectionError({}, auth));
  const registrations = async (): Promise<Registration[]> => {
    if (allowed.size) throw forwardError();
    const records = await readRegistrations(client, AbortSignal.any([signal, stopped.signal]));
    for (const item of records) allowed.add(item.port);
    return records;
  };
  const forward = (webPort: number) => new Promise<Duplex>((resolve, reject) => {
    if (stopped.signal.aborted) return reject(stopped.signal.reason);
    if (!allowed.has(webPort)) return reject(forwardError());
    // Keepalives can still succeed while the SSH server never answers a channel open.
    let expired = false;
    const timeout = setTimeout(() => { expired = true; reject(forwardError()); }, 12_000);
    timeout.unref();
    // No renderer-provided host, shell command, agent forwarding or remote listener.
    client.forwardOut('127.0.0.1', 0, '127.0.0.1', webPort, (error, channel) => {
      clearTimeout(timeout);
      if (error) return reject(forwardError());
      channel.on('error', () => channel.destroy());
      if (expired) { channel.destroy(); return; }
      if (stopped.signal.aborted) { channel.destroy(); reject(stopped.signal.reason); return; }
      resolve(channel);
    });
  });

  return new Promise<SshTransport>((resolve, reject) => {
    signal.addEventListener('abort', cancel, { once: true });
    stopped.signal.addEventListener('abort', () => {
      signal.removeEventListener('abort', cancel);
      reject(stopped.signal.reason);
    }, { once: true });
    client.on('error', error => stop(refusal ?? connectionError(error, auth)));
    client.once('close', close);
    client.once('ready', () => {
      if (!verified || verified !== expected || refusal) return stop(refusal ?? connectionError({}, auth));
      signal.removeEventListener('abort', cancel);
      resolve({ fingerprint: verified, closed: stopped.signal, forward, registrations, close });
    });
    try {
      socket.connect({ host, port });
      socket.on('error', error => stop(refusal ?? connectionError(error, auth)));
      client.connect({
        ...authentication, host, port, username, sock: socket, agentForward: false,
        keepaliveInterval: 15_000, keepaliveCountMax: 3, readyTimeout: 18_000,
        hostVerifier(key: Buffer) {
          verified = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
          if (verified !== expected) refusal = new HostCheck(verified, expected);
          return !refusal;
        }
      });
    } catch {
      stop(auth === 'key' ? new SshNotice(t('私钥格式或口令有误，请使用 OpenSSH 私钥并检查口令。')) : connectionError({}, auth));
    }
  });
}
