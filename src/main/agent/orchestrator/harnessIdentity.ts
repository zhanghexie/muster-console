import { CORE_DISPATCH_HARNESS, sameHarness, type HarnessPickerIdentity } from '../../../shared/harnessPicker';
import { t } from '../../../shared/i18n';
import type { AppContext } from '../../context';
import { listWorkerHarnesses, readTargetConfig } from '../../tasks/workerRoutingCatalog';

export function schedulerDriverIdentity(ctx: AppContext, harness: HarnessPickerIdentity) {
  const manifest = ctx.runtimes.get(harness.runtimeId)?.manifest;
  return manifest?.chat ? { runtimeId: 'acp', piModeId: manifest.id }
    : { runtimeId: harness.runtimeId, piModeId: harness.acpPresetId };
}

export function dispatchHarness(ctx: AppContext, input: unknown): HarnessPickerIdentity {
  if (input === undefined) return CORE_DISPATCH_HARNESS;
  const requested = readTargetConfig(input);
  if (requested.model || requested.modelParameters || requested.cliLaunchOptions || requested.surface !== 'gui') {
    throw new Error(t('调度 Harness 配置无效。'));
  }
  if (sameHarness(requested, CORE_DISPATCH_HARNESS)) return CORE_DISPATCH_HARNESS;
  const match = listWorkerHarnesses(ctx).find(item => sameHarness(item, requested));
  if (!match?.enabled || !ctx.agentSessions?.getDriver(schedulerDriverIdentity(ctx, requested).runtimeId)) {
    throw new Error(t('所选 Agent 当前不可用，请重新选择或前往设置检查。'));
  }
  return requested;
}
