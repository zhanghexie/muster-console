import { t } from '../../shared/i18n';
import { guiMessageText } from '../../shared/guiWorker';
import { resolveLaunchConfiguration } from '../../shared/guiInheritMeta';
import { isActiveCodingWorker } from '../../shared/sessionQuery';
import type { SessionMeta } from '../../shared/types';
import type { DeviceCheckout } from '../../shared/sshWorkspace';
import type { AppContext } from '../context';
import { mapLimit } from '../mapLimit';
import { resolveSessionTarget } from '../sessions/targets';
import { SshNotice } from '../sshWorkspace/profiles';
import type { validateWorkerConfig } from '../tasks/workerRoutingCatalog';
import type { DevicePreferences } from './preferences';
import type { DeviceCommand, DeviceHandler, DeviceResponse } from './protocol';
import { assertDefaultCheckout, checkout, exportResult, hasCommit, treeHead, type Checkout } from './repository';

type Job = { job: string; checkout: string; base: string };
type Turn = Job & { turn: string };
type Reservation = Job & { expires: number; repo: Checkout; launch: ReturnType<typeof resolveLaunchConfiguration> };
type Starting = Turn & { workspaceId?: string; cancelled: boolean; settled: Promise<void> };
const same = (a: Job, b: Job) => a.job === b.job && a.checkout === b.checkout && a.base === b.base;
const messageId = (turn: Turn) => 'device-task-' + turn.turn;
const turnKey = (turn: Turn) => turn.job + ':' + turn.turn;
const unavailable = () => new SshNotice(t('远端仓库或接单授权已变化，请在执行设备上检查「设备与连接」。'));
const changed = () => new SshNotice(t('远端任务树和本机版本不一致，请先核对已有提交。'));

/** Only the receiving desktop can opt a physical checkout into incoming work. */
export class DeviceReceiver {
  private readonly reservations = new Map<string, Reservation>();
  private readonly starting = new Map<string, Starting>();
  private readonly stopped = new Map<string, number>();
  constructor(private readonly ctx: AppContext, private readonly preferences: DevicePreferences,
    private readonly validate: typeof validateWorkerConfig, private readonly localSlots: (workspaceId: string) => number,
    private readonly releaseStart: (workspaceId: string) => void) {}

  /** Local admission must see a claimed slot while its worktree / driver is being created. */
  readonly startingJobs = (workspaceId: string) => [...this.starting.values()]
    .filter(row => row.workspaceId === workspaceId).map(row => row.job);

  private async inspect(origin: string, base: string) {
    const cfg = this.ctx.config.get();
    const checkouts: DeviceCheckout[] = [];
    // A single refresh should not start one set of Git processes per open project at once.
    await mapLimit(cfg.workspaces.filter(ws => !ws.rootsError), 3, async ws => {
      try {
        const repo = await checkout(await resolveSessionTarget(cfg, { workspaceId: ws.id }));
        if (repo.origin !== origin) return;
        const hasBase = await hasCommit(repo.target.sourceRoot.path, base);
        assertDefaultCheckout(this.ctx.config.get(), repo);
        checkouts.push({ id: repo.id, name: ws.name || repo.target.sourceRoot.path, path: repo.target.sourceRoot.path,
          limit: this.limit(repo), hasBase });
      } catch { /* A closed, unavailable or non-Git workspace cannot be selected. */ }
    });
    return checkouts.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  }
  private limit(repo: Checkout): number {
    const ws = repo.target.workspaceId;
    const granted = this.preferences.read().incoming.find(row => row.workspaceId === ws && row.source === repo.id)?.limit ?? 0;
    return granted ? Math.min(granted, this.ctx.deviceDispatch?.effectiveLimit(ws) || Infinity) : 0;
  }
  private assertCurrent(repo: Checkout, authorized: () => boolean): void {
    assertDefaultCheckout(this.ctx.config.get(), repo);
    if (!authorized() || !this.limit(repo)) throw unavailable();
  }
  private async resolve(id: string, authorized: () => boolean) {
    const grant = this.preferences.read().incoming.find(row => row.source === id);
    if (!grant || !authorized()) throw unavailable();
    const repo = await checkout(await resolveSessionTarget(this.ctx.config.get(), { workspaceId: grant.workspaceId }));
    if (repo.id !== id) throw unavailable();
    this.assertCurrent(repo, authorized);
    return repo;
  }

  /** Checked synchronously immediately before claiming, across every SSH connection and open workspace. */
  private capacity(repo: Checkout, except: string): boolean {
    const running = new Map<string, { checkout: string; workspaceId?: string }>();
    for (const row of this.reservations.values()) running.set(row.job, { checkout: row.checkout, workspaceId: row.repo.target.workspaceId });
    for (const row of this.starting.values()) if (row.workspaceId) running.set(row.job, row);
    for (const session of this.ctx.sessions.list()) {
      const row = session.deviceWorker;
      if (!row || session.archived || !(this.ctx.agentSessions?.isBusy(session.id) || isActiveCodingWorker(session))) continue;
      running.set(row.job, { checkout: row.checkout, workspaceId: session.workspaceId });
    }
    running.delete(except);
    const slots = [...running.values()];
    return running.size < 4 && slots.filter(row => row.checkout === repo.id).length < this.limit(repo) &&
      slots.filter(row => row.workspaceId === repo.target.workspaceId).length < this.localSlots(repo.target.workspaceId);
  }

