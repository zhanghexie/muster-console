import { randomUUID } from 'node:crypto';
import { t } from '../../shared/i18n';
import { isDeviceTaskText } from './input';
import { parseWorkerTargetConfig } from '../../shared/workerTargetConfig';
import { deviceLabel, type DeviceExecution, type DeviceOverview, type DeviceShare, type SshWorkspaceProfile } from '../../shared/sshWorkspace';
import type { AppContext } from '../context';
import type { DelegateTaskInput } from '../tasks/delegate';
import { resolveSessionTarget } from '../sessions/targets';
import { SshNotice } from '../sshWorkspace/profiles';
import type { SshWorkspaces } from '../sshWorkspace/service';
import { assertDefaultCheckout, checkout, cleanCheckout, type Checkout } from './repository';
import { deviceChange, type DevicePreferences, type Share } from './preferences';
import type { DeviceCall, DeviceHandler } from './protocol';

const stale = () => new SshNotice(t('工作区、仓库或设备已变化，请刷新后重试。'));
const message = (error: unknown) => error instanceof SshNotice ? error.message : t('无法检查仓库，请重新连接设备。');
export interface DeviceSlot {
  execution: DeviceExecution;
  assertCurrent(): void;
  finish(used: boolean): void;
}

export class DeviceDispatch {
  private readonly pending = new Map<string, Share>();
  private readonly issues = new Map<string, string>();
  private disposed = false;
  constructor(private readonly ctx: AppContext, private readonly devices: Pick<SshWorkspaces, 'list' | 'device'>,
    private readonly preferences: DevicePreferences, readonly call: DeviceCall,
    readonly receive: DeviceHandler, private readonly changed: (workspaceId: string) => void,
    private readonly workspaceLimit: (workspaceId: string) => number,
    readonly startingJobs: (workspaceId: string) => string[]) {}

  /** An optional device cap can only lower the workspace's existing concurrency budget. */
  effectiveLimit(workspaceId: string, workspaceLimit = this.workspaceLimit(workspaceId)): number {
    const local = this.preferences.read().local.find(item => item.workspaceId === workspaceId);
    return local ? Math.min(local.limit, workspaceLimit || Infinity) : workspaceLimit;
  }

  private profiles() {
    const reply = this.devices.list();
    if (!reply.ok) throw new SshNotice(reply.error);
    return reply.profiles;
  }

  private async inspect(profile: SshWorkspaceProfile, repo: Checkout): Promise<DeviceShare> {
    const saved = this.preferences.read().outgoing.find(row => row.workspaceId === repo.target.workspaceId &&
      row.profileId === profile.id && row.source === repo.id);
    const state: DeviceShare = { enabled: !!saved, limit: saved?.limit ?? 2, checkout: saved?.checkout, candidates: [] };
    if (!profile.automatic) return { ...state, message: t('请使用 SSH 自动发现重新添加设备，手动网址只能打开工作区。') };
    if (!this.devices.device(profile.id)) return { ...state, message: t('连接设备后检查同一仓库。') };
    try {
      const result = await this.call(profile.id, { action: 'inspect', origin: repo.origin, base: repo.head });
      if (result.state !== 'matches') return { ...state, message: result.state === 'failed' ? result.error : t('无法检查仓库，请重新连接设备。') };
      state.candidates = result.checkouts;
      const reason = !result.checkouts.length ? t('未找到同一仓库，请在远端集序打开相同 origin 的项目。')
        : !result.checkouts.some(c => c.limit) ? t('请在远端「设备与连接」为这个仓库开启「允许接收任务」。')
        : !result.checkouts.some(c => c.limit && c.hasBase) ? t('远端缺少本机基准提交，请同步 Git 后刷新。')
        : saved && !result.checkouts.some(c => c.id === saved.checkout && c.limit && c.hasBase) ? t('原授权目录已不可用，请关闭后重新选择。')
        : saved ? this.issues.get(this.issueKey(saved)) : undefined;
      return { ...state, message: reason };
    } catch (error) { return { ...state, message: message(error) }; }
  }

