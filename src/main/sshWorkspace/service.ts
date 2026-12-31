import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { t } from '../../shared/i18n';
import type { SshConnectReply, SshDiscoverReply, SshKeyReply, SshListReply, SshReply, SshWorkspaceTarget } from '../../shared/sshWorkspace';
import { WorkspaceBridge } from './bridge';
import { parseDiscoverInput, parseInput, SshNotice, type PreparedLogin, type SshProfiles } from './profiles';
import { findWorkspaces, instanceChanged, selectionExpired, type Destination } from './discovery';
import { GatewayAccessError, inspectGateway } from './gateway';
import { connectSsh, HostCheck, type SshTransport } from './transport';
import type { Registration } from './registration';

/** A window, an authenticated device and a picker release their leases independently. */
interface Lease extends SshTransport { retain(): Lease }
function sharedTransport(transport: SshTransport): Lease {
  let count = 0;
  const retain = (): Lease => {
    let active = true;
    count++;
    return {
      fingerprint: transport.fingerprint, closed: transport.closed,
      registrations: () => transport.registrations(),
      forward: port => transport.forward(port), retain,
      close() {
        if (!active) return;
        active = false;
        if (!--count) transport.close();
      }
    };
  };
  return retain();
}
interface DeviceLink {
  login: PreparedLogin;
  transport: Lease;
  record: Registration;
  keep: boolean;
  release(): void;
}

export interface RemoteView {
  load(): Promise<void>;
  focus(): void;
  interrupted(disconnected: boolean): void;
  close(): void;
}

type CreateView = (bridge: WorkspaceBridge, endpoint: SshWorkspaceTarget, closed: () => void) => RemoteView;
interface RemoteWindow { bridge: WorkspaceBridge; view: RemoteView; error?: string }

interface Attempt {
  id: string;
  deviceId?: string;
  controller: AbortController;
  transport?: Lease;
  selection?: {
    login(destination: Destination): PreparedLogin;
    destinations: Map<string, Destination>;
    release(): void;
  };
}

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: error instanceof SshNotice ? error.message : t('无法连接远端集序，请检查 SSH 和网页访问设置后重试。') };
}

export class SshWorkspaces {
  private readonly windows = new Map<string, RemoteWindow>();
  private readonly devices = new Map<string, DeviceLink>();
  private readonly keyPaths = new Map<string, string>();
  private pending?: Attempt;
  private disposed = false;

  constructor(private readonly profiles: SshProfiles, private readonly createView: CreateView,
    private readonly changed: (connected?: string) => void, private readonly dial = connectSsh,
    private readonly keepDevice: (id: string) => boolean = () => false) {}

  /** Main process only. A manual web URL never authorizes device dispatch. */
  device(id: string): Pick<DeviceLink, 'transport' | 'record'> | undefined {
    const link = this.devices.get(id);
    if (link && !link.transport.closed.aborted) return link;
  }

  /** Stale responses from an earlier tunnel cannot revoke a more recent login. */
  invalidateDevice(id: string, link: Pick<DeviceLink, 'transport' | 'record'>): void {
    if (this.devices.get(id) !== link) return;
    if (this.pending?.deviceId === id) this.cancel(this.pending.id);
    this.windows.get(id)?.bridge.invalidate(link.record.ticket);
    if (this.devices.get(id) === link) {
      this.detachDevice(id);
      this.changed();
    }
  }

  private attachDevice(login: PreparedLogin, transport: Lease, keep: boolean): void {
    const { id, instance, webPort: port } = login.profile;
    if (!instance) return;
    const old = this.devices.get(id);
    const closed = () => {
      if (this.devices.get(id) !== link) return;
      this.detachDevice(id);
      this.changed();
    };
    const link: DeviceLink = {
      login, transport: transport.retain(), keep: keep || !!old?.keep,
      record: { version: 1, instance, port, ticket: login.token },
      release() {
        transport.closed.removeEventListener('abort', closed);
        link.transport.close();
      }
    };
    this.devices.set(id, link);
    old?.release();
    transport.closed.addEventListener('abort', closed, { once: true });
  }

  private detachDevice(id: string): void {
    const old = this.devices.get(id);
    this.devices.delete(id);
    old?.release();
  }

  list(): SshListReply {
    try {
      const profiles = this.profiles.list();
      for (const profile of profiles) {
        const remote = this.windows.get(profile.id);
        if (this.device(profile.id)) profile.state = 'connected';
        if (remote) {
          profile.windowOpen = true;
          profile.state = remote.error ? 'interrupted' : 'connected';
          profile.error = remote.error;
        }
      }
      return { ok: true, profiles };
    } catch (error) { return failure(error); }
  }

