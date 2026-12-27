import { z } from 'zod';
import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';
import { MAX_ACCOUNT_PASSWORD_LENGTH } from '../../shared/accountSync';
import { newPassword, withPassword, type PasswordCredential } from './password';
import type { AccountAction, AccountResult, AccountStatus, SyncPreview, SyncSelection } from '../../shared/accountSync';
import type { PiCatalogView } from '../../shared/piCatalog';
import type { AppConfig, LlmProviderConfig } from '../../shared/types';
import {
  challenge, decryptVault, deviceKeys, digest, encryptVault, identifier, makePin, parseRecovery, proof,
  randomId, recoveryCode, snapshot, unwrap, type Snapshot
} from './crypto';
import { contentsSchema, planSync, project, selectionSchema, settingsSnapshot, settingsVersion,
  type Contents, type PortableSettings } from './records';
import { type Profile, ProfileStore } from './profile';
import { accountOrigin, AccountFailure, post } from './transport';

const address = z.string().trim().max(254).email();
const code = z.string().trim().regex(/^\d{8}$/);
const endpoint = z.string().max(2048).optional();
const password = z.string().min(1).max(MAX_ACCOUNT_PASSWORD_LENGTH);
const accountFields = { email: address, origin: endpoint, label: z.string().trim().min(1).max(60) };
type SignIn = Extract<AccountAction, { type: 'login' | 'passwordLogin' | 'register' | 'resetPassword' }>;
const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.enum(['status', 'refresh', 'logout', 'disconnect', 'undo', 'pause']) }),
  z.strictObject({ type: z.literal('code'), email: address, origin: endpoint,
    purpose: z.enum(['register', 'reset', 'change', 'legacy']).optional() }),
  z.strictObject({ type: z.literal('login'), ...accountFields, code }),
  z.strictObject({ type: z.literal('passwordLogin'), ...accountFields, password }),
  z.strictObject({ type: z.literal('register'), ...accountFields, password, code }),
  z.strictObject({ type: z.literal('resetPassword'), ...accountFields, password, code, discardCloud: z.literal(true) }),
  z.strictObject({ type: z.literal('setPassword'), password, code }),
  z.strictObject({ type: z.literal('recover'), code: z.string().max(120) }),
  z.strictObject({ type: z.literal('approve'), device: identifier, code: z.string().max(64) }),
  z.strictObject({ type: z.literal('removeKey'), provider: z.string().min(1).max(128) }),
  z.strictObject({ type: z.literal('revoke'), device: identifier }),
  z.strictObject({ type: z.literal('preview'), selection: selectionSchema }),
  z.strictObject({ type: z.literal('apply'), ticket: identifier, savedCode: z.boolean(), password: password.optional(), conflicts: z.record(z.string(), z.enum(['local', 'cloud'])) }),
  z.strictObject({ type: z.literal('delete'), code })
]);
const unchangedSnapshot = snapshot.omit({ vault: true }).extend({ unchanged: z.literal(true) });
const defaults = (): SyncSelection => ({ preferences: true, models: true, keys: [] });
const invalid = () => new AccountNotice(t('账号数据格式不兼容，请更新应用后重试。'));
const changed = () => new AccountFailure('changed');

interface Dependencies {
  origin?: string;
  allowDevelopment?: boolean;
  store: ProfileStore;
  config: {
    get(): AppConfig;
    applyAccountSettings(patch: Partial<PortableSettings>, confirmed: readonly LlmProviderConfig[]): AppConfig;
    protectModelKeys(): void;
    readonly modelKeysProtected?: boolean;
    readonly modelKeysLocked?: boolean;
    onChanged(fn: () => void): () => void;
  };
  catalog(): Promise<PiCatalogView | null>;
  applied(patch: Partial<PortableSettings>): void;
  attention?(reason: 'review' | 'session' | 'credentials'): void;
}
interface Ticket {
  id: string; expires: number; revision: number; local: string;
  selection?: SyncSelection; newRoot?: string; remove?: string; removeKey?: string;
}
interface OpenVault { root: string; content: Contents }

/** Exactly one foreground or background operation at a time. All snapshots and secrets stay in main. */
export class AccountService {
  private profile?: Profile;
  private data?: Snapshot;
  private open?: OpenVault;
  private pending?: Ticket;
  private catalog: PiCatalogView | null = null;
  private lastError?: string;
  private queue: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private unsubscribe?: () => void;
  private readonly abort = new AbortController();
  private editing = false;
  private applying = false;

