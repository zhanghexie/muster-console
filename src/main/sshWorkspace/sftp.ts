import type { Client, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2';
import { t } from '../../shared/i18n';
import { PRODUCT_SSH_HOME_DIR as directory } from '../../shared/productIdentity';
import { SshNotice } from './profiles';
import { parseRegistration, REGISTRATION_BYTES, REGISTRATION_NAME, type Registration } from './registration';

const unavailable = () => new SshNotice(t('无法读取集序登记。请检查 SFTP 和主目录权限，或改用手动网址。'));
const none = () => new SshNotice(t('未找到运行中的集序。请用同一系统账号登录，确认远端已开启 SSH 自动发现。旧版可手动输入网址。'));

function call<T>(operation: (done: (error: Error | undefined, value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => operation((error, value) => error ? reject(error) : resolve(value)));
}

async function readRecord(sftp: SFTPWrapper, name: string): Promise<Registration | undefined> {
  const file = directory + '/' + name;
  const info = await call<Stats>(done => sftp.lstat(file, done));
  if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 1 || info.size > REGISTRATION_BYTES) return;
  const handle = await call<Buffer>(done => sftp.open(file, 'r', done));
  try {
    // Never use an unbounded readFile on a server-controlled path or trust an advertised allocation.
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const count = await call<number>(done => sftp.read(handle, data, offset, data.length - offset, offset, done));
      if (!count || count > data.length - offset) return;
      offset += count;
    }
    return parseRegistration(name, data);
  } finally { sftp.close(handle, () => {}); }
}

async function records(sftp: SFTPWrapper): Promise<Registration[]> {
  const dir = await call<Stats>(done => sftp.lstat(directory, done));
  if (!dir.isDirectory()) throw unavailable();
  const handle = await call<Buffer>(done => sftp.opendir(directory, done));
  const names: FileEntryWithStats[] = [];
  try {
    // One directory only. Bound both directory packets and live port candidates.
    for (let i = 0; i < 32 && names.length < 128; i++) {
      let batch: FileEntryWithStats[];
      try { batch = await call<FileEntryWithStats[]>(done => sftp.readdir(handle, done)); }
      catch (error) {
        if ((error as { code?: number }).code === 1) break; // SSH_FX_EOF
        throw error;
      }
      names.push(...batch.filter(item => REGISTRATION_NAME.test(item.filename)).slice(0, 128 - names.length));
    }
  } finally { sftp.close(handle, () => {}); }
  if (!names.length) throw none();
  const files = names.sort((a, b) => b.attrs.mtime - a.attrs.mtime).slice(0, 16);
  const items = await Promise.all(files.map(file => readRecord(sftp, file.filename).catch(() => undefined)));
  const found = items.filter((item): item is Registration => !!item);
  if (!found.length) throw unavailable();
  return found;
}

/** Relative SFTP paths work on OpenSSH on Windows, macOS and Linux without shell quoting or commands. */
export function readRegistrations(client: Client, signal: AbortSignal): Promise<Registration[]> {
  return new Promise((resolve, reject) => {
    let sftp: SFTPWrapper | undefined;
    let done = false;
    const finish = (error?: unknown, result?: Registration[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      sftp?.end();
      if (result) resolve(result);
      else if (error instanceof SshNotice) reject(error);
      else reject((error as { code?: number })?.code === 2 ? none() : unavailable()); // SSH_FX_NO_SUCH_FILE
    };
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(unavailable()), 12_000);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      client.sftp((error, channel) => {
        if (error) { finish(error); return; }
        channel.on('error', finish);
        if (done) { channel.end(); return; }
        sftp = channel;
        channel.once('close', () => finish(unavailable()));
        void records(channel).then(items => finish(undefined, items), finish);
      });
    } catch (error) { finish(error); }
  });
}
