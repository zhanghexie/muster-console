import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { PRODUCT_SSH_HOME_DIR } from '../../shared/productIdentity';

/** Separate from the web URL, valid only on the publishing process's loopback API. */
export const instanceKey = z.string().regex(/^[a-f0-9]{32}$/);
const registration = z.strictObject({
  version: z.literal(1),
  instance: instanceKey,
  port: z.number().int().min(1).max(65535),
  ticket: z.string().regex(/^muster-ssh\.[A-Za-z0-9_-]{43}$/)
});
export type Registration = z.infer<typeof registration>;
export const REGISTRATION_BYTES = 512;
export const REGISTRATION_NAME = /^[a-f0-9]{32}\.json$/;

export function parseRegistration(name: string, bytes: Buffer): Registration | undefined {
  if (!REGISTRATION_NAME.test(name) || bytes.length > REGISTRATION_BYTES) return;
  try {
    const result = registration.safeParse(JSON.parse(bytes.toString('utf8')));
    if (result.success && name === result.data.instance + '.json') return result.data;
  } catch { /* A partial or old registration never supplies a destination. */ }
}

export function discoveryEnabled(packaged: boolean, env: NodeJS.ProcessEnv, preference?: boolean): boolean {
  if (env.MUSTER_SSH_DISCOVERY === '0') return false;
  return preference ?? (env.MUSTER_SSH_DISCOVERY === '1' ||
    (packaged && env.MUSTER_SANDBOX !== '1' && env.MUSTER_DEV !== '1'));
}

/** Private user profile, never a workspace root. Windows uses the profile's inherited ACL. */
export class SshRegistration {
  private ticket?: string;
  private readonly file: string;
  private readonly instance: string;

  constructor(home: string, identity: string, private readonly port: number,
    private readonly platform: NodeJS.Platform = process.platform) {
    this.instance = createHash('sha256').update(identity).digest('hex').slice(0, 32);
    this.file = path.join(home, PRODUCT_SSH_HOME_DIR, this.instance + '.json');
  }

  publish(): void {
    try { this.writeRegistration(); }
    catch (error) {
      // A failed rotation must not leave the previous credential valid.
      this.revoke();
      throw error;
    }
  }

  private writeRegistration(): void {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stats = fs.lstatSync(dir);
    if (!stats.isDirectory() || stats.isSymbolicLink() || (this.platform !== 'win32' &&
      (stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0))) {
      throw new Error('Unusable SSH discovery directory');
    }
    const record: Registration = {
      version: 1, instance: this.instance, port: this.port,
      ticket: 'muster-ssh.' + randomBytes(32).toString('base64url')
    };
    const tmp = path.join(dir, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, this.file);
      this.ticket = record.ticket;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  get active(): boolean { return this.ticket !== undefined; }

  /** Only the SSH workbench, protected media and scoped device requests. No query/cookie authentication. */
  accepts(req: IncomingMessage): boolean {
    if (!this.ticket || req.headers.origin !== undefined) return false;
    const peer = req.socket.remoteAddress;
    if (peer !== '127.0.0.1' && peer !== '::ffff:127.0.0.1') return false;
    const actual = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from('Bearer ' + this.ticket);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  revoke(): void {
    const ticket = this.ticket;
    this.ticket = undefined;
    if (!ticket) return;
    try {
      // A replacement instance may have published to the same filename during shutdown.
      if (!fs.lstatSync(path.dirname(this.file)).isDirectory()) return;
      const stats = fs.lstatSync(this.file);
      if (stats.isFile() && stats.size <= REGISTRATION_BYTES &&
        parseRegistration(path.basename(this.file), fs.readFileSync(this.file))?.ticket === ticket) {
        fs.unlinkSync(this.file);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[ssh-workspace] Could not remove inactive registration');
    }
  }
}
