import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkspaceExecutionContext } from '../../shared/workspaceExecutionContext';
import type { PtyDesktopTurn } from '../desktop/ptyDesktopTurns';
import { currentToolInvocation, runOutsideToolInvocation } from '../runtimeKernel/toolInvocation';
import type { DeliveryAuthority } from '../tasks/deliveryAuthority';
import { hasDeliveryTurnScope, requireLiveDeliveryTurn, runOutsideDeliveryTurn } from './orchestrator/deliveryOrigin';
import { withRemoteDeliveryDelta } from './providers/remoteDeliveryDelta';
import { withSchedulerPublication } from './providers/schedulerPublication';
import { runOutsideTurnScope } from './turnScope';

/** Exactly one authenticated caller. A session that caused a wake is never its principal. */
export type Principal = Readonly<
  | { kind: 'scheduler'; workspaceId?: string; schedulerSessionId?: string; remote?: boolean; remoteScope?: string }
  | { kind: 'worker'; sessionId: string; workspaceId?: string }
  | { kind: 'human'; workspaceId?: string }
  | { kind: 'host'; workspaceId?: string }
>;

export interface ExecutionCause {
  readonly kind: 'user' | 'wake' | 'remote' | 'headless' | 'gui' | 'pty' | 'extension' | 'workflow' | 'cli' | 'queue' | 'ipc';
  readonly id?: string;
}

interface ExecutionOptions {
  workspaceId?: string;
  turnId?: string;
  cause?: ExecutionCause;
  signal?: AbortSignal;
  assertCurrent?(): void;
}

export interface ExecutionContext {
  readonly principal: Principal;
  readonly turnId?: string;
  readonly cause?: ExecutionCause;
  readonly signal?: AbortSignal;
  readonly deliveryAuthority?: DeliveryAuthority;
  assertCurrent(): void;
}

export interface GuiExecutionTurn {
  sessionId: string; turnId: string; isCurrent(): boolean;
  desktopTurnId?: string; isDesktopCurrent?(): boolean;
  deliveryAuthority?: DeliveryAuthority;
}

export interface SchedulerDesktopExecutionTurn {
  sessionId: string;
  desktopTurnId: string;
  isDesktopCurrent(): boolean;
}

interface Frame {
  /** Workspace for preparation before a tool is authorized. Grants no role. */
  workspaceId?: string;
  execution?: ExecutionContext;
  gui?: Readonly<GuiExecutionTurn>;
  pty?: Readonly<PtyDesktopTurn>;
  schedulerSource?: () => SchedulerDesktopExecutionTurn | undefined;
  desktop?: { turn?: Readonly<SchedulerDesktopExecutionTurn> };
  extension?: { context: WorkspaceExecutionContext; actor: string };
}

const scope = new AsyncLocalStorage<Readonly<Frame>>();
const host = Object.freeze({ kind: 'host' as const });

function enter<T>(frame: Frame, run: () => T): T {
  return scope.run(Object.freeze(frame), run);
}

/** Issue a non-transferable grant for one invocation, including its awaited sub-operations. */
function execute<T>(frame: Frame, principal: Principal, options: ExecutionOptions,
  run: (execution: ExecutionContext) => T, deliveryAuthority?: DeliveryAuthority): T {
  let active = true;
  const { signal, turnId, cause, assertCurrent } = options;
  const execution: ExecutionContext = Object.freeze({
    principal: Object.freeze(principal), signal, turnId, deliveryAuthority,
    cause: cause && Object.freeze({ ...cause }),
    assertCurrent() {
      if (!active) throw new Error('The originating tool execution has ended.');
      try {
        signal?.throwIfAborted();
        assertCurrent?.();
      } catch (error) {
        active = false;
        throw error;
      }
    }
  });
  const close = () => { active = false; };
  try {
    execution.assertCurrent();
    const result = enter({ ...frame, execution }, () => run(execution));
    if (result instanceof Promise) return result.finally(close) as T;
    close();
    return result;
  } catch (error) {
    close();
    throw error;
  }
}

/** Check object identity as well as liveness. A copied or deserialized context is not a grant. */
export function assertExecutionContext(execution: ExecutionContext): void {
  if (!execution || scope.getStore()?.execution !== execution) throw new Error('A live, bound tool execution context is required.');
  execution.assertCurrent();
}

export function currentExecution(): ExecutionContext | undefined {
  const execution = scope.getStore()?.execution;
  execution?.assertCurrent();
  return execution;
}

export function currentPrincipal(): Principal {
  const frame = scope.getStore();
  return currentExecution()?.principal ?? (frame?.workspaceId ? { ...host, workspaceId: frame.workspaceId } : host);
}

