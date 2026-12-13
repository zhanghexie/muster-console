import { t } from '../../shared/i18n';
import { CORE_DISPATCH_HARNESS, sameHarness } from '../../shared/harnessPicker';
import { dispatchHarness, schedulerDriverIdentity } from '../agent/orchestrator/harnessIdentity';
import { preflightRuntime } from '../runtime/preflight';
import { createHmac, randomBytes } from 'node:crypto';
import { app } from 'electron';
import type { HarnessPickerAvailability, HarnessPickerCatalog, HarnessPickerIdentity, HarnessPickerModelIdentity, HarnessPickerRequest, SetModelConfigurationInput, SetModelConfigurationResult } from '../../shared/harnessPicker';
import { cliCapabilities, cliReasoningLevels } from '../../shared/cliLaunchOptions';
import { getChatCapabilities } from '../../shared/agentRuntimeCapabilities';
import { hasConfiguredModelParameterDefault, normalizeModelParameterValues, resolveModelParameters, type ModelParameterState, type ModelParameterValues } from '../../shared/modelParameters';
import type { SessionMeta } from '../../shared/types';
import type { AppContext } from '../context';
import { resolveLlmConfig } from '../config';
import { readRuntimeAvailability } from '../runtime/availability';
import { getConfiguredCoreReasoning, getPiProviderReasoningTarget, primePiCatalogSnapshot } from '../agent/piConfigSync';
import { discoverProviderReasoningEffort } from '../agent/providerReasoningDiscovery';
import type { SessionTarget } from '../sessions/targets';
import { listWorkerHarnesses, optionObject, optionText, readTargetConfig, readWorkerNativeCatalog, workerCatalogEnvironment, workerCatalogRevision } from '../tasks/workerRoutingCatalog';
import { defaultAcpAgentId, getAcpPresets } from './drivers/acp/agents';
import { assertModelCatalogSourceCurrent, modelCatalogDirectory, modelCatalogScope, resolveLaunchModelSource, resolveSessionModelSource } from './harnessCatalogSource';
import { assertGuiSessionAvailable } from './sessionAvailability';
import { pickerModelRows } from '../../shared/harnessModelPresentation';

type NativeCatalog = Awaited<ReturnType<typeof readWorkerNativeCatalog>>;
class PickerCatalogRevisionChanged extends Error {}
const stampKey = randomBytes(32);
const stamp = (parts: unknown): string => createHmac('sha256', stampKey).update(JSON.stringify(parts)).digest('base64url');
const identity = (model?: HarnessPickerModelIdentity | null): HarnessPickerModelIdentity | null => model ? { providerId: model.providerId, modelId: model.modelId } : null;
const sameModel = (a?: HarnessPickerModelIdentity | null, b?: HarnessPickerModelIdentity | null) => (a?.providerId ?? '') === (b?.providerId ?? '') && (a?.modelId ?? '') === (b?.modelId ?? '');
const sessionCommitStamp = (expected: string, harness: HarnessPickerIdentity, changingHarness: boolean, environment: string, revision: number) =>
  stamp(changingHarness ? [expected, harness, environment, revision] : [expected, environment, revision]);

function parseModel(value: unknown): HarnessPickerModelIdentity | null {
  if (value === null) return null;
  if (!optionObject(value) || Object.keys(value).length !== 2 || !optionText(value.providerId, 512) || !optionText(value.modelId, 2048)) throw new Error(t('模型身份无效。'));
  return { providerId: value.providerId, modelId: value.modelId };
}

export function parsePickerParameters(value: unknown): ModelParameterValues {
  if (!optionObject(value) || Object.keys(value).length > 32) throw new Error(t('模型参数无效。'));
  const normalized = normalizeModelParameterValues(value);
  if (Object.keys(normalized).length !== Object.keys(value).length) throw new Error(t('模型参数无效。'));
  return normalized;
}