  async overview(workspaceId: string, localOnly = false): Promise<DeviceOverview> {
    if (typeof workspaceId !== 'string' || !workspaceId) throw stale();
    const cfg = this.ctx.config.get();
    const ws = cfg.workspaces.find(row => row.id === workspaceId);
    if (!ws) throw stale();
    const state: DeviceOverview = { workspace: ws.name || ws.path, receive: 0, devices: {} };
    if (localOnly) {
      state.workspaceLimit = this.workspaceLimit(workspaceId);
      state.localLimit = this.preferences.read().local.find(row => row.workspaceId === workspaceId)?.limit ?? 0;
    }
    let repo: Checkout;
    try { repo = await checkout(await resolveSessionTarget(cfg, { workspaceId })); }
    catch (error) { return { ...state, message: message(error) }; }
    state.source = repo.id;
    state.receive = this.preferences.read().incoming.find(row => row.workspaceId === workspaceId && row.source === repo.id)?.limit ?? 0;
    if (localOnly) return state;
    await Promise.all(this.profiles().map(async profile => { state.devices[profile.id] = await this.inspect(profile, repo); }));
    if (Object.values(state.devices).some(item => item.candidates.some(c => c.hasBase && c.limit))) {
      try {
        if (!await cleanCheckout(repo.target.sourceRoot.path)) state.message = t('本机有未提交改动，新任务暂留本机。');
      } catch { state.message = t('无法检查仓库，请重新连接设备。'); }
    }
    assertDefaultCheckout(this.ctx.config.get(), repo);
    return state;
  }

  async change(workspaceId: string, raw: unknown): Promise<void> {
    const input = deviceChange.parse(raw);
    if (input.action === 'limit') {
      const config = this.ctx.config.get();
      if (this.disposed || !workspaceId || config.activeWorkspaceId !== workspaceId ||
          !config.workspaces.some(row => row.id === workspaceId && !row.rootsError)) throw stale();
      const ceiling = this.workspaceLimit(workspaceId);
      if (ceiling && input.limit > ceiling) throw stale();
      this.preferences.limit(workspaceId, input.limit);
      this.changed(workspaceId);
      return;
    }
    const repo = await checkout(await resolveSessionTarget(this.ctx.config.get(), { workspaceId }));
    if (!workspaceId || input.source !== repo.id || this.disposed) throw stale();
    assertDefaultCheckout(this.ctx.config.get(), repo);
    if (input.action === 'receive') {
      if (input.limit && !this.ctx.webAccess?.sshHosting().enabled) throw new SshNotice(t('请先开启网页访问和 SSH 自动发现。'));
      this.preferences.receive(workspaceId, repo.id, input.limit);
    } else {
      const { profileId, checkout: targetId, limit } = input;
      if (limit) {
        const profile = this.profiles().find(item => item.id === profileId);
        if (!profile) throw stale();
        const link = this.devices.device(profileId);
        const status = await this.inspect(profile, repo);
        const target = status.candidates.find(row => row.id === targetId);
        assertDefaultCheckout(this.ctx.config.get(), repo);
        if (!target?.hasBase || target.limit < limit || !link || link !== this.devices.device(profileId) || this.disposed) throw stale();
      }
      const change = { workspaceId, source: repo.id, profileId, checkout: targetId, limit };
      this.preferences.share(change);
      this.issues.delete(this.issueKey(change));
    }
    this.changed(workspaceId);
  }

  private issueKey(row: Share) { return JSON.stringify([row.workspaceId, row.profileId]); }
  private active(profileId: string, checkout?: string): number {
    const ids = new Set<string>();
    for (const [id, item] of this.pending) if (item.profileId === profileId && (!checkout || item.checkout === checkout)) ids.add(id);
    for (const row of this.ctx.sessions.list()) {
      const binding = row.deviceExecution;
      if (binding?.profileId === profileId && (!checkout || binding.checkout === checkout) &&
          !row.archived && this.ctx.agentSessions?.isBusy(row.id)) ids.add(binding.job);
    }
    return ids.size;
  }
  keep(id: string) {
    try { return this.preferences.read().outgoing.some(item => item.profileId === id) || this.active(id) > 0; }
    catch { return this.active(id) > 0; }
  }
  forget(id: string) {
    if (this.active(id)) throw new SshNotice(t('此设备仍有任务，请等任务结束或停止后再忘记。'));
    this.preferences.forget(id);
  }
  dispose() { this.disposed = true; }

