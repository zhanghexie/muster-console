import type { HostNotificationBatch } from '../../../shared/hostNotification';
import type { PiAgentEvent, PiSessionHandle } from '../../../shared/piEvents';
import { SCHEDULER_BACKGROUND_TURN_NOTICE } from '../../../shared/schedulerBackgroundTurn';
import type { SessionMeta } from '../../../shared/types';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import type { GuiContextUsage, GuiDriverStreamEvent } from '../../agentSession/types';
import type { AppContext } from '../../context';
import type { SchedulerHarnessCheckpoint } from '../../runtimeKernel/schedulerSqlite';
import { piRecallSnapshot } from '../../memory/recallDedup';
import { notificationPrompt } from '../providers/hostNotification';
import { listDelegateProblems } from '../../tasks/delegateProblems';
import { measureDelivery, measuringDelivery } from '../../tasks/deliveryDiagnostics';
import { deltaPaused } from '../../tasks/deliveryAdmission';
import {
  DELIVERY_DELTA_CHAR_LIMIT, DeliveryBaseline, queueDeliveryLine, withoutDesktopDelta, workerDeliveryLine,
  type DeliveryDigest, type DeliveryLine, type DeliveryScope
} from './deliveryDigest';
import type { WsAgentBucket } from './types';
import { currentDeliveryTurn } from './deliveryOrigin';

type Engine = { pi: PiSessionHandle; epoch: string } | { key: string; token: string; assistantId: string };
type Ready = { engine?: Engine; scope: string; baseline: DeliveryBaseline; branch: WsAgentBucket['schedulerSession'] };
const baselines = new WeakMap<WsAgentBucket, Ready>();
const owners = new WeakMap<WsAgentBucket, DeliveryDeltaTurn>();
// The persistent native slot belongs to desktop. IM may continue only in
// this process, in the immediately preceding, identically authorized context.
const remoteCheckpoints = new WeakMap<WsAgentBucket, {
  scope: string; branch: WsAgentBucket['schedulerSession']; value: SchedulerHarnessCheckpoint
}>();

function nativeIdentity(checkpoint?: SchedulerHarnessCheckpoint): Engine | undefined {
  if (!checkpoint?.token || !checkpoint.assistantId) return;
  return { key: checkpoint.key, token: checkpoint.token, assistantId: checkpoint.assistantId };
}

function sameContext(a: Engine | undefined, b: Engine | undefined): boolean {
  if (!a || !b) return false;
  return 'pi' in a ? 'pi' in b && a.pi === b.pi && a.epoch === b.epoch
    : 'key' in b && a.key === b.key && a.token === b.token && a.assistantId === b.assistantId;
}

function charBudget(usage: Pick<GuiContextUsage, 'tokens' | 'contextWindow'> | undefined, inputLength: number): number {
  if (!usage || usage.tokens == null || !(usage.contextWindow > 0)) return DELIVERY_DELTA_CHAR_LIMIT;
  // Prefer the existing prompt and a response margin over an optional context hint.
  const remaining = usage.contextWindow - usage.tokens - inputLength - 1024;
  return Number.isFinite(remaining) ? Math.min(DELIVERY_DELTA_CHAR_LIMIT, Math.max(0, remaining)) : 0;
}

function userText(message: unknown): string | undefined {
  const input = message as { role?: string; content?: unknown } | undefined;
  if (input?.role !== 'user') return;
  const content = input.content;
  return typeof content === 'string' ? content :
    Array.isArray(content) ? content.find(part => part?.type === 'text')?.text : undefined;
}

/** One optional, engine-only prefix. The actual connection is chosen *after*
 * composing memory and reading the driver's current model and resume settings. */
