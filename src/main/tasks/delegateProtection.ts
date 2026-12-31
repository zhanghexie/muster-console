import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../context';
import type { SessionMeta } from '../../shared/types';
import { versionedDelivery } from '../../shared/workerDelivery';
import type { DelegateTaskInput } from './delegate';
import type { DelegatePrincipal } from './delegateIdentity';
import { delegateFingerprint } from './delegateIdentity';
import { controlRootFor, requireSourceRoot, requireWorkspace, sourcePathKey } from '../workspacePaths';
import { assertWorktreeSelectionSources } from '../git/worktreeSelectionSources';
import { taskWorktreeOwnership } from '../git/worktreeTaskOperation';
import { existingHandoverDirectory } from '../handover/paths';
import { resolveSchedulerSessionId } from '../runtimeKernel/schedulerSession';

/** A queued request cannot carry the originating turn's transient grants. */
export interface DelegateLaunchControl {
  readonly sessionId: string;
  assertCurrent(): void;
  creating(): void;
  registered(session: SessionMeta): void;
  submitting(kind: 'gui' | 'pty'): void;
  delivered(): void;
}

export class DelegateBindingError extends Error {
  readonly name = 'DelegateBindingError';
  constructor() { super('Queued delegation source, role, authority or launch profile changed. Inspect the original request and submit it again.'); }
}

/** Only the host can reconfirm the original IM or phone pairing. Scope identifiers are digest-only. */
export function authorizedDelegateOrigin(ctx: AppContext, principal: DelegatePrincipal): boolean {
  if (!principal.remote) return true;
  try {
    return !!principal.remoteScope && /^[a-f0-9]{64}$/.test(principal.remoteScope) &&
      ctx.isRemoteDeliveryAuthorized?.(principal.remoteScope) === true;
  } catch { return false; }
}

function directoryIdentity(directory: string): string[] {
  const stat = fs.statSync(directory, { bigint: true });
  if (!stat.isDirectory()) throw new DelegateBindingError();
  return [sourcePathKey(directory), stat.dev.toString(), stat.ino.toString()];
}

function handoverIdentity(userData: string, id: string): string[] {
  const directory = existingHandoverDirectory(userData, id);
  if (!directory) throw new DelegateBindingError();
  const file = fs.lstatSync(path.join(directory, 'history.md'), { bigint: true });
  return [...directoryIdentity(directory), file.dev.toString(), file.ino.toString(), file.size.toString(), file.mtimeNs.toString()];
}

/** Compare the registered resource itself, including physical checkout ownership and the chosen candidate. */
export function delegateRegistration(session: SessionMeta): string {
  const directories = new Set(session.worktreeGroups?.groups.map(group => group.path));
  if (session.worktreePath) directories.add(session.worktreePath);
  if (session.cwd) directories.add(session.cwd);
  const attempt = session.workerRouting?.attempts.at(-1);
  return delegateFingerprint({
    id: session.id, created: session.createdAt, ownership: JSON.parse(taskWorktreeOwnership(session)), physical: [...directories].map(directoryIdentity),
    device: session.deviceExecution,
    parent: session.parentSessionId, character: session.subagentCharacterId, runtime: session.runtime, cli: session.cliLaunchOptions,
    configured: session.configurePermissions, model: session.modelOverride, params: session.modelParameters, thinking: session.thinkingLevel,
    mode: session.guiMode, native: session.nativeConfig, preset: session.piModeId, route: session.workerRouting?.plan,
    attempt: attempt && [attempt.attempt, attempt.config], requirements: session.workerDelivery?.requirementsRef
  });
}