  private find(job: Job) {
    const session = this.ctx.sessions.findDeviceWorker(job.job);
    if (session && (!session.deviceWorker || !same(session.deviceWorker, job) || session.archived)) throw unavailable();
    return session;
  }
  private async reserve(input: Extract<DeviceCommand, { action: 'reserve' }>, authorized: () => boolean): Promise<DeviceResponse> {
    if (this.find(input) || this.starting.has(input.job) || this.reservations.has(input.job)) return { state: 'busy' };
    const repo = await this.resolve(input.checkout, authorized);
    if (!this.capacity(repo, input.job)) return { state: 'busy' };
    if (!await hasCommit(repo.target.sourceRoot.path, input.base)) throw changed();
    const checked = await this.validate(this.ctx, repo.target, input.config, true).catch(() => {
      throw new SshNotice(t('执行设备无法使用指定的 Harness 或模型，请在远端检查接入设置。'));
    });
    const { config } = checked;
    if (config.surface !== 'gui' || !this.ctx.sessions.isChatRuntime(config.runtimeId)) throw unavailable();
    const launch = resolveLaunchConfiguration({ runtime: config.runtimeId, acpPresetId: config.acpPresetId,
      model: config.model, modelParameters: checked.launchParameters }, undefined, this.ctx.config.get().defaultRuntime,
    id => this.ctx.sessions.isChatRuntime(id));
    this.assertCurrent(repo, authorized);
    if (this.find(input) || this.starting.has(input.job) || this.reservations.has(input.job) ||
        !this.capacity(repo, input.job)) return { state: 'busy' };
    this.reservations.set(input.job, { job: input.job, checkout: input.checkout, base: input.base, repo, launch, expires: Date.now() + 180_000 });
    return { state: 'reserved' };
  }

  private status(input: Turn, session: SessionMeta | undefined): DeviceResponse {
    const starting = this.starting.get(input.job);
    if (starting?.turn === input.turn && same(starting, input)) return { state: 'starting', text: '' };
    if (this.stopped.has(turnKey(input))) return { state: 'cancelled' };
    const host = this.ctx.agentSessions;
    if (!session || !host) return { state: 'missing' };
    const history = host.getHistory(session.id, { light: true });
    const index = history?.messages.findIndex(item => item.id === messageId(input)) ?? -1;
    if (!history || index < 0) return { state: 'missing' };
    const reply = history.messages[index + 1];
    if (!reply || reply.role !== 'assistant') return history.busy ? { state: 'starting', text: '' }
      : { state: 'failed', error: t('未能确认远端执行结果，请核对原会话，避免重复派发。') };
    if (history.messages.slice(index + 2).some(message => message.role === 'user')) {
      return { state: 'failed', error: t('未能确认远端执行结果，请核对原会话，避免重复派发。') };
    }
    if (reply.error) return { state: 'failed', error: t('远端执行失败，请打开远程工作区查看会话详情。') };
    if (reply.aborted && !history.busy) return { state: 'cancelled' };
    if (history.busy && host.entries.get(session.id)?.acknowledgedDeviceInput !== messageId(input)) {
      return { state: 'starting', text: '', attention: !!host.boardRequests(session.id)?.length };
    }
    const text = guiMessageText(reply).slice(0, 256_000);
    if (history.busy) return { state: 'running', text, attention: !!host.boardRequests(session.id)?.length };
    if (!reply.finishedAt) return { state: 'failed', error: t('未能确认远端执行结果，请核对原会话，避免重复派发。') };
    return { state: 'finished', text };
  }

