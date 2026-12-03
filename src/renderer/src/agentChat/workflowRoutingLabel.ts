import { HARNESS_CATALOG } from '../../../shared/harnessCatalog';
import { t } from '../../../shared/i18n';
import type { WorkflowGraphWorkerRouting } from '../../../shared/workflowGraph';
import type { WorkerTargetConfig } from '../../../shared/workerRouting';

export function workflowTargetLabel(config: WorkerTargetConfig): string {
  const label = HARNESS_CATALOG.find(harness => harness.id === config.harnessId)?.name ?? config.harnessId;
  const model = config.model?.modelId ?? config.cliLaunchOptions?.model;
  return [label, config.surface.toUpperCase(), model].filter(Boolean).join(' · ');
}

export function workflowRoutingLabel(routing: WorkflowGraphWorkerRouting): string {
  if ('target' in routing) return workflowTargetLabel(routing.target);
  if ('tier' in routing) return t('档位 {{tier}}', { tier: routing.tier });
  if ('targetRef' in routing) return t('目标引用 {{target}}', { target: routing.targetRef });
  return `${routing.model.providerId}/${routing.model.modelId}`;
}