export async function listHarnessPickerChoices(ctx: AppContext): Promise<HarnessPickerAvailability> {
  const availability = await readRuntimeAvailability(ctx);
  const runtimes = new Set(availability.runtimes.map(runtime => runtime.id));
  const acpAgents = new Set(availability.acpAgents.map(agent => agent.id));
  const choices = listWorkerHarnesses(ctx).flatMap(({ name: label, enabled, ...harness }) => {
    const check = harness.acpPresetId ? availability.acpPreflights?.[harness.acpPresetId] : availability.runtimePreflights?.[harness.runtimeId];
    const available = enabled && runtimes.has(harness.runtimeId) && (!harness.acpPresetId || acpAgents.has(harness.acpPresetId));
    const foundCli = harness.surface === 'cli' && availability.cliPrograms?.[harness.runtimeId]?.status === 'found';
    const installed = available || harness.runtimeId === 'pi' || check?.status === 'available' || check?.status === 'not_configured' || !!check?.executable || foundCli;
    if (!installed || check?.status === 'not_installed') return [];
    const status = available ? 'available' : !enabled ? 'disabled' : check?.status ?? 'unknown';
    const warning = check?.problems.map(problem => problem.message).join('；');
    return [{ ...harness, label, available, status, ...(warning ? { warning } : {}) }] as HarnessPickerAvailability['choices'];
  });
  return { choices, checkedAt: availability.checkedAt };
}

function sessionPickerIdentity(ctx: AppContext, session: SessionMeta): HarnessPickerIdentity {
  const runtimeId = session.runtime;
  if (!runtimeId || session.launchKind === 'shell' || !ctx.sessions.isChatRuntime(runtimeId) || !ctx.agentSessions?.getDriver(runtimeId)) {
    throw new Error(t('会话不存在或不支持模型选择。'));
  }
  const acpPresetId = runtimeId === 'acp' ? defaultAcpAgentId(session.piModeId, getAcpPresets(app.getPath('userData'))) : undefined;
  const match = listWorkerHarnesses(ctx).find(choice => choice.surface === 'gui' && choice.runtimeId === runtimeId && choice.acpPresetId === acpPresetId);
  if (!match) throw new Error(t('会话 Harness 已停用或配置已变化。'));
  return { harnessId: match.harnessId, runtimeId, surface: 'gui', ...(acpPresetId ? { acpPresetId } : {}) };
}

function currentSessionStamp(ctx: AppContext, session: SessionMeta, source: SessionTarget, physicalCwd: string): string {
  const cfg = ctx.config.get();
  const driver = ctx.agentSessions?.getDriver(session.runtime ?? '');
  const harness = sessionPickerIdentity(ctx, session);
  return stamp([sessionSelectionState(session), harness, modelCatalogScope(source), physicalCwd, source.sourceKey, source.controlKey,
    driver?.connectionVersion, cfg.llm, cfg.modelParameterProfiles, ctx.agentSessions?.modelAdmission?.selections.read()]);
}

function sessionSelectionState(session: SessionMeta | undefined): string {
  return JSON.stringify(session && [session.id, session.archived, session.runtime, session.piModeId, session.workspaceId, session.cwd,
    session.sourceRoot, session.worktreeGroups, session.modelOverride, session.modelParameters, session.thinkingLevel, session.guiHarnessHandoff?.id]);
}

async function pickerSession(ctx: AppContext, sessionId: string) {
  const session = ctx.sessions.get(sessionId);
  assertGuiSessionAvailable(session);
  const before = sessionSelectionState(session);
  const harness = sessionPickerIdentity(ctx, session);
  const source = await resolveSessionModelSource(ctx.config.get(), session);
  const resolvedSession = ctx.sessions.get(sessionId);
  assertGuiSessionAvailable(resolvedSession);
  if (before !== sessionSelectionState(resolvedSession)) throw new Error(t('会话配置已变化，请重新读取。'));
  const physicalCwd = modelCatalogDirectory(source.sourceRoot.cwd);
  const expected = currentSessionStamp(ctx, session, source, physicalCwd);
  const assertCurrent = (): void => {
    const current = ctx.sessions.get(sessionId);
    assertGuiSessionAvailable(current);
    assertModelCatalogSourceCurrent(ctx.config.get(), source, physicalCwd);
    if (currentSessionStamp(ctx, current, source, physicalCwd) !== expected) throw new Error(t('会话、模型或目录来源已变化，请重新选择。'));
  };
  return { harness, source, session, expected, assertCurrent };
}