export function runAsAgentWorkspace<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const frame = scope.getStore();
  if (frame?.execution?.principal.workspaceId && frame.execution.principal.workspaceId !== workspaceId) {
    throw new Error('Cannot change the workspace of an authenticated caller.');
  }
  return enter({ ...frame, workspaceId }, fn);
}

export function currentAgentWorkspaceId(): string | undefined {
  return currentPrincipal().workspaceId;
}

type SchedulerOrigin = Pick<Extract<Principal, { kind: 'scheduler' }>, 'schedulerSessionId' | 'remote' | 'remoteScope'>;

export function runAsSchedulerTool<T>(fn: (execution: ExecutionContext) => T,
  options: ExecutionOptions & { origin?: SchedulerOrigin } = {}): T {
  // A nested helper cannot promote a Worker. Only a host-owned new turn can change the recipient.
  const existing = currentExecution();
  if (existing) return fn(existing);
  const frame = scope.getStore();
  const workspaceId = options.workspaceId ?? frame?.workspaceId;
  const turn = workspaceId ? requireLiveDeliveryTurn(workspaceId) : undefined;
  const origin = turn ?? options.origin;
  const principal: Principal = { kind: 'scheduler', workspaceId, schedulerSessionId: origin?.schedulerSessionId,
    remote: origin?.remote, remoteScope: origin?.remoteScope };
  return execute({ ...frame, pty: undefined }, principal, {
    ...options, turnId: turn?.turnId ?? options.turnId, cause: turn?.cause ?? options.cause,
    assertCurrent() {
      turn?.assertCurrent();
      options.assertCurrent?.();
    }
  }, fn);
}

/** Branch and pairing come only from the live turn or the host's verified queue record.
 * A ToolInvocation identifies a call for tracing and deduplication, never for authorization. */
export function schedulerOrigin(workspaceId: string) {
  const principal = currentPrincipal();
  if (principal.kind !== 'scheduler' || principal.workspaceId && workspaceId !== principal.workspaceId) return;
  return principal;
}

export function assertCurrentMutation(): void {
  currentExecution()?.deliveryAuthority?.assertCurrent();
}

export function isSchedulerInvocation(): boolean {
  return currentPrincipal().kind === 'scheduler';
}

export function runAsSchedulerJob<T>(workspaceId: string, cause: ExecutionCause,
  fn: (execution: ExecutionContext) => Promise<T>, signal?: AbortSignal): Promise<T> {
  return runOutsideAgentScope(() => runAsSchedulerTool(fn, { workspaceId, cause, signal }));
}

export function runAsHostTool<T>(options: ExecutionOptions, fn: (execution: ExecutionContext) => Promise<T>): Promise<T> {
  if (currentExecution()) throw new Error('Host tool calls require an independent host boundary.');
  return execute({}, { kind: 'host', workspaceId: options.workspaceId }, options, fn);
}

export function runAsHuman<T>(fn: (execution: ExecutionContext) => Promise<T>): Promise<T> {
  if (currentExecution()) throw new Error('Human review requires an independent IPC request.');
  return runOutsideAgentScope(() => execute({}, { kind: 'human' }, { cause: { kind: 'ipc' } }, fn));
}

export function runAsWorkerTool<T>(options: ExecutionOptions & { sessionId: string; deliveryAuthority?: DeliveryAuthority },
  fn: (execution: ExecutionContext) => Promise<T>): Promise<T> {
  const { sessionId } = options;
  if (!sessionId) throw new Error('A Worker session is required.');
  const parent = currentExecution();
  // Even a synchronous scheduler → Worker handoff cannot lend the sender's prompt evidence.
  if (hasDeliveryTurnScope() || (parent && parent.principal.kind !== 'worker')) {
    return runOutsideAgentScope(() => runAsWorkerTool(options, fn));
  }
  const frame = scope.getStore();
  const gui = frame?.gui, pty = frame?.pty;
  if (gui && gui.sessionId !== sessionId || pty && pty.sessionId !== sessionId) throw new Error('Worker transport identity changed.');
  if (parent?.principal.kind === 'worker' && parent.principal.sessionId !== sessionId) {
    throw new Error('Cannot switch Worker identity within a tool invocation.');
  }
  if (parent?.principal.kind === 'worker' && options.workspaceId && parent.principal.workspaceId !== options.workspaceId) {
    throw new Error('Cannot switch Worker workspace within a tool invocation.');
  }
  const workspaceId = options.workspaceId ?? parent?.principal.workspaceId ?? frame?.workspaceId;
  const run = () => execute({ gui, pty }, { kind: 'worker', sessionId, workspaceId }, {
    ...options, turnId: gui?.turnId ?? options.turnId ?? parent?.turnId,
    assertCurrent() {
      if (gui && !gui.isCurrent()) throw new Error('The originating Worker turn has closed.');
      parent?.assertCurrent();
      options.assertCurrent?.();
    }
  }, fn, options.deliveryAuthority ?? gui?.deliveryAuthority ?? parent?.deliveryAuthority);
  const invocation = currentToolInvocation();
  return invocation && invocation.sessionId !== sessionId ? runOutsideToolInvocation(run) : run();
}

