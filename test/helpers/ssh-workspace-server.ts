import net from 'node:net';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import ssh2, { type Connection, type SFTPWrapper } from 'ssh2';
import { PRODUCT_SSH_HOME_DIR } from '../../src/shared/productIdentity';

const { Server, utils } = ssh2;

/** Read-only virtual SFTP home containing only supplied test registration files. */
function publishFixture(sftp: SFTPWrapper, files: Map<string, Buffer>, reads: string[]) {
  const { STATUS_CODE: status, OPEN_MODE } = utils.sftp;
  const dir = PRODUCT_SSH_HOME_DIR;
  const attrs = (file?: Buffer) => ({ mode: file ? 0o100600 : 0o40700, uid: 1, gid: 1,
    size: file?.length ?? 0, atime: 1, mtime: 1 });
  const lookup = (name: string) => name.startsWith(dir + '/') ? files.get(name.slice(dir.length + 1)) : undefined;
  let listed = false;
  sftp.on('error', () => sftp.end());
  sftp.on('LSTAT', (id, name) => {
    reads.push(name);
    const data = lookup(name);
    if (name === dir || data) sftp.attrs(id, attrs(data));
    else sftp.status(id, status.NO_SUCH_FILE);
  });
  sftp.on('OPENDIR', (id, name) => {
    if (name === dir) sftp.handle(id, Buffer.from('dir'));
    else sftp.status(id, status.NO_SUCH_FILE);
  });
  sftp.on('READDIR', id => {
    if (listed || !files.size) sftp.status(id, status.EOF);
    else {
      listed = true;
      sftp.name(id, [...files].map(([filename, data]) => ({ filename, longname: filename, attrs: attrs(data) })));
    }
  });
  sftp.on('OPEN', (id, name, flags) => {
    reads.push(name);
    if (flags !== OPEN_MODE.READ || !lookup(name)) sftp.status(id, status.PERMISSION_DENIED);
    else sftp.handle(id, Buffer.from(name));
  });
  sftp.on('READ', (id, handle, offset, length) => {
    const file = lookup(handle.toString());
    if (file && file.length > offset) sftp.data(id, file.subarray(offset, offset + Math.min(100, length)));
    else sftp.status(id, status.EOF);
  });
  sftp.on('CLOSE', id => sftp.status(id, status.OK));
}

/** Test-only SSH endpoint. Forwards only to explicitly owned loopback fixtures. */
export async function sshWorkspaceServer(webPort: number | number[], passphrase?: string,
  registrations?: () => Map<string, Buffer>) {
  const ports = new Set(Array.isArray(webPort) ? webPort : [webPort]);
  const host = utils.generateKeyPairSync('ed25519');
  const identity = passphrase
    ? utils.generateKeyPairSync('ed25519', { cipher: 'aes256-ctr', passphrase, rounds: 16 })
    : utils.generateKeyPairSync('ed25519');
  const publicKey = utils.parseKey(identity.public);
  const hostKey = utils.parseKey(host.public);
  if (publicKey instanceof Error || hostKey instanceof Error) throw new Error('Invalid test key');
  const fingerprint = 'SHA256:' + createHash('sha256').update(hostKey.getPublicSSH()).digest('base64').replace(/=+$/, '');
  const connections = new Set<Connection>();
  const active = new Set<net.Socket>();
  const facts = { password: randomBytes(18).toString('hex'), authenticated: 0, attempts: 0, denied: 0,
    forwards: 0, reject: false, reads: [] as string[], sftp: 0, hang: false };
  const server = new Server({ hostKeys: [host.private] }, client => {
    connections.add(client);
    client.once('close', () => connections.delete(client));
    client.on('error', () => { /* Deliberately refused host keys and test disconnects. */ });
    client.on('authentication', ctx => {
      facts.attempts++;
      if (ctx.username === 'demo' && (
        (ctx.method === 'password' && ctx.password === facts.password) ||
        (ctx.method === 'publickey' && publicKey.getPublicSSH().equals(ctx.key.data) &&
          (!ctx.signature || (ctx.blob && publicKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo))))
      )) {
        ctx.accept();
        return;
      }
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => {
      facts.authenticated++;
      client.on('session', (accept, reject) => {
        if (!registrations) { reject(); return; }
        const session = accept();
        session.on('error', () => {});
        session.on('sftp', acceptSftp => {
          facts.sftp++;
          if (facts.hang) return;
          publishFixture(acceptSftp(), registrations(), facts.reads);
        });
      });
      client.on('tcpip', (accept, reject, info) => {
        if (facts.reject || info.destIP !== '127.0.0.1' || !ports.has(info.destPort)) {
          facts.denied++; reject(); return;
        }
        facts.forwards++;
        const channel = accept();
        const socket = net.connect({ host: '127.0.0.1', port: info.destPort });
        active.add(socket);
        socket.on('error', () => socket.destroy());
        channel.on('error', () => channel.destroy());
        socket.once('close', () => { active.delete(socket); channel.close(); });
        channel.once('close', () => socket.destroy());
        channel.pipe(socket).pipe(channel);
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as net.AddressInfo).port;
  const drop = () => {
    for (const peer of connections) peer.end();
    for (const socket of active) socket.destroy();
  };
  return { port, facts, fingerprint, identity, drop, close: async () => {
    drop();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