/** Label/order changes are harmless. A replaced source, moved checkout or new permission profile is not. */
export function delegateBinding(ctx: AppContext, userData: string, input: DelegateTaskInput, principal: DelegatePrincipal): string {
  try {
    const config = ctx.config.get();
    const workspace = requireWorkspace(config, input.workspaceId);
    const root = requireSourceRoot(workspace, input.capturedSource!.rootId);
    const captured = input.capturedSource!;
    if (!authorizedDelegateOrigin(ctx, principal)) throw new DelegateBindingError();
    if (captured.physicalPath !== sourcePathKey(root.path) || input.rootId !== root.id) throw new DelegateBindingError();
    if (principal.schedulerSessionId && principal.schedulerSessionId !== resolveSchedulerSessionId(userData, workspace.id)) {
      throw new DelegateBindingError();
    }
    if ((input.parentSessionId && input.parentSessionId !== principal.callerSessionId) ||
        (input.routingCallerSessionId && input.routingCallerSessionId !== principal.callerSessionId)) throw new DelegateBindingError();
    const caller = principal.callerSessionId ? ctx.sessions.peek?.(principal.callerSessionId) ?? ctx.sessions.get(principal.callerSessionId) : undefined;
    if (principal.callerSessionId && (!caller || caller.archived || caller.workspaceId !== workspace.id ||
       (caller.expertFriend && caller.expertFriend.state !== 'active'))) throw new DelegateBindingError();
    // Re-check the instruction even across restarts. Evidence revisions and
    // deliveryRef change during normal work and do not replace the instruction.
    const delivery = versionedDelivery(caller);
    const grant = delivery && (delivery.requirementsRef || delivery.origin.remote) ? delivery : undefined;
    if (grant && (grant.operation?.kind === 'amend' || !authorizedDelegateOrigin(ctx, {
      owner: 'worker', remote: grant.origin.remote, remoteScope: grant.origin.remoteScope
    }))) throw new DelegateBindingError();
    const directories = new Set([controlRootFor(workspace), root.path, captured.cwd]);
    if (input.isolationGroups) {
      assertWorktreeSelectionSources(config, workspace.id, input.isolationGroups, input.capturedIsolationSources!);
      for (const selection of input.isolationGroups) {
        const member = requireSourceRoot(workspace, selection.rootId);
        directories.add(member.path);
        directories.add(path.join(member.path, selection.relativePath));
      }
    }
    const plan = input.capturedRoute;
    const runtimes = plan ? plan.candidates.map(item => item.config.runtimeId) :
      [input.runtime ?? (caller && input.parentSessionId && caller.runtime && ctx.sessions.isChatRuntime(caller.runtime)
        ? caller.runtime : config.defaultRuntime && ctx.sessions.isChatRuntime(config.defaultRuntime) ? config.defaultRuntime : 'pi')];
    const model = input.model ?? (input.parentSessionId ? caller?.modelOverride : undefined);
    const defaultPi = !plan && !model && runtimes.includes('pi');
    const providers = new Set(plan ? plan.candidates.map(candidate => candidate.config.model?.providerId)
      : [model?.providerId ?? (defaultPi ? config.llm?.activeProviderId : undefined)]);
    const livePolicy = caller?.configurePermissions && caller.runtime && ctx.sessions.isChatRuntime(caller.runtime)
      ? ctx.agentSessions?.getPolicyState?.(caller.id) : undefined;
    // Store the digest only. Credentials and environment strings never enter the queue payload.
    return delegateFingerprint({
      directories: [...directories].map(directoryIdentity), principal, isolation: input.isolate ? config.worktreeStorageRoot : undefined,
      handover: input.reservedSessionId ? handoverIdentity(userData, input.reservedSessionId) : undefined,
      caller: caller && { grant: grant && [grant.assignmentId, grant.round, grant.requirementsRef, grant.origin.inputId,
        grant.origin.schedulerSessionId, grant.origin.remoteScope, grant.review === 'passed' || grant.review === 'stopped'],
        id: caller.id, createdAt: caller.createdAt, parent: caller.parentSessionId, source: caller.sourceRoot, runtime: caller.runtime,
        mode: caller.guiMode, native: caller.nativeConfig, piMode: caller.piModeId, model: caller.modelOverride, params: caller.modelParameters,
        thinking: caller.thinkingLevel, cli: caller.cliLaunchOptions, configured: caller.configurePermissions,
        liveMode: livePolicy?.mode ?? caller.guiMode, planExecuting: livePolicy?.planExecuting === true },
      runtimes: [...new Set(runtimes)].map(runtime => [runtime, config.runtimeOverrides?.[runtime as keyof typeof config.runtimeOverrides]]),
      defaultModel: defaultPi ? [config.llm?.activeProviderId, config.llm?.activeModelId ?? config.openai?.model, config.openai?.baseUrl] : undefined,
      providers: config.llm?.providers?.filter(provider => providers.has(provider.id)).map(provider =>
        [provider.id, provider.baseUrl, provider.api, provider.enabled]),
      routing: plan?.routingVersion && [config.workerRoutingDefault?.revision, config.workerRoutingWorkspaceRevisions?.[workspace.id]],
      rules: config.agentRules
    });
  } catch { throw new DelegateBindingError(); }
}

/** Reuse the desktop's normal extension trust check without persisting an extension token. */
export async function revalidateDelegateExtension(ctx: AppContext, input: DelegateTaskInput): Promise<void> {
  const meta = input.extensionMeta;
  if (!meta?.extensionTask) return;
  const scope = meta.extensionScope;
  if (!ctx.extensionSystem || !input.rootId || !input.workspaceId || (scope !== 'project' && scope !== 'global')) {
    throw new DelegateBindingError();
  }
  const checked = await ctx.extensionSystem.extensionHost.taskLaunchMeta({
    scope, extensionId: meta.extensionTask, fingerprint: meta.extensionFingerprint, surfaceId: meta.extensionSurface,
    workspaceId: input.workspaceId, rootId: input.rootId, sourceRootId: meta.extensionSourceRoot, skillNames: []
  }, input.workspaceId, input.rootId, input.runtime);
  if (delegateFingerprint(meta) !== delegateFingerprint(checked)) throw new DelegateBindingError();
}
