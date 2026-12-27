import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from '@earendil-works/pi-ai';
import type { RequestFields } from '../../shared/modelRequestFields';
import { configurePiRequestFields } from './piRequestFields';
import { t } from '../../shared/i18n';
import type { ModelParameterDescriptor } from '../../shared/modelParameters';
import { coreReasoningMatchesEndpoint, reasoningBudgetValues, type CoreReasoningBinding, type PublishedCoreReasoningBinding } from './coreReasoningCatalog';
import { PI_THINKING_LEVELS } from './piReasoningCatalog';

export function supportsCoreReasoning(binding: CoreReasoningBinding, value?: string | null): value is string {
  const { effort, canDisable, canEnable, budget } = binding.reasoning;
  return typeof value === 'string' && (effort.includes(value) || (value === 'off' && canDisable) || (value === 'on' && canEnable) ||
    reasoningBudgetValues(budget).some(tokens => value === `budget-${tokens}`));
}

function googleBudget(binding: CoreReasoningBinding, value: string): number | undefined {
  if (!('native' in binding) || !binding.native.googleBudgets) return;
  const mapped = binding.native.thinkingLevelMap?.[value as ModelThinkingLevel];
  if (mapped === 'minimal' || mapped === 'low' || mapped === 'medium' || mapped === 'high') return binding.native.googleBudgets[mapped];
}

export function googleProbeThinkingConfig(binding: CoreReasoningBinding | undefined, probe: { effort?: string; thinking?: string }) {
  if (!binding || binding.protocol !== 'google-generative-ai' || !('native' in binding)) throw new Error(t('当前模型不支持该思考档'));
  const value = probe.thinking === 'disabled' ? 'off' : probe.effort?.trim().toLowerCase() ||
    (binding.native.googleBudgets ? 'dynamic' : binding.reasoning.effort.at(-1));
  if (!supportsCoreReasoning(binding, value)) throw new Error(t('当前模型不支持该思考档'));
  if (value === 'off') return { thinkingBudget: 0 };
  const budget = value === 'dynamic' ? -1 : googleBudget(binding, value);
  if (budget !== undefined) return { thinkingBudget: budget };
  return { thinkingLevel: (binding.native.thinkingLevelMap?.[value as ModelThinkingLevel] ?? value).toUpperCase() };
}

export function describeCoreReasoning(binding: CoreReasoningBinding, modeLevel?: string): ModelParameterDescriptor {
  const { canDisable, canEnable, budget, effort, defaultEffort } = binding.reasoning;
  const effectiveDefault = supportsCoreReasoning(binding, modeLevel) ? modeLevel : defaultEffort;
  return {
    id: 'reasoning', semantic: 'reasoning', label: t('思考强度'), apply: 'next-turn', supportsDefault: true,
    ...(effectiveDefault === undefined ? {} : { defaultValue: effectiveDefault }),
    options: [
      ...(canDisable ? [{ value: 'off', label: t('关闭') }] : []),
      ...(canEnable ? [{ value: 'on', label: t('开启') }] : []),
      ...effort.map(value => {
        const native = 'native' in binding ? binding.native : undefined;
        const tokens = googleBudget(binding, value);
        return { value, label: tokens ? `${value} · ${tokens.toLocaleString()} tokens` :
          native?.googleBudgets && value === 'dynamic' ? t('动态预算') : value };
      }),
      ...reasoningBudgetValues(budget).map(tokens => ({ value: `budget-${tokens}`, label: `${tokens.toLocaleString()} tokens` }))
    ]
  };
}