function modelRows(native: NativeCatalog) {
  return pickerModelRows(native.items.map(row => ({ providerId: row.providerId, modelId: row.modelId, label: row.name,
    ...(row.providerLabel ? { group: { id: row.providerId, label: row.providerLabel } } : row.group ? { group: row.group } : {}),
    ...(row.nativeModelId ? { nativeLaunchModel: row.nativeModelId } : {}) })));
}

async function pickerParameters(ctx: AppContext, harness: HarnessPickerIdentity, source: SessionTarget, native: NativeCatalog,
  model: HarnessPickerModelIdentity | null, session?: SessionMeta) {
  const selected = model ?? native.defaultRow ?? null;
  const row = selected && native.items.find(item => sameModel(item, selected));
  if (model && !row) throw new Error(t('所选模型已隐藏或不在当前目录中，请重新选择。'));
  if (harness.surface === 'cli' && harness.runtimeId !== 'kimi-cli') {
    const caps = cliCapabilities(harness.runtimeId, ctx.runtimes.get(harness.runtimeId)?.manifest);
    if (!caps.reasoning) return { parameters: [] };
    if (row && row.effortLevels === undefined && ['codex', 'claude-code'].includes(harness.runtimeId)) return { parameters: [], warning: t('当前模型的思考档位尚未确认。') };
    const levels = cliReasoningLevels(caps, row?.effortLevels);
    const parameters: ModelParameterState[] = levels.length ? [{ descriptor: { id: 'reasoning', semantic: 'reasoning', label: t('思考强度'),
      options: levels.map(value => ({ value, label: value })), apply: 'reconnect', supportsDefault: true }, override: null, effectiveValue: null, source: 'engine' }] : [];
    return { parameters };
  }
  const runtimeId = native.catalogRuntime ?? harness.runtimeId;
  const piModeId = native.catalogPreset ?? (runtimeId === 'pi' ? session?.piModeId : harness.acpPresetId);
  const current = session && sameModel(model, session.modelOverride);
  const resolvesGuiDefault = model === null && harness.surface === 'gui';
  const context = await ctx.agentSessions?.describePickerModelParameters({ runtimeId, piModeId, cwd: source.sourceRoot.cwd,
    ...(!resolvesGuiDefault ? { providerId: selected?.providerId, modelId: selected?.modelId } : {}) }, current ? session : undefined, resolvesGuiDefault);
  if (!context || context.unavailable) return { parameters: [], warning: context?.warning ?? t('当前模型参数尚未确认。'),
    requiresDescription: !!context && hasConfiguredModelParameterDefault(context, ctx.config.get().modelParameterProfiles ?? []) };
  return { parameters: resolveModelParameters(context, ctx.config.get().modelParameterProfiles ?? [], current ? session.modelParameters : undefined).controls };
}

function reasoningDiscoveryTarget(ctx: AppContext, native: NativeCatalog, model?: HarnessPickerModelIdentity | null) {
  if (!ctx.coreReasoningCatalog || native.catalogRuntime !== 'pi' || !model || !native.items.some(row => sameModel(row, model))) return;
  const { provider, model: configured } = resolveLlmConfig(ctx.config.get(), model);
  if (provider.id !== model.providerId || configured.id !== model.modelId) return;
  const binding = getConfiguredCoreReasoning(ctx.coreReasoningCatalog.snapshot, provider, configured);
  if (binding && ('native' in binding ? !!binding.native.thinkingLevelMap : binding.reasoning.format !== 'provider-effort')) return;
  return getPiProviderReasoningTarget(provider, configured.id);
}