  picked(file?: string): SshKeyReply {
    if (!file || this.disposed) return { ok: true };
    const id = randomUUID();
    this.keyPaths.clear();
    this.keyPaths.set(id, file);
    return { ok: true, key: { id, name: path.basename(file) } };
  }

  connect(raw: unknown): Promise<SshConnectReply> { return this.login(raw, false); }
  discover(raw: unknown): Promise<SshDiscoverReply> { return this.login(raw, true); }

  async browse(id: string, requestId: string): Promise<SshDiscoverReply> {
    const link = this.devices.get(id);
    if (!link || this.disposed || this.pending || typeof requestId !== 'string' || !requestId || requestId.length > 128) return failure(selectionExpired());
    const attempt: Attempt = { id: requestId, deviceId: id, controller: new AbortController(), transport: link.transport.retain() };
    this.pending = attempt;
    try {
      return await this.choose(attempt, [link.record], () => link.login);
    } catch (error) {
      attempt.transport!.close();
      if (this.pending === attempt) this.pending = undefined;
      if (error instanceof GatewayAccessError) this.invalidateDevice(id, link);
      return failure(error);
    }
  }

  private async choose(attempt: Attempt, records: Registration[], prepare: (d: Destination) => PreparedLogin) {
    const transport = attempt.transport!;
    const { choices, destinations, warning } = await findWorkspaces(transport, records, attempt.controller.signal);
    attempt.controller.signal.throwIfAborted();
    transport.closed.throwIfAborted();
    const abandon = () => this.cancel(attempt.id);
    const timer = setTimeout(abandon, 120_000);
    timer.unref();
    transport.closed.addEventListener('abort', abandon, { once: true });
    attempt.selection = {
      login: prepare, destinations, release: () => {
        clearTimeout(timer);
        transport.closed.removeEventListener('abort', abandon);
      }
    };
    return { ok: true as const, choices, warning };
  }

  private login(raw: unknown, automatic: false): Promise<SshConnectReply>;
  private login(raw: unknown, automatic: true): Promise<SshDiscoverReply>;
  private async login(raw: unknown, automatic: boolean): Promise<SshDiscoverReply> {
    if (this.disposed || this.pending) return { ok: false, error: t('正在建立 SSH 连接，请稍后重试。') };
    const attempt: Attempt = { id: '', controller: new AbortController() };
    const { signal } = attempt.controller;
    try {
      const manual = automatic ? undefined : parseInput(raw);
      const input = manual ?? parseDiscoverInput(raw);
      attempt.id = input.requestId;
      this.pending = attempt;
      const file = input.keyId ? this.keyPaths.get(input.keyId) : undefined;
      if (manual) {
        const login = this.profiles.prepare(manual, file);
        const remote = this.windows.get(login.profile.id);
        if (remote && !remote.error) {
          remote.view.focus();
          return { ok: true, id: login.profile.id };
        }
        const transport = attempt.transport = sharedTransport(await this.dial(login, input, signal));
        if (remote && remote !== this.windows.get(login.profile.id)) throw new SshNotice(t('远端窗口已关闭，请重新连接。'));
        return await this.open(login, transport, signal, manual.rememberLink);
      }

      const identity = this.profiles.identity(input, file);
      const prior = identity.previous;
      attempt.deviceId = prior?.id;
      const priorView = prior && this.windows.get(prior.id);
      const transport = attempt.transport = sharedTransport(await this.dial(identity, input, signal));
      signal.throwIfAborted();
      const records = await transport.registrations();
      signal.throwIfAborted();
      // Reconnect an interrupted window in place. Never move it to another running instance.
      if (prior?.instance && priorView?.error) {
        if (this.windows.get(prior.id) !== priorView) throw new SshNotice(t('远端窗口已关闭，请重新连接。'));
        const record = records.find(item => item.instance === prior.instance && item.port === prior.webPort);
        if (!record) throw instanceChanged();
        return await this.open(this.profiles.discovered(identity, record), transport, signal, false);
      }

      return await this.choose(attempt, records, destination => this.profiles.discovered(identity, destination.record));
    } catch (error) {
      attempt.transport?.close();
      if (signal.aborted) return failure(signal.reason);
      if (error instanceof HostCheck) {
        return { ...failure(error), fingerprint: error.fingerprint, previous: error.previous };
      }
      return failure(error);
    } finally {
      if (this.pending === attempt && !attempt.selection) this.pending = undefined;
    }
  }

