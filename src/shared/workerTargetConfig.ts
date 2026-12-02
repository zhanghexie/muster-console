import { normalizeModelParameterValues } from './modelParameters';
import type { WorkerTargetConfig } from './workerRouting';

export function optionText(input: unknown, max = 128): input is string {
  return typeof input === 'string' && input.length > 0 && input.length <= max && input === input.trim() && !/[\u0000-\u001f\u007f]/.test(input);
}

export function optionObject(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === 'object' && !Array.isArray(input) && [Object.prototype, null].includes(Object.getPrototypeOf(input));
}

export function parseWorkerTargetConfig(input: unknown): WorkerTargetConfig {
  if (!optionObject(input) || !Object.keys(input).every(key => ['harnessId', 'surface', 'runtimeId', 'acpPresetId', 'model', 'modelParameters', 'cliLaunchOptions'].includes(key)) ||
      !optionText(input.harnessId) || !optionText(input.runtimeId) || (input.surface !== 'gui' && input.surface !== 'cli') ||
      (input.acpPresetId !== undefined && !optionText(input.acpPresetId))) throw new Error('Invalid Worker configuration.');
  const config: WorkerTargetConfig = { harnessId: input.harnessId, surface: input.surface, runtimeId: input.runtimeId };
  if (input.acpPresetId !== undefined) config.acpPresetId = input.acpPresetId;
  if (input.model !== undefined) {
    if (!optionObject(input.model) || Object.keys(input.model).length !== 2 || !optionText(input.model.providerId, 512) || !optionText(input.model.modelId, 2048)) throw new Error('Invalid Worker model identity.');
    config.model = { providerId: input.model.providerId, modelId: input.model.modelId };
  }
  if (input.modelParameters !== undefined) {
    if (!optionObject(input.modelParameters) || Object.keys(input.modelParameters).length > 32) throw new Error('Invalid Worker model parameters.');
    const values = normalizeModelParameterValues(input.modelParameters);
    if (Object.keys(values).length !== Object.keys(input.modelParameters).length) throw new Error('Invalid Worker model parameters.');
    config.modelParameters = Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
  }
  if (input.cliLaunchOptions !== undefined) {
    if (!optionObject(input.cliLaunchOptions) || !Object.entries(input.cliLaunchOptions).every(([key, value]) => ['model', 'reasoning'].includes(key) && optionText(value, 256))) {
      throw new Error('Worker pool CLI choices accept only model and reasoning launch options.');
    }
    config.cliLaunchOptions = { ...(typeof input.cliLaunchOptions.model === 'string' ? { model: input.cliLaunchOptions.model } : {}),
      ...(typeof input.cliLaunchOptions.reasoning === 'string' ? { reasoning: input.cliLaunchOptions.reasoning } : {}) };
  }
  return config;
}