  private async start(input: Extract<DeviceCommand, { action: 'start' }>, authorized: () => boolean): Promise<DeviceResponse> {
    const session = this.find(input);
    const existing = this.status(input, session);
    if (existing.state !== 'missing') return existing;
    const held = this.reservations.get(input.job);
    if (!session && (!held || !same(held, input))) throw unavailable();
    const host = this.ctx.agentSessions;
    if (!host || this.starting.has(input.job) || (session && host.isBusy(session.id))) return { state: 'busy' };
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const active: Starting = { job: input.job, checkout: input.checkout, base: input.base, turn: input.turn, cancelled: false, settled };
    this.starting.set(input.job, active);
    this.reservations.delete(input.job);
    let worker = session;
    try {
      const repo = await this.resolve(input.checkout, authorized);
      if (!this.capacity(repo, input.job)) return { state: 'busy' };
      const { target } = repo;
      active.workspaceId = target.workspaceId;
      const assertLaunch = () => {
        this.assertCurrent(repo, authorized);
        if (active.cancelled) throw new SshNotice(t('已停止远端任务。'));
      };
      if (!worker) {
        if (!held || input.from !== input.base) throw changed();
        assertLaunch();
        worker = await this.ctx.sessions.createTerminal({
          name: input.name, ...held.launch, workspaceId: target.workspaceId,
          rootId: target.sourceRoot.rootId, capturedSource: target.sourceRoot, cwd: target.cwd,
          isolate: true, isolationGroups: [{ rootId: target.sourceRoot.rootId, relativePath: '', repoSet: [] }],
          activate: false, injectHostIntro: true, assertRoutingCurrent: assertLaunch,
          deviceWorker: { job: input.job, checkout: input.checkout, base: input.base }
        });
      } else if (!host.isOpen(worker.id)) {
        await this.ctx.sessions.respawn(worker.id);
      }
      if (worker.workspaceId !== target.workspaceId || worker.sourceRoot?.physicalPath !== target.sourceKey ||
          await treeHead(worker, input.base) !== input.from) throw changed();
      const bound = await checkout(target);
      if (bound.id !== input.checkout) throw unavailable();
      assertLaunch();
      if (this.find(input)?.id !== worker.id) throw unavailable();
      if (!this.capacity(repo, input.job)) return { state: 'busy' };
      const sent = await host.send(worker.id, input.text, undefined, {
        messageId: messageId(input), fromInject: true, workerTask: true, source: 'scheduler', requireIdle: true, steerOnBusy: false
      });
      if (!sent.ok) throw new SshNotice(t('远端会话未接受任务，请核对模型设置和当前会话状态。'));
      if (active.cancelled) await host.abort(worker.id, { holdQueue: true });
    } finally {
      this.starting.delete(input.job);
      settle();
      if (active.workspaceId) this.releaseStart(active.workspaceId);
    }
    return this.status(input, worker);
  }

  private async abort(input: Turn, session: SessionMeta | undefined): Promise<DeviceResponse> {
    const active = this.starting.get(input.job);
    if (active && same(active, input) && active.turn === input.turn) {
      active.cancelled = true;
      await active.settled;
      session = this.find(input);
    }
    const current = this.status(input, session);
    if (session && (current.state === 'running' || current.state === 'starting')) {
      const host = this.ctx.agentSessions!;
      const history = host.getHistory(session.id, { light: true });
      if (history?.messages.filter(m => m.role === 'user').at(-1)?.id !== messageId(input)) throw unavailable();
      await host.abort(session.id, { holdQueue: true });
      return this.status(input, this.find(input));
    }
    if (current.state !== 'missing') return current;
    // Separate SSH channels can reorder abort and start. Only remember an abort
    // for an existing job, longer than the maximum in-flight request lifetime.
    const held = this.reservations.get(input.job);
    if (held && same(held, input)) this.reservations.delete(input.job);
    else if (!session && !active?.cancelled) return { state: 'missing' };
    if (this.stopped.size >= 512) throw unavailable();
    this.stopped.set(turnKey(input), Date.now() + 180_000);
    return { state: 'cancelled' };
  }

  readonly handle: DeviceHandler = async (input, authorized) => {
    if (!authorized()) throw unavailable();
    for (const [id, item] of this.reservations) if (item.expires <= Date.now()) this.reservations.delete(id);
    for (const [id, expires] of this.stopped) if (expires <= Date.now()) this.stopped.delete(id);
    if (input.action === 'inspect') return { state: 'matches', checkouts: await this.inspect(input.origin, input.base) };
    if (input.action === 'reserve') return this.reserve(input, authorized);
    if (input.action === 'release') {
      const held = this.reservations.get(input.job);
      if (held && same(held, input)) this.reservations.delete(input.job);
      return { state: 'released' };
    }
    if (input.action === 'start') return this.start(input, authorized);
    const session = this.find(input);
    if (input.action === 'abort') return this.abort(input, session);
    const current = this.status(input, session);
    if (input.action !== 'result' || current.state !== 'finished' || !session) return current;
    try {
      const data = await exportResult(session, input.base, input.from);
      const live = this.find(input);
      if (live?.id !== session.id || this.status(input, live).state !== 'finished') throw changed();
      // Only forward an actual Worker declaration made during this reply. Neither a user
      // changing the board nor the end of an ordinary conversational turn is a declaration.
      const messages = this.ctx.agentSessions?.getHistory(session.id, { light: true })?.messages;
      const reply = messages?.at(-1);
      const phase = live.phase;
      const declaration = phase?.source === 'model' && (phase.value === 'done' || phase.value === 'needs_you') &&
        reply?.role === 'assistant' && !!reply.finishedAt && phase.ts >= reply.ts && phase.ts <= reply.finishedAt &&
        messages?.at(-2)?.id === messageId(input) ? phase.value : undefined;
      return { state: 'result', ...data, declaration };
    } catch { throw new SshNotice(t('远端提交无法回传，请检查任务分支和基准，增量包须小于 16 MB。')); }
  };
}
