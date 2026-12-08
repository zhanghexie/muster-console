import { app } from 'electron';
import type { HarnessPickerIdentity, HarnessPickerModelIdentity, SetModelConfigurationResult } from '../../../shared/harnessPicker';
import type { ModelParameterValues } from '../../../shared/modelParameters';
import { t } from '../../../shared/i18n';
import { ModeController } from '../../agent/providers/modeExtension';
import { assertTaskWorktreeOperationIdle } from '../../git/worktreeTaskOperation';
import { prepareGuiHarnessHandoff } from '../../handover/documents';
import { deleteSessionHandover } from '../../handover/paths';
import { MESSAGING_SESSION_OWNER } from '../../messaging/sessionAuthority';
import { assertGuiSessionAvailable } from '../sessionAvailability';
import { getDriver, log, persistEntry, push } from './base';
import { initialGuiWorkerMode, type HostCore } from './internal';
import { materializeForExecution, open } from './lifecycle';
import { retireConnection, retirementBarrier } from './retirement';

/** Retire only the native runtime. The desktop chat and its worktree keep their identity. */
export async function switchGuiHarness(host: HostCore, sessionId: string, harness: HarnessPickerIdentity,
  model: HarnessPickerModelIdentity | null, parameters: ModelParameterValues, assertCatalogCurrent: () => void): Promise<SetModelConfigurationResult> {
  const session = host.ctx.sessions.peek(sessionId);
  assertGuiSessionAvailable(session);
  if (!host.ctx.sessions.isChatRuntime(session.runtime) || !host.ctx.sessions.isChatRuntime(harness.runtimeId) ||
      !getDriver(host, harness.runtimeId) || session.meta?.[MESSAGING_SESSION_OWNER]) throw new Error(t('会话不可用'));
  const assertSourceCurrent = () => {
    const current = host.ctx.sessions.get(sessionId);
    assertGuiSessionAvailable(current);
    if (current.eventWriteFault) throw new Error(t('请先处理会话的存储错误。'));
    if (host.ctx.sessions.peek(sessionId) !== session) throw new Error(t('会话、模型或目录来源已变化，请重新选择。'));
    assertTaskWorktreeOperationIdle(host.ctx.config, sessionId);
    assertCatalogCurrent();
    return current;
  };
  let source = assertSourceCurrent();
  if (!host.entries.has(sessionId)) {
    await retirementBarrier(host, sessionId);
    source = assertSourceCurrent();
  }
  // A restored view can read history before the host has registered the chat.
  open(host, source);
  const entry = materializeForExecution(host, sessionId);
  const owner = Symbol('harness switch');
  const assertIdle = (): void => {
    if (host.entries.get(sessionId) !== entry || entry.closed || entry.busy || entry.clearing || entry.forking || entry.connecting ||
        entry.pendingSends || entry.nativeDeliveryInFlight || entry.activeApproval || entry.activeUserQuestion || entry.assignmentDelivery ||
        entry.abortPreparing || entry.setupStop || entry.turnRetryTimer || entry.compactOperation ||
        entry.activeWorkerHostTools || entry.openWorkerNativeTools?.size || entry.nativeConfigPending || entry.permissionStrategySwitch ||
        (entry.workerSwitch && entry.workerSwitch !== owner)) {
      throw new Error(t('会话正在执行其他操作，请稍后再试'));
    }
    const route = session.workerRouting;
    if (entry.forkPendingError || entry.forkDeliveryState || entry.forkSeed || entry.forkTranscriptSource || entry.forkGuardInFlight || entry.forkSettlement ||
        entry.mode === 'plan' || entry.planExecuting || entry.planApprovedFeedback ||
        (entry.planMessageId && entry.messages.some(message => message.id === entry.planMessageId && message.plan?.status === 'pending')) ||
        route?.attempts.at(-1)?.crossHarness ||
        (route && route.phase !== 'idle' && route.phase !== 'completed')) {
      throw new Error(t('请先结算当前计划或交接，再切换 Harness'));
    }
  };
  const settingsIdentity = () => JSON.stringify([session.configurePermissions, session.nativeConfig, session.guiMode, session.workerRouting]);
  const oldIdentity = settingsIdentity();
  assertIdle();
  const assertCurrent = (): void => {
    assertSourceCurrent();
    assertIdle();
    if (entry.workerSwitch !== owner || oldIdentity !== settingsIdentity()) {
      throw new Error(t('准备交接期间源会话已变化，请重试'));
    }
  };
  const previousHandoff = session.guiHarnessHandoff;
  const userData = app.getPath('userData');
  let handoff: typeof previousHandoff;
  let committed = false;
  entry.workerSwitch = owner;
  try {
    handoff = await prepareGuiHarnessHandoff(userData, session, structuredClone(entry.messages));
    assertCurrent();
    retireConnection(host, entry);
    await retirementBarrier(host, sessionId);
    assertCurrent();
    await host.ctx.sessions.commitGuiHarnessSwitch(sessionId, {
      runtime: harness.runtimeId, piModeId: harness.acpPresetId, modelOverride: model ?? undefined, modelParameters: parameters,
      guiMode: harness.runtimeId === 'pi' && session.configurePermissions === true ? 'ask' : undefined,
      guiHarnessHandoff: handoff
    }, assertCurrent, current => {
      committed = true;
      entry.runtimeId = harness.runtimeId;
      entry.mode = initialGuiWorkerMode(current);
      entry.modeController = new ModeController(entry.mode === 'ask' ? 'ask' : 'default');
      entry.planAllowedPrompts = [];
      entry.planApprovedFeedback = null;
      entry.planMessageId = null;
      entry.forkResumeGuard = false;
      entry.forkGuardToken = undefined;
      entry.connectionModelKey = null;
      entry.connectionContextKey = undefined;
      entry.connectionAdmissionModel = undefined;
      entry.toolset = null;
      entry.nativeConfigIdentity = undefined;
      entry.nativeConfig = undefined;
      entry.turnModelParameters = undefined;
      entry.thinkingLevel = null;
      entry.slashCommands = [];
      entry.engineMode = null;
      entry.execution = undefined;
      entry.lastUsage = null;
      entry.pendingUsageModelKey = undefined;
      entry.skipUsagePersistUntilTurn = false;
      entry.pendingHostIntro = undefined;
      entry.hostIntroDelivery = undefined;
      entry.workerRouteHandoff = undefined;
    });
    try {
      persistEntry(host, entry, []);
      push(host, { kind: 'context', sessionId, usage: null });
    } catch (error) {
      log(host, entry, 'warn', `Harness switch notification failed: ${String(error)}`);
    }
    return { ok: true, applied: 'immediate' };
  } finally {
    if (entry.workerSwitch === owner) entry.workerSwitch = undefined;
    const obsolete = committed ? previousHandoff : handoff;
    if (obsolete?.hasHistory) void deleteSessionHandover(userData, obsolete.id).catch(error =>
      log(host, entry, 'warn', `Harness handoff cleanup failed: ${String(error)}`));
  }
}