/** Set only reasoning fields on an already constructed SDK request. */
export function applyCoreReasoning(payload: unknown, binding: PublishedCoreReasoningBinding, value?: string): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const next = { ...payload } as Record<string, unknown>;
  const selected = supportsCoreReasoning(binding, value) ? value : undefined;
  const off = selected === 'off' && binding.reasoning.canDisable;
  const effort = selected && binding.reasoning.effort.includes(selected) ? selected : undefined;
  const budget = selected?.startsWith('budget-') ? Number(selected.slice(7)) : undefined;
  if (binding.reasoning.format === 'provider-effort') {
    if (effort) next.reasoning_effort = effort;
    else delete next.reasoning_effort;
    return next;
  }
  if (binding.reasoning.format === 'openai') {
    const { effort: _sdkEffort, ...rest } = next.reasoning as Record<string, unknown> | undefined ?? {};
    if (off) { next.reasoning = { effort: 'none' }; }
    else if (effort) { next.reasoning = { ...rest, effort }; }
    else if (Object.keys(rest).length) { next.reasoning = rest; }
    else delete next.reasoning;
    return next;
  }
  delete next.reasoning_effort;
  delete next.thinking;
  delete next.enable_thinking;
  delete next.thinking_budget;
  if (selected === undefined) return next;
  const { format, canEnable, canDisable } = binding.reasoning;
  if (format === 'openai-chat') {
    delete next.reasoning;
    next.reasoning_effort = off ? 'none' : selected === 'on' ? 'medium' : effort;
    return next;
  }
  if (format === 'deepseek') next.thinking = { type: off ? 'disabled' : 'enabled' };
  if (format === 'zai') next.thinking = off ? { type: 'disabled' } : { type: 'enabled', clear_thinking: false };
  if (format === 'qwen' || (format === 'siliconflow' && (canEnable || canDisable))) next.enable_thinking = !off;
  if (effort && !off) next.reasoning_effort = effort;
  if (budget !== undefined && !off) next.thinking_budget = budget;
  return next;
}

/** For a Chat Completions model with no declared levels, leave the default effort to its endpoint. */
export function configurePiDefaultReasoning(runtime: Pick<ModelRuntime, 'streamSimple'>, model: Model<Api>) {
  if (model.api !== 'openai-completions' || !model.reasoning || model.thinkingLevelMap) return;
  let useProviderDefault = true;
  const stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (current, context, options) => {
    if (!useProviderDefault || current.provider !== model.provider || current.id !== model.id ||
        current.api !== model.api || current.baseUrl !== model.baseUrl) return stream(current, context, options);
    return stream(current, context, { ...options, onPayload: async (payload, actual) => {
      let adjusted = payload;
      if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'reasoning_effort')) {
        const { reasoning_effort: _inferredEffort, ...rest } = payload as Record<string, unknown>;
        adjusted = rest;
      }
      return await options?.onPayload?.(adjusted, actual) ?? adjusted;
    } });
  };
  return (requested?: string | null) => { useProviderDefault = requested == null; };
}

// Pi uses a concrete thinking level for session state. Google defaults must leave
// the level/budget to the server, even after an explicit selection in the previous turn.
function configureGoogleThinking(runtime: Pick<ModelRuntime, 'streamSimple'>, model: Model<Api>,
  binding: Extract<CoreReasoningBinding, { native: unknown }>) {
  const stream = runtime.streamSimple.bind(runtime);
  let selected: string | undefined;
  runtime.streamSimple = (current, context, options) => {
    if (current.provider !== model.provider || !coreReasoningMatchesEndpoint(binding, current.baseUrl, current.api, current.id)) {
      return stream(current, context, options);
    }
    const value = selected;
    const budgets = binding.native.googleBudgets;
    return stream(current, context, { ...options, ...(budgets ? { thinkingBudgets: budgets } : {}),
      onPayload: async (payload, actual) => {
        const next = await options?.onPayload?.(payload, actual) ?? payload;
        if (value !== undefined && value !== 'dynamic') return next;
        if (!next || typeof next !== 'object' || !('config' in next) || !next.config || typeof next.config !== 'object') return next;
        const config = next.config as Record<string, unknown>;
        const { thinkingLevel: _level, thinkingBudget: _budget, ...rest } = (config.thinkingConfig ?? {}) as Record<string, unknown>;
        const thinkingConfig = value === 'dynamic' ? { ...rest, thinkingBudget: -1 } : rest;
        return { ...next, config: { ...config, thinkingConfig } };
      }
    });
  };
  return (value: string | undefined) => { selected = value; };
}

/**
 * Pi needs an internal slot for session state and request construction. The exact
 * value stays in the host's per-turn control, including values newer than Pi.
 */