  hasConnectedShare(workspaceId: string): boolean {
    try {
      return !this.disposed && this.preferences.read().outgoing.some(row =>
        row.workspaceId === workspaceId && !!this.devices.device(row.profileId));
    } catch { return false; }
  }

  assertAssignment(workspaceId: string, binding: DeviceExecution): void {
    if (this.disposed || !this.preferences.read().outgoing.some(row => row.workspaceId === workspaceId &&
        row.profileId === binding.profileId && row.source === binding.source && row.checkout === binding.checkout)) throw stale();
  }

  /** A saved grant only applies to a fresh, single-repository scheduler task with a GUI route. */
  async reserve(input: DelegateTaskInput, job: string = randomUUID(), onBusy?: () => void): Promise<DeviceSlot | undefined> {
    const ws = input.workspaceId;
    const candidate = input.capturedRoute?.candidates[0]?.config;
    const group = input.isolationGroups?.[0];
    if (this.disposed || !ws || !input.isolate || input.parentSessionId || input.routingCallerSessionId ||
        !input.extensionMeta?.workerCompletionNotice || input.extensionMeta.deliveryRemote || input.configurePermissions ||
        input.guiMode || input.nativeConfig || input.piModeId || input.attachments?.length || input.reservedSessionId ||
        !input.task?.trim() || input.task.length > 150_000 || !isDeviceTaskText(input.task) ||
        !candidate || candidate.surface !== 'gui' || candidate.cliLaunchOptions || !group || group.relativePath || group.repoSet?.length ||
        input.isolationGroups?.length !== 1 || group.rootId !== input.capturedSource?.rootId || input.queueOwner) return;
    try {
      const shares = this.preferences.read().outgoing.filter(row => row.workspaceId === ws && this.devices.device(row.profileId));
      if (!shares.length || this.ctx.sessions.get(job)) return;
      // Rebuild the wire data from the model identity and parameters only. A future
      // local-only field on a routing candidate must never silently cross the tunnel.
      const config = parseWorkerTargetConfig(candidate);
      const target = await resolveSessionTarget(this.ctx.config.get(), input);
      if (target.cwd !== target.sourceRoot.path) return;
      const repo = await checkout(target);
      assertDefaultCheckout(this.ctx.config.get(), repo);
      const available = shares.filter(row => row.source === repo.id);
      if (!available.length) return;
      if (!await cleanCheckout(target.cwd)) return;
      const load = (row: Share) => this.active(row.profileId, row.checkout) / row.limit;
      for (const share of available.sort((a, b) => load(a) - load(b))) {
        const { profileId, checkout: checkoutId } = share;
        const link = this.devices.device(profileId);
        const profile = this.profiles().find(p => p.id === profileId);
        if (!link || !profile || load(share) >= 1) continue;
        const scope = { job, checkout: checkoutId, base: repo.head };
        const assertCurrent = () => {
          assertDefaultCheckout(this.ctx.config.get(), repo);
          if (this.disposed || this.devices.device(profileId) !== link ||
              !this.preferences.read().outgoing.some(row => row.workspaceId === ws && row.profileId === profileId &&
                row.checkout === checkoutId && row.source === repo.id && row.limit === share.limit)) throw stale();
        };
        this.pending.set(job, share);
        let released = false;
        const finish = (used: boolean) => {
          if (released) return;
          released = true;
          this.pending.delete(job);
          if (!used) void this.call(profileId, { action: 'release', ...scope }).catch(() => {});
        };
        try {
          assertCurrent();
          const result = await this.call(profileId, { action: 'reserve', ...scope, config: { ...config } });
          assertCurrent();
          if (result.state !== 'reserved') {
            if (result.state === 'failed') this.issues.set(this.issueKey(share), result.error);
            if (result.state === 'busy') onBusy?.();
            this.pending.delete(job);
            continue;
          }
          this.issues.delete(this.issueKey(share));
          return { execution: { profileId, label: deviceLabel(profile), source: repo.id, ...scope }, assertCurrent, finish };
        } catch (error) { this.issues.set(this.issueKey(share), message(error)); finish(false); }
      }
    } catch { /* A pre-launch refusal leaves the original local admission and queue intact. */ }
    return;
  }
}