export async function readHarnessPickerCatalog(ctx: AppContext, request: HarnessPickerRequest, signal: AbortSignal): Promise<{
  catalog: HarnessPickerCatalog; updated?: { runtimeId: string; agentId?: string }; cleanupFailed?: true;
}> {
  const model = request.model === undefined ? undefined : parseModel(request.model);
  const session = 'sessionId' in request ? await pickerSession(ctx, request.sessionId) : undefined;
  if ('dispatch' in request) await primePiCatalogSnapshot();
  const dispatch = 'dispatch' in request ? ctx.orchestrator?.getPickerConfiguration(request.dispatch.workspaceId) : undefined;
  if ('dispatch' in request && !dispatch) throw new Error(t('调度模型配置不可用。'));
  const requestedHarness = 'harness' in request ? request.harness : undefined;
  const harness = dispatch ? dispatchHarness(ctx, requestedHarness)
    : session && requestedHarness === undefined ? session.harness : readTargetConfig(requestedHarness);
  const current = session && sameHarness(session.harness, harness) ? session : undefined;
  const source = session?.source ?? await resolveLaunchModelSource(ctx.config.get(), dispatch?.source ?? ('source' in request ? request.source : {}));
  const coreDispatch = !!dispatch && harness.runtimeId === 'pi';
  const environment = workerCatalogEnvironment(ctx, harness, coreDispatch);
  let revision = workerCatalogRevision(ctx, harness, source.sourceRoot.cwd);
  const physicalCwd = modelCatalogDirectory(source.sourceRoot.cwd);
  const assertCurrent = (checkRevision = true) => {
    signal.throwIfAborted();
    assertModelCatalogSourceCurrent(ctx.config.get(), source, physicalCwd);
    if (workerCatalogEnvironment(ctx, harness, coreDispatch) !== environment) throw new Error(t('模型目录已变化，请重新读取。'));
    session?.assertCurrent();
    if (dispatch && 'dispatch' in request) {
      const latest = ctx.orchestrator?.getPickerConfiguration(request.dispatch.workspaceId);
      if (latest?.sessionStamp !== dispatch.sessionStamp || (!coreDispatch && latest?.expected !== dispatch.expected)) {
        throw new Error(t('调度模型或工作区配置已变化，请重新读取。'));
      }
    }
    if (checkRevision && workerCatalogRevision(ctx, harness, source.sourceRoot.cwd) !== revision) throw new PickerCatalogRevisionChanged(t('模型目录已变化，请重新读取。'));
  };
  const read = async (refresh: boolean) => {
    assertCurrent();
    const native = await readWorkerNativeCatalog(ctx, harness, source, { refresh, signal,
      modelId: model?.modelId ?? current?.session.modelOverride?.modelId, dispatch: coreDispatch });
    if (refresh && !native.cleanupFailed) revision = workerCatalogRevision(ctx, harness, source.sourceRoot.cwd);
    if (native.cleanupFailed) { assertCurrent(false); return { native, preview: undefined }; }
    assertCurrent();
    // Keep the catalog (and retry action) reachable when a saved model has
    // no row yet. The commit path still validates the model independently.
    const missingRow = model && !native.items.some(row => sameModel(row, model));
    const preview = model === undefined || missingRow ? undefined : coreDispatch && 'dispatch' in request
      ? ctx.orchestrator?.getPickerConfiguration(request.dispatch.workspaceId, model) : await pickerParameters(ctx, harness, source, native, model, current?.session);
    assertCurrent();
    return { native, preview };
  };
  const readCurrent = (refresh: boolean) => read(refresh).catch(error => {
    if (!(error instanceof PickerCatalogRevisionChanged)) throw error;
    revision = workerCatalogRevision(ctx, harness, source.sourceRoot.cwd);
    return read(false);
  });
  let { native, preview } = await readCurrent(request.refresh === true);
  let discoveryTarget = reasoningDiscoveryTarget(ctx, native, model);
  let reasoningDiscoveryWarning: string | undefined;
  if (request.discoverReasoning === true) {
    if (!discoveryTarget || !ctx.coreReasoningCatalog) throw new Error(t('当前模型无法检测思考档位，请重新选择。'));
    const discovery = await discoverProviderReasoningEffort(discoveryTarget, signal);
    assertCurrent(false);
    reasoningDiscoveryWarning = discovery.warning;
    if (discovery.effort) {
      try { ctx.coreReasoningCatalog.rememberProviderEfforts(discoveryTarget, [{ id: discoveryTarget.modelId, reasoningEffort: discovery.effort }]); }
      catch { reasoningDiscoveryWarning = t('无法保存检测到的思考档位，请重试。'); }
    }
    revision = workerCatalogRevision(ctx, harness, source.sourceRoot.cwd);
    ({ native, preview } = await readCurrent(false));
    discoveryTarget = reasoningDiscoveryTarget(ctx, native, model);
  }
  const external = dispatch?.external && sameHarness(dispatch.external.harness, harness) ? dispatch.external : undefined;
  const dispatchStamp = coreDispatch && 'dispatch' in request ? ctx.orchestrator?.getPickerConfiguration(request.dispatch.workspaceId).expected : dispatch?.expected;
  const parameterWarning = preview?.warning ?? (discoveryTarget && !preview?.parameters?.some(control => control.descriptor.semantic === 'reasoning')
    ? t('当前模型的思考档位尚未确认。') : undefined);
  return { catalog: { harness, source: modelCatalogScope(source), models: modelRows(native), defaultModel: identity(native.defaultRow),
    state: native.state === 'unknown' ? 'missing' : native.state, warning: native.warning ?? native.reason,
    parameterState: preview ? parameterWarning ? 'unknown' : 'ready' : 'not-requested', parameters: preview?.parameters, parameterWarning,
    ...(discoveryTarget ? { canDiscoverReasoning: true } : {}), ...(reasoningDiscoveryWarning ? { reasoningDiscoveryWarning } : {}),
    canRefresh: !!native.catalogRuntime && native.catalogRuntime !== 'pi',
    ...(native.catalogRuntime ? { catalogAdapter: { runtimeId: native.catalogRuntime, agentId: native.catalogPreset } } : {}),
    canSetModel: current ? (ctx.agentSessions?.getDriver(harness.runtimeId)?.modelOverridePolicy ?? getChatCapabilities(harness.runtimeId).modelOverridePolicy) !== 'unsupported'
      : native.state !== 'unsupported',
    ...(session ? { currentHarness: session.harness, selectedModel: identity(current?.session.modelOverride),
      selectedParameters: current?.session.modelParameters ?? {}, sessionStamp: session.expected } : {}),
    ...(session && harness.surface === 'gui' ? { commitStamp: sessionCommitStamp(session.expected, harness, !current, environment, revision) } : {}),
    ...(dispatch ? { currentHarness: dispatch.external?.harness ?? CORE_DISPATCH_HARNESS,
      selectedModel: coreDispatch ? dispatch.selectedModel : external?.model ?? null,
      selectedParameters: coreDispatch ? dispatch.selectedParameters : external?.parameters ?? {},
      sessionStamp: dispatch.sessionStamp, commitStamp: coreDispatch ? dispatchStamp : stamp([dispatch.expected, harness, environment, revision]) } : {}) },
    ...(native.refreshed && native.catalogRuntime ? { updated: { runtimeId: native.catalogRuntime, agentId: native.catalogPreset } } : {}),
    ...(native.cleanupFailed ? { cleanupFailed: true } : {}) };
}