export function runAsAgentSession<T>(sessionId: string, fn: () => Promise<T>, deliveryAuthority?: DeliveryAuthority): Promise<T> {
  return runAsWorkerTool({ sessionId, deliveryAuthority }, fn);
}

export function currentAgentSessionId(): string | undefined {
  const principal = currentPrincipal();
  return principal.kind === 'worker' ? principal.sessionId : undefined;
}

export function currentWorkerAuthority(): DeliveryAuthority | undefined {
  const execution = currentExecution();
  return execution ? execution.deliveryAuthority : scope.getStore()?.gui?.deliveryAuthority;
}

/** GUI is a transport also used by external schedulers. The receiving adapter binds the role. */
export function runAsGuiExecutionTurn<T>(turn: GuiExecutionTurn, fn: () => Promise<T>): Promise<T> {
  return enter({ ...scope.getStore(), gui: Object.freeze({ ...turn }) }, fn);
}

export function currentGuiExecutionTurn(): Readonly<GuiExecutionTurn> | undefined {
  return scope.getStore()?.gui;
}

export function runAsPtyDesktopTurn<T>(turn: PtyDesktopTurn, fn: () => Promise<T>): Promise<T> {
  return enter({ ...scope.getStore(), pty: Object.freeze({ ...turn }) }, fn);
}

export function currentPtyDesktopTurn(): Readonly<PtyDesktopTurn> | undefined {
  return scope.getStore()?.pty;
}

export function runWithSchedulerDesktopTurnSource<T>(source: () => SchedulerDesktopExecutionTurn | undefined, fn: () => Promise<T>): Promise<T> {
  return enter({ ...scope.getStore(), schedulerSource: source }, fn);
}

export function runAsCapturedSchedulerDesktopTurn<T>(fn: () => Promise<T>): Promise<T> {
  const frame = scope.getStore();
  // Preserve even a missing grant. A later steer cannot upgrade a nested call.
  if (frame?.desktop) return fn();
  const turn = frame?.schedulerSource?.();
  return enter({ ...frame, desktop: { turn: turn && Object.freeze({ ...turn }) } }, fn);
}

export function currentSchedulerDesktopExecutionTurn(): Readonly<SchedulerDesktopExecutionTurn> | undefined {
  return scope.getStore()?.desktop?.turn;
}

export function runAsExtensionSchedulerCaller<T>(context: WorkspaceExecutionContext, actor: string, fn: () => T): T {
  if (!actor || actor.length > 500 || actor.includes('\0')) throw new Error('Invalid scheduler extension identity');
  return enter({ ...scope.getStore(), extension: { context, actor } }, fn);
}

export function currentSchedulerExtensionCaller() {
  if (isSchedulerInvocation()) return scope.getStore()?.extension;
  return undefined;
}

/** A transport callback may be invoked synchronously from a sending Worker or
 * scheduler. Keep same-turn projection metadata, never the sender's grant. */
export function runInGuiTransport<T>(turn: GuiExecutionTurn | undefined, run: () => Promise<T>): Promise<T> {
  const frame = scope.getStore();
  const invocation = currentToolInvocation();
  const incoming = () => enter({ gui: turn && Object.freeze({ ...turn }) }, run);
  if (hasDeliveryTurnScope() || frame?.execution || frame?.schedulerSource || frame?.desktop || frame?.pty ||
      frame?.gui && (frame.gui.sessionId !== turn?.sessionId || frame.gui.turnId !== turn.turnId) ||
      invocation && (invocation.sessionId !== turn?.sessionId || invocation.turnId !== turn.turnId)) {
    return runOutsideAgentScope(incoming);
  }
  return incoming();
}

/** New independent work cannot use any identity or user evidence from its producer. */
export function runOutsideAgentScope<T>(fn: () => T): T {
  return scope.exit(() => runOutsideToolInvocation(() => runOutsideDeliveryTurn(() =>
    runOutsideTurnScope(() => withSchedulerPublication(undefined, () => withRemoteDeliveryDelta(undefined, fn))))));
}
