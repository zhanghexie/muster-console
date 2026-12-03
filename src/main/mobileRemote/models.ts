import { createHash } from 'node:crypto';
import type { MobileModelOption, MobileTarget } from '../../../packages/mobile-protocol';
import type { HarnessPickerModelIdentity } from '../../shared/harnessPicker';
import { t } from '../../shared/i18n';
import { readHarnessPickerCatalog, setPickerModelConfiguration } from '../agentSession/harnessPickerCatalog';
import { resolveLlmConfig } from '../config';
import type { AppContext } from '../context';

const DEFAULT_ID = 'default';
const modelKey = ({ providerId, modelId }: HarnessPickerModelIdentity) =>
  createHash('sha256').update(JSON.stringify([providerId, modelId])).digest('hex');

export async function readMobileModels(ctx: AppContext, target: MobileTarget, signal: AbortSignal) {
  // Remote polling reads the existing session catalog. Explicit external model
  // discovery and registry changes remain desktop actions.
  const scope = target.kind === 'agent' ? { dispatch: { workspaceId: target.id } } : { sessionId: target.id };
  const { catalog } = await readHarnessPickerCatalog(ctx, { ...scope, requestId: 'mobile-catalog' }, signal);
  if (!catalog.canSetModel || !catalog.commitStamp || catalog.state !== 'ready') return undefined;
  const choices = new Map<string, HarnessPickerModelIdentity | null>([[DEFAULT_ID, null]]);
  const models: MobileModelOption[] = [];
  for (const model of catalog.models) {
    const id = modelKey(model);
    const { providerId, modelId } = model;
    if (choices.has(id)) continue;
    choices.set(id, { providerId, modelId });
    models.push({ id, label: model.label.slice(0, 180),
      ...(model.group?.label ? { provider: model.group.label.slice(0, 100) } : {}),
      ...(catalog.harness.runtimeId === 'pi' ? { acceptsImages: !!resolveLlmConfig(ctx.config.get(), model).model.multimodal } : {}) });
  }
  const defaultKey = catalog.defaultModel && modelKey(catalog.defaultModel);
  const defaultModel = models.find(model => model.id === defaultKey);
  models.unshift({ id: DEFAULT_ID, label: [t('跟随默认'), defaultModel?.label].filter(Boolean).join(' · '),
    ...(defaultModel?.acceptsImages !== undefined ? { acceptsImages: defaultModel.acceptsImages } : {}) });
  const selected = catalog.selectedModel ? modelKey(catalog.selectedModel) : DEFAULT_ID;
  const modelId = choices.has(selected) ? selected : undefined;
  return { models, modelId, choices, expected: catalog.commitStamp };
}

export async function applyMobileModel(ctx: AppContext, target: MobileTarget, modelId: string, signal: AbortSignal) {
  const picker = await readMobileModels(ctx, target, signal);
  signal.throwIfAborted();
  const model = picker?.choices.get(modelId);
  if (!picker || model === undefined) return { ok: false as const, error: t('所选模型已隐藏或不在当前目录中，请重新选择。') };
  if (modelId === picker.modelId) return { ok: true as const };
  const options = { expected: picker.expected, parameters: {} };
  // An actual model change follows the new model's defaults instead of
  // carrying over an incompatible reasoning override.
  if (target.kind === 'agent') return ctx.orchestrator?.setPickerConfiguration(target.id, model, options);
  return setPickerModelConfiguration(ctx, { sessionId: target.id, model, ...options });
}