  async select(requestId: string, choiceId: string, deviceOnly = false): Promise<SshConnectReply> {
    const attempt = this.pending;
    const selection = attempt?.selection;
    const destination = selection?.destinations.get(choiceId);
    if (!attempt?.transport || !selection || !destination || attempt.id !== requestId) return failure(selectionExpired());
    selection.release();
    attempt.selection = undefined;
    const { transport, controller: { signal } } = attempt;
    try {
      const login = selection.login(destination);
      attempt.deviceId = login.profile.id;
      const remote = this.windows.get(login.profile.id);
      if (deviceOnly) {
        if (remote && (remote.error || remote.bridge.webPort !== login.profile.webPort)) throw instanceChanged();
        await inspectGateway(transport, destination.record, signal);
        signal.throwIfAborted();
        transport.closed.throwIfAborted();
        this.profiles.save(login, transport.fingerprint, false);
        this.attachDevice(login, transport, true);
        transport.close();
        this.keyPaths.clear();
        this.changed(login.profile.id);
        return { ok: true, id: login.profile.id };
      }
      if (remote && !remote.error) {
        if (remote.bridge.webPort !== login.profile.webPort) throw instanceChanged();
        await inspectGateway(transport, destination.record, signal, destination.workspaceId);
        signal.throwIfAborted();
        transport.close();
        if (this.windows.get(login.profile.id) !== remote || remote.error) throw selectionExpired();
        remote.view.focus();
        return { ok: true, id: login.profile.id };
      }
      return await this.open(login, transport, signal, false, destination.workspaceId);
    } catch (error) {
      transport.close();
      return failure(signal.aborted ? signal.reason : error);
    } finally {
      if (this.pending === attempt) this.pending = undefined;
    }
  }

  private async open(login: PreparedLogin, transport: Lease, signal: AbortSignal,
    rememberLink: boolean, workspaceId?: string): Promise<{ ok: true; id: string }> {
    signal.throwIfAborted();
    const { id, webPort } = login.profile;
    const existing = this.windows.get(id);
    if (existing && existing.bridge.webPort !== webPort) throw instanceChanged();
    const bridge = existing?.bridge ?? new WorkspaceBridge(webPort, message => {
      const current = this.windows.get(id);
      if (!current || current.bridge !== bridge) return;
      current.error = message;
      this.detachDevice(id);
      current.view.interrupted(true);
      this.changed();
    });
    let remote = existing;
    try {
      if (!remote) {
        await bridge.listen();
        signal.throwIfAborted();
        const view = this.createView(bridge, login.profile, () => {
          bridge.close();
          if (this.windows.get(id)?.bridge === bridge) {
            this.windows.delete(id);
            if (!this.devices.get(id)?.keep && !this.keepDevice(id)) this.detachDevice(id);
            this.changed();
          }
        });
        remote = { bridge, view };
      }
      const { view } = remote;
      await bridge.attach(transport, login.token, signal, existing ? undefined : () => view.load(), workspaceId);
      signal.throwIfAborted();
      transport.closed.throwIfAborted();
      this.profiles.save(login, transport.fingerprint, rememberLink);
      this.attachDevice(login, transport, false);
      this.keyPaths.clear();
      this.windows.set(id, remote);
      remote.error = undefined;
      view.interrupted(false);
      view.focus();
      this.changed(id);
      return { ok: true, id };
    } catch (error) {
      if (!existing) {
        bridge.close();
        remote?.view.close();
      }
      throw error;
    }
  }

  cancel(requestId: string): SshReply {
    const attempt = this.pending;
    if (attempt && attempt.id === requestId) {
      attempt.selection?.release();
      attempt.controller.abort(new SshNotice(t('已取消 SSH 连接。')));
      attempt.transport?.close();
      if (attempt.selection) this.pending = undefined;
    }
    return { ok: true };
  }

  focus(id: string): SshReply {
    const remote = this.windows.get(id);
    if (!remote) return { ok: false, error: t('远端窗口已关闭，请重新连接。') };
    remote.view.focus();
    return { ok: true };
  }

  disconnect(id: string): SshReply {
    const remote = this.windows.get(id);
    const attached = this.devices.has(id);
    if (this.pending?.deviceId === id) this.cancel(this.pending.id);
    this.detachDevice(id);
    if (remote) {
      this.windows.delete(id);
      remote.bridge.close();
      remote.view.close();
    }
    if (remote || attached) this.changed();
    return { ok: true };
  }

  forget(id: string, revoke?: () => void): SshReply {
    if (this.pending || this.windows.has(id) || this.devices.has(id)) return { ok: false, error: t('请先断开 SSH 连接或取消连接尝试。') };
    try {
      revoke?.();
      this.profiles.forget(id);
      this.changed();
      return { ok: true };
    } catch (error) { return failure(error); }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pending) this.cancel(this.pending.id);
    this.keyPaths.clear();
    for (const { bridge, view } of [...this.windows.values()]) {
      bridge.close();
      view.close();
    }
    this.windows.clear();
    for (const id of this.devices.keys()) this.detachDevice(id);
  }
}