  constructor(private readonly deps: Dependencies) {}

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.deps.config.onChanged(() => {
      if (!this.applying && this.profile?.enabled && !this.profile.paused) this.schedule(2500);
    });
    if (this.deps.store.exists()) this.schedule(12000);
  }
  async dispose(): Promise<void> {
    this.abort.abort();
    this.unsubscribe?.();
    clearTimeout(this.timer);
    await this.queue;
    this.forget();
  }
  setEditing(active: boolean): void {
    this.editing = active;
    if (!active && this.profile?.enabled && !this.profile.paused) this.schedule(2500);
  }
  private schedule(ms: number): void {
    if (!this.unsubscribe || this.abort.signal.aborted) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.background(); }, ms);
    this.timer.unref();
  }
  background(): Promise<void> {
    return this.serialize(async () => {
      try {
        this.load();
        if (!this.profile?.enabled || this.profile.paused || this.editing) return;
        await this.refresh();
        if (this.editing || !this.open || this.profile.needsReview) return;
        const selection = this.profile.selection;
        const plan = this.merge(selection);
        if (plan.changes.some(item => ['conflict', 'deleteCloud', 'deleteLocal'].includes(item.action))) {
          this.save({ needsReview: true });
          this.deps.attention?.('review');
          return;
        }
        if (plan.changes.length) await this.commit(selection, {}, undefined, true);
      } catch (error) {
        this.failure(error);
        if (error instanceof AccountFailure) {
          if (error.code === 'session') this.deps.attention?.('session');
        } else if (this.deps.config.modelKeysLocked || !this.profile && this.deps.store.exists()) {
          this.deps.attention?.('credentials');
        }
      } finally {
        if (this.profile?.enabled && !this.profile.paused) this.schedule(180000);
      }
    });
  }
  run(raw: unknown): Promise<AccountResult> {
    return this.serialize(async () => {
      try {
        const parsed = actionSchema.safeParse(raw);
        if (!parsed.success) throw new AccountFailure('invalid');
        this.load();
        const preview = await this.perform(parsed.data);
        return { ok: true, status: this.status(), ...(preview ? { preview } : {}) };
      } catch (error) {
        return this.failure(error);
      }
    });
  }
  private serialize<T>(job: () => Promise<T>): Promise<T> {
    const task = this.queue.then(job);
    this.queue = task.then(() => {}, () => {});
    return task;
  }
  private load(): void {
    if (this.abort.signal.aborted) throw new AccountFailure('offline');
    this.profile ??= this.deps.store.load();
    if (this.profile && accountOrigin(this.profile.origin, this.deps.allowDevelopment) !== this.profile.origin) throw invalid();
  }
  private forget(): void {
    this.profile = undefined;
    this.data = undefined;
    this.open = undefined;
    this.pending = undefined;
    this.lastError = undefined;
  }
  private save(patch: Partial<Profile>): void {
    const next = { ...this.profile!, ...patch };
    this.deps.store.save(next);
    this.profile = next;
  }
  private failure(error: unknown): AccountResult {
    let message = error instanceof AccountNotice ? error.message :
      t('同步未完成，请检查系统凭据库、磁盘空间和设置后重试。');
    if (error instanceof AccountFailure && error.code === 'session') {
      this.forget();
      try { this.deps.store.clear(); } catch { message = t('无法清除本机账号信息，请检查文件权限。'); }
    }
    this.lastError = message;
    return { ok: false, error: message, status: this.status() };
  }
  private status(): AccountStatus {
    const p = this.profile;
    const state = !p ? 'signedOut' : !this.data ? 'offline' : !this.data.vault && !this.data.password ? 'empty' : !this.open ? 'locked' : 'ready';
    const { choices } = p ? project(this.deps.config.get(), this.open?.content.records ?? {}, this.catalog) : { choices: [] };
    return {
      origin: p?.origin ?? this.deps.origin ?? '', managedOrigin: !!this.deps.origin,
      state, email: p?.email, device: p?.device,
      passwordEnabled: p?.passwordEnabled,
      approvalCode: state === 'locked' && !p?.passwordEnabled ? p?.pin.match(/.{5}/g)?.join('-') : undefined,
      devices: (this.data?.devices ?? []).map(({ id, label, seen }) => ({
        id, label, seen, trusted: !!this.open?.content.members.some(m => m.id === id)
      })),
      selection: p?.selection ?? defaults(), providers: choices, enabled: p?.enabled ?? false,
      paused: p?.paused ?? false, lastSync: p?.lastSync, needsReview: p?.needsReview, canUndo: !!p?.undo,
      error: this.lastError
    };
  }
  private async request(route: 'read' | 'write' | 'delete' | 'logout', data = {}) {
    const p = this.profile!;
    return post(p.origin, route, data, p.session, this.abort.signal);
  }

  private accept(data: Snapshot): void {
    const p = this.profile!;
    const self = data.devices.find(d => d.id === p.device);
    if (data.device !== p.device || data.account !== p.account || self?.publicKey !== p.publicKey ||
        data.revision < p.revision || p.enabled && !data.vault || p.passwordEnabled && !data.password) throw changed();
    const root = unwrap(data, p.privateKey);
    let open: OpenVault | undefined;
    if (root) {
      const content = this.decrypt(data, root);
      if (!content.members.some(m => m.id === p.device && m.publicKey === p.publicKey && m.pin === p.pin)) throw invalid();
      open = { root, content };
    }
    this.data = data;
    this.open = open;
    this.lastError = undefined;
    if (data.revision > p.revision || !!data.password !== !!p.passwordEnabled) {
      this.save({ revision: data.revision, passwordEnabled: !!data.password });
    }
  }
  private decrypt(data: Snapshot, root: string): Contents {
    const result = contentsSchema.safeParse(decryptVault(data, root));
    if (!result.success) throw invalid();
    return result.data;
  }
  private async refresh(): Promise<void> {
    if (!this.profile) throw new AccountFailure('session');
    const prior = this.data;
    const raw = await this.request('read', prior ? { revision: prior.revision } : {});
    const same = prior && unchangedSnapshot.safeParse(raw);
    if (prior && same?.success) {
      const { devices, account, device, revision } = same.data;
      if (prior.account !== account || prior.device !== device || prior.revision !== revision) throw changed();
      this.catalog = await this.deps.catalog();
      this.accept({ ...prior, devices });
      return;
    }
    const result = snapshot.safeParse(raw);
    if (!result.success) throw invalid();
    this.catalog = await this.deps.catalog();
    this.accept(result.data);
  }
  private async login(action: SignIn): Promise<SyncPreview | undefined> {
    if (this.profile) throw changed();
    const origin = accountOrigin(this.deps.origin || action.origin || '', this.deps.allowDevelopment);
    this.deps.store.check();
    const email = action.email.toLowerCase();
    const keys = await deviceKeys();
    const pin = makePin();
    const fields = { email, label: action.label, publicKey: keys.publicKey, challenge: challenge(keys.publicKey, pin) };
    const loginResult = snapshot.extend({ session: identifier });
    let issued: string | undefined;
    const signIn = async (payload: object) => {
      const raw = await post(origin, 'login', { ...fields, ...payload }, undefined, this.abort.signal);
      const result = loginResult.safeParse(raw);
      if (!result.success) throw invalid();
      issued = result.data.session;
      return result.data;
    };
    try {
      let response: z.infer<typeof loginResult>;
      let root: string | undefined;
      if (action.type === 'login') {
        response = await signIn({ code: action.code });
        if (response.password) throw new AccountFailure('password_required');
      } else if (action.type === 'passwordLogin') {
        const params = z.strictObject({ salt: identifier }).safeParse(
          await post(origin, 'login', { method: 'parameters', email }, undefined, this.abort.signal));
        if (!params.success) throw invalid();
        const { salt } = params.data;
        const unlocked = await withPassword(email, action.password, salt, async secret => {
          const result = await signIn({ method: 'password', salt, auth: secret.auth });
          if (!result.password) throw invalid();
          return { result, root: secret.open(result.password) };
        });
        root = unlocked.root;
        response = unlocked.result;
      } else {
        const reset = action.type === 'resetPassword';
        root = randomId();
        const credential = await newPassword(email, action.password, root);
        response = await signIn({ method: reset ? 'reset' : 'register', code: action.code,
          credential, verifier: digest(proof(root)), ...(reset && { discardCloud: true }) });
        if (response.password?.salt !== credential.salt || response.password.wrapped !== credential.wrapped ||
            response.vault || response.revision) throw invalid();
      }
      const { session, ...data } = response;
      const profile: Profile = {
        version: 1, email, origin, account: data.account, device: data.device, session, ...keys, pin,
        passwordEnabled: !!data.password, revision: data.revision, selection: defaults(), enabled: false, paused: false, base: {}
      };
      this.deps.store.save(profile);
      this.profile = profile;
      this.catalog = await this.deps.catalog();
      this.accept(data);
      if (root) await this.joinWithPassword(profile, root);
    } catch (error) {
      if (issued) await post(origin, 'logout', {}, issued, this.abort.signal).catch(() => {});
      if (this.profile) {
        this.forget();
        this.deps.store.clear();
      }
      throw error;
    }
    // The device is already enrolled. A local import failure should leave it
    // signed in so the user can resolve locked storage or review a new preview.
    if (action.type === 'passwordLogin') return this.restoreAfterLogin();
  }

  /** Only a client which opened the password envelope can read and update the
   * vault. Keep the existing per-device grants so background sync needs no password. */
  private async joinWithPassword(p: Profile, root: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const data = this.data!;
      const content: Contents = data.vault ? this.decrypt(data, root) : { format: 1, records: {}, members: [] };
      if (content.members.some(m => m.id === p.device)) {
        if (this.open?.root === root) return;
        throw invalid();
      }
      const members = [...content.members, { id: p.device, publicKey: p.publicKey, pin: p.pin }];
      try {
        await this.publish({ ...content, members }, root, root);
        if (this.open?.root !== root) throw invalid();
        return;
      } catch (error) {
        if (attempt || !(error instanceof AccountFailure) || error.code !== 'changed') throw error;
        await this.refresh();
      }
    }
  }

  /** Signing in on another desktop imports the cloud selection. Never post a
   * local-only model, a new local secret, or a deletion as a side effect of login. */
  private async restoreAfterLogin(): Promise<SyncPreview | undefined> {
    const records = this.open!.content.records;
    const local = this.deps.config.get();
    const { choices } = project(local, records, this.catalog);
    const models = Object.values(records).some(item => item.value?.kind === 'provider');
    const preferences = ['themeId', 'locale', 'uiFontScale', 'showWaitingTips'].some(name => records[name]?.value);
    if (!models && !preferences) return;
    const keys = choices.filter(p => !p.excluded && p.cloudKey).map(p => p.id);
    const selection = { models, preferences, keys };
    this.save({ selection, needsReview: true });
    const plan = this.merge(selection);
    if (plan.retainedProviders.length) return this.perform({ type: 'preview', selection });
    const conflicts: Record<string, 'cloud'> = {};
    const defaults: Record<string, unknown> = { themeId: 'dark', locale: 'system', uiFontScale: 'standard', showWaitingTips: true };
    for (const item of plan.changes) {
      if (item.action === 'restore') continue;
      if (item.action === 'conflict' && !local.llm?.providers.length && Object.hasOwn(defaults, item.id) &&
          local[item.id as keyof AppConfig] === defaults[item.id]) {
        conflicts[item.id] = 'cloud';
        continue;
      }
      return this.perform({ type: 'preview', selection });
    }
    if (choices.some(p => p.excluded && (p.cloudKey || p.cloudModels))) {
      throw new AccountNotice(t('部分云端模型无法安全恢复，请检查服务商地址和配置后重新预览。'));
    }
    await this.commit(selection, conflicts);
  }

  private async publish(content: Contents, root: string, previous?: string, remove?: string,
    credential?: PasswordCredential, changeCode?: string): Promise<void> {
    const data = this.data!;
    // Reuse only public keys previously committed inside the authenticated vault.
    // A server-provided device list alone must never add a recipient.
    const members = content.members.filter(m => m.id !== remove && data.devices.some(d => d.id === m.id && d.publicKey === m.publicKey));
    if (!members.some(m => m.id === data.device) || !contentsSchema.safeParse({ ...content, members }).success) throw invalid();
    const id = previous && previous === root && data.vault ? data.vault.id : randomId();
    const vault = encryptVault(data.account, data.revision + 1, id, root, { ...content, members });
    // Removing a cloud key or replacing its destination retires the old
    // credential. Only the client can identify this in an encrypted diff.
    const discardHistory = this.open && Object.entries(this.open.content.records).some(([name, record]) => {
      const next = content.records[name]?.value;
      return record.value?.kind === 'key' && (next?.kind !== 'key' || next.target !== record.value.target);
    });
    const result = snapshot.safeParse(await this.request('write', {
      revision: data.revision, proof: previous ? proof(previous) : undefined, verifier: digest(proof(root)), vault, remove, discardHistory, credential, changeCode
    }));
    if (!result.success || result.data.revision !== data.revision + 1 || result.data.vault?.sealed !== vault.sealed ||
        credential && (result.data.password?.wrapped !== credential.wrapped || result.data.password.salt !== credential.salt)) throw changed();
    this.accept(result.data);
  }

  private merge(selection: SyncSelection) {
    if (this.deps.config.modelKeysLocked) throw new AccountNotice(t('已保护的模型密钥无法读取，请解锁系统凭据库并重启。原配置已保留。'));
    if ((this.data!.vault || this.data!.password) && !this.open) throw new AccountFailure('locked');
    return planSync(settingsSnapshot(this.deps.config.get()),
      this.open?.content ?? { format: 1, records: {}, members: [] }, this.catalog, selection, this.profile!.base);
  }

  private async commit(selection: SyncSelection, conflicts: Record<string, 'local' | 'cloud'>, newRoot?: string, auto = false): Promise<void> {
    const p = this.profile!;
    const plan = this.merge(selection);
    const { records, upload, patch, base } = plan.finish(conflicts);
    const current = settingsSnapshot(this.deps.config.get());
    const before = Object.fromEntries(Object.keys(patch).map(field =>
      [field, current[field as keyof PortableSettings]])) as Partial<PortableSettings>;
    const version = settingsVersion(this.deps.config.get());
    const hasPatch = Object.keys(patch).length > 0;
    if (selection.keys.length && !this.deps.config.modelKeysProtected) {
      this.deps.config.protectModelKeys();
      // Replace any open settings draft's plaintext with scoped handles even if publishing fails.
      this.deps.applied({});
    }
    if (newRoot || upload) {
      const members = this.open?.content.members ?? [{ id: p.device, publicKey: p.publicKey, pin: p.pin }];
      await this.publish({ format: 1, records, members }, newRoot ?? this.open!.root, this.open?.root);
    }
    if (version !== settingsVersion(this.deps.config.get()) || auto && this.editing || this.abort.signal.aborted) throw changed();
    let undo = p.undo;
    if (hasPatch) {
      this.applying = true;
      try {
        // Only a real address conflict resolved as a complete cloud pair is
        // allowed to replace a local connection with the same secret. Never
        // infer approval from an extra, renderer-supplied conflict entry.
        const confirmed = patch.llm?.providers.filter(p => !auto && p.apiKey && selection.keys.includes(p.id) &&
          plan.changes.some(c => c.differentAddress && c.id === 'provider:' + p.id && conflicts[c.id] === 'cloud'));
        const updated = this.deps.config.applyAccountSettings(patch, confirmed ?? []);
        undo = { before, after: settingsVersion(updated) };
        this.deps.applied(patch);
      } finally { this.applying = false; }
    }
    // A confirmed deletion ends ongoing consent for that provider's credential.
    const keys = selection.keys.filter(id => records['key:' + id]?.value?.kind === 'key');
    this.save({ selection: { ...selection, keys }, base, enabled: true, paused: false, lastSync: Date.now(), needsReview: false, undo });
    this.schedule(180000);
  }

  private async perform(action: AccountAction): Promise<SyncPreview | undefined> {
    const p = this.profile;
    if (action.type === 'status') {
      if (p) await this.refresh();
      return;
    }
    const ticket = this.pending;
    this.pending = undefined;
    this.lastError = undefined;
    if (action.type === 'code') {
      const origin = p?.origin ?? accountOrigin(this.deps.origin || action.origin || '', this.deps.allowDevelopment);
      if (p && p.email !== action.email.toLowerCase()) throw changed();
      if (!p) this.deps.store.check();
      await post(origin, 'code', { email: action.email, purpose: action.purpose }, p?.session, this.abort.signal);
      return;
    }
    if (action.type === 'login' || action.type === 'passwordLogin' || action.type === 'register' || action.type === 'resetPassword') {
      return this.login(action);
    }
    if (!p) throw new AccountFailure('session');
    if (action.type === 'logout' || action.type === 'disconnect' || action.type === 'delete') {
      if (action.type === 'delete') await this.request('delete', { code: action.code, revision: p.revision });
      else if (action.type === 'logout') await this.request('logout');
      this.deps.store.clear();
      this.forget();
      return;
    }
    if (action.type === 'pause') { this.save({ paused: true }); return; }
    if (action.type === 'undo') {
      if (!p.undo || p.undo.after !== settingsVersion(this.deps.config.get())) throw new AccountNotice(t('本机设置已经变化，无法撤销。请重新预览。'));
      this.save({ paused: true });
      this.deps.config.applyAccountSettings(p.undo.before, p.undo.before.llm?.providers ?? []);
      this.save({ undo: undefined, base: {}, needsReview: true });
      this.deps.applied(p.undo.before);
      return;
    }
    await this.refresh();
    const data = this.data!;
    if (action.type === 'refresh') return;
    if (action.type === 'setPassword') {
      if ((data.vault || data.password) && !this.open) throw new AccountFailure('locked');
      const root = randomId();
      const credential = await newPassword(p.email, action.password, root);
      const members = [{ id: p.device, publicKey: p.publicKey, pin: p.pin }];
      await this.publish({ format: 1, records: this.open?.content.records ?? {}, members }, root,
        this.open?.root, undefined, credential, action.code);
      return;
    }
    if (action.type === 'recover' || action.type === 'approve') {
      if (!data.vault || data.password) throw changed();
      const recover = action.type === 'recover';
      const target = data.devices.find(d => d.id === (recover ? p.device : action.device));
      if (!target || (recover ? !!this.open : !this.open || target.id === p.device)) throw changed();
      const pin = recover ? p.pin : action.code.toUpperCase().replace(/[-\s]/g, '');
      if (challenge(target.publicKey, pin) !== target.challenge) throw new AccountNotice(t('设备校验码不匹配，请核对新电脑上的校验码。'));
      const root = recover ? parseRecovery(action.code) : this.open!.root;
      const content = recover ? this.decrypt(data, root) : this.open!.content;
      if (content.members.some(m => m.id === target.id)) throw changed();
      const members = [...content.members, { id: target.id, publicKey: target.publicKey, pin }];
      await this.publish({ ...content, members }, root, root);
      return;
    }
    if (action.type === 'removeKey') {
      if (!this.open || this.open.content.records['key:' + action.provider]?.value?.kind !== 'key') throw changed();
      this.pending = { id: randomId(), expires: Date.now() + 10 * 60000, revision: data.revision,
        local: settingsVersion(this.deps.config.get()), removeKey: action.provider };
      return { ticket: this.pending.id, changes: [], removingKey: action.provider };
    }
    if (action.type === 'preview' || action.type === 'revoke') {
      const revoke = action.type === 'revoke';
      if (revoke && (!this.open || action.device === p.device || !data.devices.some(d => d.id === action.device))) throw changed();
      const rotate = revoke && this.open!.content.members.some(m => m.id === action.device);
      const newRoot = !data.vault || rotate ? randomId() : undefined;
      const { changes, retainedProviders } = revoke ? { changes: [], retainedProviders: [] } : this.merge(action.selection);
      const pending: Ticket = {
        id: randomId(), expires: Date.now() + 10 * 60000, revision: data.revision,
        local: settingsVersion(this.deps.config.get()), newRoot,
        ...(revoke ? { remove: action.device } : { selection: action.selection })
      };
      this.pending = pending;
      return { ticket: pending.id, changes, retainedProviders, removingDevice: pending.remove,
        requirePassword: !!(data.password && newRoot),
        recoveryCode: newRoot && !data.password ? recoveryCode(newRoot) : undefined };
    }
    if (action.type !== 'apply' || !ticket || ticket.id !== action.ticket || ticket.expires < Date.now() || ticket.revision !== data.revision ||
        ticket.local !== settingsVersion(this.deps.config.get()) || ticket.newRoot && !data.password && !action.savedCode) throw changed();
    if (ticket.removeKey) {
      if (!this.open) throw changed();
      const { root, content } = this.open;
      const name = 'key:' + ticket.removeKey;
      const records = { ...content.records, [name]: { version: content.records[name].version + 1, value: null } };
      await this.publish({ ...content, records }, root, root);
      const base = { ...p.base };
      delete base[name];
      this.save({ base, selection: { ...p.selection, keys: p.selection.keys.filter(id => id !== ticket.removeKey) } });
    } else if (ticket.remove) {
      if (!this.open) throw changed();
      const lock = data.password;
      const current = this.open;
      const root = ticket.newRoot ?? current.root;
      let credential: PasswordCredential | undefined;
      if (lock && ticket.newRoot) {
        if (!action.password) throw new AccountFailure('credentials');
        credential = await withPassword(p.email, action.password, lock.salt, keys => {
          if (keys.open(lock) !== current.root) throw new AccountFailure('credentials');
          return keys.wrap(root);
        });
      }
      await this.publish(current.content, root, current.root, ticket.remove, credential);
    } else {
      await this.commit(ticket.selection!, action.conflicts, ticket.newRoot);
    }
    return;
  }
}