export class DeliveryDeltaTurn {
  private readonly branch: WsAgentBucket['schedulerSession'];
  private readonly scope: DeliveryScope;
  private readonly scopeKey: string;
  private readonly mode: WsAgentBucket['mode'];
  private readonly remote?: ReturnType<typeof currentDeliveryTurn>;
  private baseline?: DeliveryBaseline;
  private digest?: DeliveryDigest;
  private context?: Engine;
  private piInput?: string;
  private remoteSession?: PiSessionHandle;
  private piStart?: number;
  private nativeInputId?: string;
  private nativeText?: string;
  private nativeKey?: string;
  private received = false;
  private settled = false;
  private invalid = false;
  private firstUser = true;

  constructor(private readonly ctx: AppContext, private readonly bucket: WsAgentBucket,
    private readonly workspace: WorkspaceExecutionContext, private readonly turnId: string, private readonly active: boolean,
    private readonly imageCount = 0, private readonly mailIds: readonly string[] = []) {
    this.branch = bucket.schedulerSession;
    this.mode = bucket.mode;
    const origin = currentDeliveryTurn(workspace.workspaceId);
    this.remote = origin?.remote ? origin : undefined;
    this.scope = { workspaceId: workspace.workspaceId, branch: this.branch?.sessionId ?? '', remoteScope: this.remote?.remoteScope };
    this.scopeKey = JSON.stringify([workspace.workspaceId, this.scope.branch, workspace.rootsRevision,
      workspace.sourceRootId, workspace.mappingRevision, bucket.mode, this.scope.remoteScope]);
    if (!active || !this.scope.branch || owners.has(bucket)) baselines.delete(bucket);
    const saved = remoteCheckpoints.get(bucket);
    if (!this.remote || !active || owners.has(bucket) || saved?.scope !== this.scopeKey || saved.branch !== this.branch)
      remoteCheckpoints.delete(bucket);
    owners.set(bucket, this);
  }

  private current(settling = false): boolean {
    if (!this.active || !this.scope.branch || owners.get(this.bucket) !== this ||
        this.bucket.mode !== this.mode || this.bucket.schedulerSession !== this.branch ||
        this.branch?.sessionId !== this.scope.branch || this.bucket.streamingAssistant?.id !== this.turnId ||
        this.bucket.streamingAssistant.aborted) return false;
    try {
      if (this.ctx.config && this.workspace.rootsRevision !== undefined) {
        const ws = this.ctx.config.get().workspaces.find(w => w.id === this.scope.workspaceId);
        if (!ws || (ws.rootsRevision ?? 0) !== this.workspace.rootsRevision) return false;
      }
      if (!this.remote) return !this.bucket.workbenchRemoteAssistantId;
      const r = this.remote;
      return (settling || r.active) && r.turnId === this.turnId && r.schedulerSessionId === this.scope.branch && !!r.userInputId &&
        !!r.userInputDigest && !!r.remoteSignal && !r.remoteSignal.aborted &&
        this.bucket.workbenchRemoteAssistantId === this.turnId &&
        !!r.remoteScope && /^[a-f0-9]{64}$/.test(r.remoteScope) && this.ctx.isRemoteDeliveryAuthorized?.(r.remoteScope) === true;
    } catch { return false; }
  }

  get remoteTurn(): boolean { return !!this.remote; }

  remoteCheckpoint(): SchedulerHarnessCheckpoint | undefined {
    if (!this.remote || !this.current()) return;
    return remoteCheckpoints.get(this.bucket)?.value;
  }

  saveRemoteCheckpoint(value?: SchedulerHarnessCheckpoint): void {
    if (!this.remote || owners.get(this.bucket) !== this) return;
    if (value?.token && value.assistantId === this.turnId && this.current())
      remoteCheckpoints.set(this.bucket, { scope: this.scopeKey, branch: this.branch, value });
    else remoteCheckpoints.delete(this.bucket);
  }

  private project(row: SessionMeta): DeliveryLine | undefined {
    const entry = this.ctx.agentSessions?.entries?.get(row.id);
    return workerDeliveryLine(this.scope, row, {
      approvalId: entry?.activeApproval?.approvalId, questionId: entry?.activeUserQuestion?.questionId
    });
  }