export function configurePiReasoning(runtime: Pick<ModelRuntime, 'streamSimple'>,
  model: Model<Api>, binding?: CoreReasoningBinding, fixed?: RequestFields) {
  const levels = binding && 'native' in binding ? binding.native.thinkingFields : undefined;
  // Explicit patches are scoped to the exact configured route, including local HTTP gateways.
  if (binding && (levels
    ? binding.providerId !== model.provider || binding.modelId !== model.id || binding.protocol !== model.api ||
      binding.baseUrl.replace(/\/+$/, '') !== model.baseUrl.replace(/\/+$/, '')
    : !coreReasoningMatchesEndpoint(binding, model.baseUrl, model.api, model.id))) {
    throw new Error('Core reasoning capability does not match the model endpoint');
  }
  const select = configurePiRequestFields(runtime, model, fixed, levels);
  if (!binding) return;
  if ('native' in binding) {
    // With explicit wire fields, let only the user's patch decide the reasoning format.
    if (levels) return {
      model: { ...model, reasoning: false, thinkingLevelMap: undefined },
      setLevel(requested?: string | null, modeLevel?: string): ModelThinkingLevel {
        select(supportsCoreReasoning(binding, requested) ? requested : modeLevel);
        return 'off';
      }
    };
    const google = binding.native.compat?.thinkingConfig && binding.reasoning.defaultEffort === undefined
      ? configureGoogleThinking(runtime, model, binding) : undefined;
    return {
      model: { ...model, reasoning: true, thinkingLevelMap: binding.native.thinkingLevelMap,
        compat: { ...model.compat, ...binding.native.compat } } as Model<Api>,
      setLevel(requested?: string | null, modeLevel?: string): ModelThinkingLevel {
        const desired = supportsCoreReasoning(binding, requested) ? requested : supportsCoreReasoning(binding, modeLevel)
          ? modeLevel : binding.reasoning.defaultEffort;
        google?.(desired);
        const fallback = google ? PI_THINKING_LEVELS.find(level => binding.reasoning.effort.includes(level)) : undefined;
        return PI_THINKING_LEVELS.find(level => level === desired) ?? fallback ?? 'off';
      }
    };
  }
  const { canDisable, defaultEffort, effort, format } = binding.reasoning;
  const carrier = PI_THINKING_LEVELS.find(level => level !== 'off' && (level === defaultEffort || effort.includes(level))) ?? 'high';
  const map: ThinkingLevelMap = {};
  for (const level of PI_THINKING_LEVELS) {
    const available = level === 'off' ? canDisable : level === carrier || effort.includes(level);
    map[level] = available ? level : null;
  }

  let selected: string | undefined;
  const stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (current, context, options) => {
    if (current.provider !== model.provider || !coreReasoningMatchesEndpoint(binding, current.baseUrl, current.api, current.id)) {
      return stream(current, context, options);
    }
    const value = selected;
    return stream(current, context, { ...options, onPayload: async (payload, actual) => {
      const next = await options?.onPayload?.(payload, actual) ?? payload;
      return coreReasoningMatchesEndpoint(binding, actual.baseUrl, actual.api, actual.id)
        ? applyCoreReasoning(next, binding, value) : next;
    } });
  };
  const thinkingFormat = format === 'siliconflow' ? 'qwen' : format === 'openai-chat' ? 'openai' : format;
  const configured = { ...model, reasoning: true, thinkingLevelMap: map,
    ...(format === 'openai' || format === 'provider-effort' ? {} : { compat: { ...model.compat, thinkingFormat, supportsReasoningEffort: true,
      ...(format === 'deepseek' ? { requiresReasoningContentOnAssistantMessages: true } : {}) } }) };
  return {
    model: configured,
    setLevel(requested?: string | null, modeLevel?: string): ModelThinkingLevel {
      selected = supportsCoreReasoning(binding, requested) ? requested : supportsCoreReasoning(binding, modeLevel) ? modeLevel : undefined;
      const desired = selected ?? defaultEffort;
      return PI_THINKING_LEVELS.find(level => level === desired && map[level] !== null) ?? carrier;
    }
  };
}