export async function setDispatchHarnessConfiguration(ctx: AppContext, workspaceId: string, modelInput: unknown,
  options: import('../../shared/harnessPicker').SetDispatchModelConfigurationOptions): Promise<SetModelConfigurationResult> {
  const orchestrator = ctx.orchestrator;
  if (!orchestrator) return { ok: false, error: t('调度模型配置不可用。') };
  try {
    const harness = dispatchHarness(ctx, options.harness);
    const model = parseModel(modelInput);
    const parameters = parsePickerParameters(options.parameters);
    if (harness.runtimeId === 'pi') return orchestrator.setPickerConfiguration(workspaceId, model, options);
    const dispatch = orchestrator.getPickerConfiguration(workspaceId);
    const source = await resolveLaunchModelSource(ctx.config.get(), dispatch.source);
    const cwd = source.sourceRoot.cwd;
    const environment = workerCatalogEnvironment(ctx, harness);
    const revision = workerCatalogRevision(ctx, harness, cwd);
    const physicalCwd = modelCatalogDirectory(cwd);
    const assertCurrent = () => {
      assertModelCatalogSourceCurrent(ctx.config.get(), source, physicalCwd);
      dispatchHarness(ctx, harness);
      const current = orchestrator.getPickerConfiguration(workspaceId);
      if (stamp([current.expected, harness, workerCatalogEnvironment(ctx, harness), workerCatalogRevision(ctx, harness, cwd)]) !== options.expected) {
        throw new Error(t('调度模型或工作区配置已变化，请重新选择。'));
      }
    };
    if (stamp([dispatch.expected, harness, environment, revision]) !== options.expected) {
      throw new Error(t('调度模型或工作区配置已变化，请重新选择。'));
    }
    const availability = await preflightRuntime(ctx, harness.runtimeId, { piModeId: harness.acpPresetId, modelOverride: model ?? undefined });
    if (!availability.ok) throw new Error(availability.problems.map(item => item.message).join('；') || t('运行时不可用'));
    const native = await readWorkerNativeCatalog(ctx, harness, source);
    const preview = await pickerParameters(ctx, harness, source, native, model);
    if (preview.requiresDescription) throw new Error(preview.warning);
    for (const [id, value] of Object.entries(parameters)) {
      if (!preview.parameters.some(control => control.descriptor.id === id && control.descriptor.options.some(option => option.value === value))) {
        throw new Error(preview.warning ?? t('该模型不支持所选参数 {{id}}。', { id }));
      }
    }
    const { runtimeId, piModeId } = schedulerDriverIdentity(ctx, harness);
    await ctx.agentSessions?.validateLaunchModel(runtimeId, cwd, model ?? undefined, piModeId);
    await orchestrator.commitExternalHarness(workspaceId, { harness, model, parameters }, assertCurrent);
    return { ok: true, applied: 'immediate' };
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
}

export async function setPickerModelConfiguration(ctx: AppContext, request: SetModelConfigurationInput): Promise<SetModelConfigurationResult> {
  const model = parseModel(request.model);
  const parameters = parsePickerParameters(request.parameters);
  const binding = await pickerSession(ctx, request.sessionId);
  const { source } = binding;
  const harness = request.harness === undefined ? binding.harness : readTargetConfig(request.harness);
  if (harness.surface !== 'gui') throw new Error(t('当前会话仅能切换到 GUI Harness'));
  const changingHarness = !sameHarness(binding.harness, harness);
  const revision = workerCatalogRevision(ctx, harness, source.sourceRoot.cwd);
  const environment = workerCatalogEnvironment(ctx, harness);
  if (sessionCommitStamp(binding.expected, harness, changingHarness, environment, revision) !== request.expected || !ctx.agentSessions) {
    throw new Error(t('会话、模型或目录来源已变化，请重新选择。'));
  }
  const assertCurrent = () => {
    binding.assertCurrent();
    if (workerCatalogRevision(ctx, harness, source.sourceRoot.cwd) !== revision || workerCatalogEnvironment(ctx, harness) !== environment) throw new Error(t('模型目录已变化，请重新选择。'));
  };
  const native = await readWorkerNativeCatalog(ctx, harness, source);
  const preview = await pickerParameters(ctx, harness, source, native, model, changingHarness ? undefined : binding.session);
  if (preview.requiresDescription) throw new Error(preview.warning);
  for (const [id, value] of Object.entries(parameters)) {
    if (!preview.parameters.some(control => control.descriptor.id === id && control.descriptor.options.some(option => option.value === value))) {
      throw new Error(preview.warning ?? t('该模型不支持所选参数 {{id}}。', { id }));
    }
  }
  if (changingHarness) {
    const availability = await preflightRuntime(ctx, harness.runtimeId, { piModeId: harness.acpPresetId, modelOverride: model ?? undefined });
    if (!availability.ok) throw new Error(availability.problems.map(item => item.message).join('；') || t('运行时不可用'));
  }
  await ctx.agentSessions.validateLaunchModel(harness.runtimeId, source.sourceRoot.cwd, model ?? undefined, harness.acpPresetId);
  assertCurrent();
  if (changingHarness) return ctx.agentSessions.switchGuiHarness(request.sessionId, harness, model, parameters, assertCurrent);
  return ctx.agentSessions.commitPickerModelConfiguration(request.sessionId, model, parameters, assertCurrent);
}