  private collect(selected?: readonly DeliveryLine[]): Map<string, DeliveryLine> {
    const out = new Map<string, DeliveryLine>();
    const put = (line?: DeliveryLine) => { if (line) out.set(line.key, line); };
    const sessions = this.ctx.sessions;
    const baseline = this.baseline!;
    try {
      const ids = selected?.filter(item => item.key.startsWith('session:')).map(item => item.key.slice('session:'.length));
      if (!ids || ids.length) {
        const page = sessions.schedulerDeliveryPage(this.scope.workspaceId, this.scope.branch,
          { remoteScope: this.scope.remoteScope, ...(ids ? { selected: ids } : { after: baseline.after, waiting: baseline.waitingWorkers() }) });
        for (const row of page.rows) put(this.project(row));
        if (!ids) baseline.after = page.after;
      }
    } catch { console.warn('[scheduler] delivery snapshot unavailable'); }
    if (!selected || selected.some(item => item.key.startsWith('queue:'))) {
      try {
        for (const problem of listDelegateProblems(this.scope.workspaceId, this.scope)) put(queueDeliveryLine(this.scope, problem));
      } catch { console.warn('[scheduler] delegate snapshot unavailable'); }
    }
    return out;
  }

  private compose(text: string, usage?: GuiContextUsage, batch?: HostNotificationBatch, additional = 0): string {
    if (!this.current()) return text;
    if (deltaPaused()) {
      // Never reuse a pre-pause baseline. Keep remote checkpoint isolation independent.
      baselines.delete(this.bucket);
      this.baseline = new DeliveryBaseline();
      this.digest = { text: '', entries: [], omitted: 0 };
      return text;
    }
    const last = baselines.get(this.bucket);
    this.baseline = last && last.branch === this.branch && last.scope === this.scopeKey
      ? last.baseline : new DeliveryBaseline();
    if (!sameContext(last?.engine, this.context)) this.baseline.forgetContext();
    const budget = charBudget(usage, text.length + additional + (batch?.content.length ?? 0) + this.imageCount * 1024);
    this.digest = this.baseline.prepare([...this.collect().values()], budget,
      new Set([...this.mailIds, ...(batch?.ids ?? [])]));
    if (!this.digest.text) return text;
    const header = SCHEDULER_BACKGROUND_TURN_NOTICE + '\n\n';
    const offset = this.bucket.streamingAssistant?.schedulerBackground && text.startsWith(header) ? header.length : 0;
    return text.slice(0, offset) + this.digest.text + '\n\n' + text.slice(offset);
  }

  preparePi(session: PiSessionHandle, text: string, batch?: HostNotificationBatch,
    triggerTurn = false, usage?: GuiContextUsage): string {
    if (!this.current() || this.bucket.piSession !== session) return text;
    try {
      const snapshot = piRecallSnapshot(session);
      this.context = snapshot && { pi: session, epoch: snapshot.epoch };
      this.piStart = snapshot?.entries.length;
      if (this.remote) this.remoteSession = session;
      const input = this.compose(text, usage, batch);
      // A shared Pi session persists prompt text. IM deltas are rendered by
      // the transient context hook only and never establish a durable receipt.
      this.piInput = this.remote ? text : triggerTurn ? notificationPrompt(input) : input;
      return this.remote ? text : input;
    } catch { this.invalid = true; return text; }
  }

  remotePiText(text: string): string {
    if (!this.received || this.piInput !== text) return withoutDesktopDelta(text);
    if (!this.remote || this.bucket.piSession !== this.remoteSession ||
        !this.digest?.text || !this.current()) return text;
    return this.digest.text + '\n\n' + text;
  }

  observePi(event: PiAgentEvent): void {
    if (!this.piInput || !this.remote && (!this.context || !('pi' in this.context))) return;
    if (event.type === 'agent_settled') {
      this.settled = !(event as { aborted?: boolean }).aborted;
      return;
    }
    if (event.type !== 'message_end' || !this.firstUser) return;
    const text = userText(event.message);
    if (text === undefined) return;
    this.firstUser = false;
    // Native notification custom_message and the prompt carrying this prefix
    // have separate receipts. A summary or a tool echo cannot consume the prefix.
    this.received = text === this.piInput;
  }

  prepareNative(text: string, key: string, inputId: string, resume?: SchedulerHarnessCheckpoint,
    batch?: HostNotificationBatch, extraChars = 0): string {
    if (!this.current() || this.remote && this.remote.userInputId !== inputId) return text;
    try {
      this.context = nativeIdentity(resume);
      this.nativeInputId = inputId;
      this.nativeKey = key;
      const input = this.compose(text, this.bucket.harnessUsage ?? undefined, batch, extraChars);
      this.nativeText = [batch?.content, input].filter(Boolean).join('\n\n');
      return input;
    } catch { this.invalid = true; return text; }
  }

  observeNative(event: GuiDriverStreamEvent): void {
    if (!this.nativeInputId) return;
    if (event.type === 'compaction') this.invalid = true;
    if (event.type === 'engine-input' && event.identity.userMessageId === this.nativeInputId &&
        event.identity.assistantMessageId === this.turnId) {
      this.received = !!this.nativeText && (event.text === this.nativeText || event.text.startsWith(this.nativeText + '\n\n'));
    }
    if (event.type === 'turn-complete') this.settled = !event.cancelled;
  }

  finish(success: boolean, snapshot?: ReturnType<typeof piRecallSnapshot>): void {
    if (owners.get(this.bucket) !== this) return;
    let confirmed = 0, continuous = false;
    try {
      if (!this.current(true) || !success || !this.baseline || !this.digest) {
        baselines.delete(this.bucket);
        remoteCheckpoints.delete(this.bucket);
        return;
      }
      let engine: Engine | undefined;
      if (!this.invalid && this.settled && this.received && this.nativeInputId) {
        const checkpoint = this.remote ? remoteCheckpoints.get(this.bucket)?.value : this.branch?.getHarnessCheckpoint();
        if (checkpoint?.key === this.nativeKey && checkpoint?.assistantId === this.turnId &&
            !(this.context && 'token' in this.context && this.context.token !== checkpoint.token)) {
          engine = nativeIdentity(checkpoint);
        }
      } else if (!this.remote && !this.invalid && this.settled && this.received && this.piStart !== undefined &&
          this.context && 'pi' in this.context && this.context.pi === this.bucket.piSession) {
        // The SDK emits message_end immediately before appending the message.
        // Only an actual user record from this send can establish continuity.
        snapshot ??= piRecallSnapshot(this.context.pi);
        if (this.context.epoch === snapshot?.epoch && snapshot.entries.slice(this.piStart).some(item => {
          const entry = item as { type?: string; message?: unknown };
          return entry?.type === 'message' && userText(entry.message) === this.piInput;
        })) engine = this.context;
      }
      if (!engine) {
        if (this.remote) remoteCheckpoints.delete(this.bucket);
        this.baseline.forgetContext(this.digest);
      }
      else if (this.digest.entries.length) confirmed = this.baseline.confirm(this.digest, this.collect(this.digest.entries));
      continuous = !!engine;
      baselines.set(this.bucket, { engine, scope: this.scopeKey, baseline: this.baseline, branch: this.branch });
    } catch {
      baselines.delete(this.bucket);
      remoteCheckpoints.delete(this.bucket);
      console.warn('[scheduler] delivery digest confirmation unavailable');
    } finally {
      owners.delete(this.bucket);
      if (this.digest && measuringDelivery()) measureDelivery({ kind: 'delta', remote: !!this.remote,
        shown: this.digest.entries.length, omitted: this.digest.omitted, chars: Array.from(this.digest.text).length,
        confirmed, continuous });
    }
  }
}
