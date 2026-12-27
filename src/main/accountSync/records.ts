import { z } from 'zod';
import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';
import { isModelKeyRef, type SyncItem, type SyncProviderChoice, type SyncSelection } from '../../shared/accountSync';
import { piProviderPresetId, type PiCatalogView } from '../../shared/piCatalog';
import { GUI_THINKING_LEVELS, LLM_API_PROTOCOLS, LLM_THINKING_FORMATS,
  type AppConfig, type LlmConfig, type LlmModelConfig, type LlmProviderConfig } from '../../shared/types';
import { digest, identifier, member } from './crypto';
import { catalogDestination, customDestination, portableUrl, resolveDestination, type CatalogProvider, type Destination } from './endpoints';

const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/i).refine(id => !Object.hasOwn(Object.prototype, id));
const modelId = z.string().regex(/^[^\s\p{C}]{1,256}$/u).refine(id => !Object.hasOwn(Object.prototype, id));
const displayName = z.string().trim().min(1).max(512).regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u);
const model = z.strictObject({
  id: modelId, name: displayName.optional(),
  contextWindow: z.number().int().positive().optional(),
  maxTokens: z.number().int().positive().optional(),
  reasoning: z.boolean().optional(),
  multimodal: z.boolean().optional(),
  multimodalExplicit: z.literal(true).optional()
});
const providerData = z.strictObject({
  kind: z.literal('provider'), id: providerId, name: displayName.optional(), target: identifier,
  baseUrl: z.string().min(1).max(2048).optional(), api: z.enum(LLM_API_PROTOCOLS).optional(),
  // Null means an explicit reset to automatic. Pre-existing records omit the field.
  compat: z.strictObject({ supportsDeveloperRole: z.boolean() }).nullable().optional(),
  enabled: z.boolean(), models: z.array(model).max(1000).refine(items => new Set(items.map(m => m.id)).size === items.length),
  thinking: z.strictObject({
    levels: z.partialRecord(z.enum(GUI_THINKING_LEVELS), z.string().regex(/^[a-z0-9_.-]{1,64}$/i)).optional(),
    reasoningEffortField: z.boolean().optional(), thinkingFormat: z.enum(LLM_THINKING_FORMATS).optional(),
    disableAtOff: z.boolean().optional()
  }).optional()
});
const keyData = z.strictObject({
  kind: z.literal('key'), id: providerId, target: identifier,
  key: z.string().trim().min(1).max(8192).refine(k => !isModelKeyRef(k) && k !== '***configured***' && !/[\r\n\0]/.test(k))
});
const value = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('themeId'), value: z.enum(['dark', 'light']) }),
  z.strictObject({ kind: z.literal('locale'), value: z.enum(['system', 'zh-CN', 'en']) }),
  z.strictObject({ kind: z.literal('uiFontScale'), value: z.enum(['compact', 'standard', 'comfortable']) }),
  z.strictObject({ kind: z.literal('showWaitingTips'), value: z.boolean() }),
  z.strictObject({ kind: z.literal('default'), id: providerId, model: modelId }),
  providerData, keyData
]);
const preferenceIds = ['themeId', 'locale', 'uiFontScale', 'showWaitingTips'] as const;
const itemName = z.string().refine(name => ['default', ...preferenceIds].includes(name) ||
  /^(?:provider|key):[a-z0-9][a-z0-9._-]{0,127}$/i.test(name));
export const selectionSchema = z.strictObject({
  preferences: z.boolean(), models: z.boolean(), keys: z.array(providerId).max(256)
}).refine(s => (s.preferences || s.models) && (s.models || !s.keys.length) && new Set(s.keys).size === s.keys.length);
export const baseSchema = z.record(itemName, z.strictObject({ version: z.number().int().positive(), local: identifier }));
const record = z.strictObject({ version: z.number().int().positive(), value: value.nullable() });
export const contentsSchema = z.strictObject({
  format: z.literal(1), members: z.array(member).max(24), records: z.record(itemName, record)
}).refine(data => {
  const entries = Object.entries(data.records);
  return entries.length <= 2048 && new Set(data.members.map(m => m.id)).size === data.members.length &&
    entries.every(([id, item]) => {
      if (!item.value) return true;
      if (nameOf(item.value) !== id) return false;
      if (item.value.kind === 'provider' && item.value.baseUrl !== undefined) {
        return customDestination(item.value.id, item.value.baseUrl) === item.value.target;
      }
      if (item.value.kind !== 'key') return true;
      const provider = data.records['provider:' + item.value.id]?.value;
      return provider?.kind === 'provider' && provider.target === item.value.target;
    });
});
export type Contents = z.infer<typeof contentsSchema>;
export type Base = z.infer<typeof baseSchema>;
type Value = z.infer<typeof value>;
// Membership determines eligibility. Custom providers need no installed preset.
type Allowed = Map<string, CatalogProvider | undefined>;
type Values = Map<string, Value | null>;
export type PortableSettings = Pick<AppConfig, typeof preferenceIds[number] | 'llm'>;

const nameOf = (v: Value) => v.kind === 'provider' || v.kind === 'key' ? v.kind + ':' + v.id : v.kind;
const fingerprint = (v?: Value | null) => digest(JSON.stringify(v ?? null));
export function settingsSnapshot(config: AppConfig): PortableSettings {
  return structuredClone({
    themeId: config.themeId, locale: config.locale, uiFontScale: config.uiFontScale,
    showWaitingTips: config.showWaitingTips, llm: config.llm
  });
}
export function settingsVersion(config: AppConfig): string {
  return digest(JSON.stringify(settingsSnapshot(config)));
}

function includesKey(text: string | undefined, key: string): boolean {
  return !!(text && key && (text === key || key.length >= 8 && text.includes(key)));
}
function safeLabel(p: LlmProviderConfig): string | undefined {
  if (includesKey(p.name, p.apiKey)) return;
  return displayName.safeParse(p.name || p.id).data;
}
function projectModel(input: LlmModelConfig) {
  const { id, contextWindow, maxTokens, multimodal, multimodalExplicit, reasoning } = input;
  return { id, name: input.name?.trim() || id, contextWindow, maxTokens, multimodal, multimodalExplicit, reasoning };
}
function projectProvider(p: LlmProviderConfig, destination: Destination) {
  const thinking = p.thinking;
  const name = safeLabel(p);
  // Never smuggle an unselected API key into the encrypted configuration or its preview.
  if (!name || includesKey(p.baseUrl, p.apiKey) ||
    p.models.some(m => includesKey(m.name, p.apiKey) || includesKey(m.id, p.apiKey))) return;
  if (p.apiKey && p.baseUrl.includes('%')) {
    try { if (includesKey(decodeURIComponent(p.baseUrl), p.apiKey)) return; } catch { return; }
  }
  return providerData.safeParse({ kind: 'provider', id: p.id, name, api: p.api, ...destination,
    compat: p.compat?.supportsDeveloperRole === undefined ? null : { supportsDeveloperRole: p.compat.supportsDeveloperRole },
    models: p.models.map(projectModel), enabled: p.enabled !== false,
    thinking: thinking && { levels: thinking.levels, reasoningEffortField: thinking.reasoningEffortField,
      thinkingFormat: thinking.thinkingFormat, disableAtOff: thinking.disableAtOff } }).data;
}
function describe(v?: Value | null): string {
  if (!v) return t('无');
  if (v.kind === 'default') return v.id + ' / ' + v.model;
  if (v.kind === 'provider') {
    const models = v.models.map(m => m.name && m.name !== m.id ? m.name + ' (' + m.id + ')' : m.id);
    return [v.name, v.baseUrl, models.join(', ') || t('未添加模型')].filter(Boolean).join(' · ');
  }
  if (v.kind === 'key') return t('已配置');
  if (v.kind === 'showWaitingTips') return v.value ? t('开启') : t('关闭');
  return v.value;
}
function itemTitle(name: string, choices: SyncProviderChoice[]): string {
  switch (name) {
    case 'themeId': return t('主题');
    case 'locale': return t('语言');
    case 'uiFontScale': return t('界面字号');
    case 'showWaitingTips': return t('等待提示');
    case 'default': return t('默认模型');
  }
  const [kind, id] = name.split(':');
  return (choices.find(c => c.id === id)?.name ?? id) + (kind === 'key' ? ' · API Key' : '');
}

export function project(settings: PortableSettings, records: Contents['records'], catalog: PiCatalogView | null) {
  const local: Values = new Map();
  if (settings.themeId === 'dark' || settings.themeId === 'light') local.set('themeId', { kind: 'themeId', value: settings.themeId });
  local.set('locale', { kind: 'locale', value: settings.locale ?? 'system' });
  local.set('uiFontScale', { kind: 'uiFontScale', value: settings.uiFontScale ?? 'standard' });
  local.set('showWaitingTips', { kind: 'showWaitingTips', value: settings.showWaitingTips !== false });

  const providers = new Map((settings.llm?.providers ?? []).map(p => [p.id, p]));
  const ids = new Set(providers.keys());
  for (const [name, record] of Object.entries(records)) {
    if (name.includes(':') && record.value) ids.add(name.split(':')[1]);
  }
  const allowed: Allowed = new Map();
  const choices: SyncProviderChoice[] = [];
  for (const id of ids) {
    const meta = catalog?.providers.find(p => p.id === piProviderPresetId(id));
    const p = providers.get(id);
    const remote = records['provider:' + id]?.value;
    const secret = records['key:' + id]?.value;
    const remoteProvider = remote?.kind === 'provider' ? remote : undefined;
    const destination = p && resolveDestination(id, p.baseUrl, meta, remoteProvider);
    const localProvider = p && destination ? projectProvider(p, destination) : undefined;
    // Verify each side independently. Two valid connections sharing an ID may still
    // point to different relays. That is an explicit conflict, never a key-only merge.
    const different = !!(localProvider && remoteProvider && localProvider.target !== remoteProvider.target);
    const remoteTarget = remoteProvider?.baseUrl ? customDestination(id, remoteProvider.baseUrl) : catalogDestination(meta);
    const excluded = !!(meta && !meta.authMethods.includes('apiKey')) || !!(p && !localProvider) ||
      !!(remoteProvider && remoteProvider.target !== remoteTarget) || !!(secret?.kind === 'key' && secret.target !== remoteProvider?.target);
    const custom = localProvider?.baseUrl ?? remoteProvider?.baseUrl;
    choices.push({
      id, name: localProvider?.name || remoteProvider?.name || (p && safeLabel(p)) || meta?.name || id,
      localModels: p?.models.length ?? 0, cloudModels: remoteProvider?.models.length ?? 0,
      localKey: !!p?.apiKey, cloudKey: !!secret, excluded,
      ...(!excluded && custom && { customHost: portableUrl(custom)?.host }),
      ...(!excluded && different && { differentAddress: true })
    });
    if (!excluded) {
      allowed.set(id, meta);
      if (localProvider) {
        local.set('provider:' + id, localProvider);
        if (p?.apiKey) local.set('key:' + id, { kind: 'key', id, target: localProvider.target, key: p.apiKey });
      }
    }
  }
  if (settings.llm && allowed.has(settings.llm.activeProviderId) && settings.llm.activeModelId) {
    local.set('default', { kind: 'default', id: settings.llm.activeProviderId, model: settings.llm.activeModelId });
  }
  return { choices, local, allowed };
}

interface Decision {
  name: string; local: Value | null; remote: Value | null; action?: SyncItem['action'];
  /** Credentials follow the provider when resolving different target addresses. */
  owner?: string;
}
export interface Merge {
  changes: SyncItem[];
  retainedProviders: string[];
  finish(conflicts: Record<string, 'local' | 'cloud'>): {
    records: Contents['records']; patch: Partial<PortableSettings>; base: Base; upload: boolean
  };
}

/** Three-way comparison, per item. A missing value is a deletion only with a matching prior baseline. */
export function planSync(settings: PortableSettings, content: Contents, catalog: PiCatalogView | null,
  selection: SyncSelection, baseline: Base): Merge {
  const { records } = content;
  const { choices, local, allowed } = project(settings, records, catalog);
  // Explicitly created custom instances have their own URL and never use a catalog credential.
  // A temporarily missing catalog must not turn a preset (including an OAuth preset) into a custom one.
  if (selection.models && !catalog && choices.some(p => piProviderPresetId(p.id) !== 'custom')) {
    throw new AccountNotice(t('模型目录暂时不可用，请稍后刷新。'));
  }
  const different = new Set(choices.filter(p => p.differentAddress).map(p => p.id));
  const blocked = new Set(choices.filter(p => p.differentAddress && !selection.keys.includes(p.id) &&
    (p.localKey || p.cloudKey)).map(p => p.id));
  const selected = (name: string): boolean => {
    if (name === 'default') {
      const remote = records.default?.value;
      const usable = (id: string) => allowed.has(id) && !blocked.has(id);
      return selection.models && (!settings.llm?.activeProviderId || usable(settings.llm.activeProviderId)) &&
        (!remote || remote.kind === 'default' && usable(remote.id));
    }
    if (!name.includes(':')) return selection.preferences && local.has(name);
    const [kind, id] = name.split(':');
    if (!selection.models || !allowed.has(id) || blocked.has(id)) return false;
    return kind === 'provider' || selection.keys.includes(id);
  };
  const changes: SyncItem[] = [];
  const decisions: Decision[] = [];
  const retained: Base = {};
  const retainedProviders: string[] = [];
  // A changed endpoint and an unselected key cannot be merged safely. Keep both
  // connections and let the user opt in before replacing either side.
  if (selection.models) for (const id of blocked) {
    const name = 'provider:' + id;
    retainedProviders.push(itemTitle(name, choices));
    if (baseline[name]) retained[name] = baseline[name];
  }
  for (const name of new Set([...local.keys(), ...Object.keys(records)])) {
    if (!selected(name)) continue;
    const here = local.get(name) ?? null;
    const there = records[name]?.value ?? null;
    const before = baseline[name];
    let action: SyncItem['action'] | undefined;
    if (fingerprint(here) !== fingerprint(there)) {
      if (before) {
        const localChange = before.local !== fingerprint(here);
        const remoteChange = before.version !== records[name]?.version;
        if (localChange && remoteChange) action = 'conflict';
        else if (localChange) action = here ? 'upload' : 'deleteCloud';
        else if (remoteChange) action = there ? 'restore' : 'deleteLocal';
      } else if (!here) action = 'restore';
      else if (!records[name]) action = 'upload';
      else action = 'conflict';
    }
    // A provider is also the owner of a credential. Do not orphan a cloud key or silently
    // delete an unselected local key. Retain the old baseline until the user resolves it.
    if (action && name.startsWith('provider:') && (!here || !there)) {
      const id = name.slice(9);
      const unselected = !selection.keys.includes(id);
      const wouldDropLocal = !there && action !== 'upload' && local.has('key:' + id);
      const wouldDropRemote = !here && action !== 'restore' && records['key:' + id]?.value;
      if (unselected && (wouldDropLocal || wouldDropRemote)) {
        if (before) retained[name] = before;
        retainedProviders.push(itemTitle(name, choices));
        continue;
      }
    }
    decisions.push({ name, local: here, remote: there, action });
  }

  // If one computer deleted the provider and another edited a dependent record, choosing
  // the surviving key must also offer to keep its provider and the associated default.
  const byName = new Map(decisions.map(d => [d.name, d]));
  const active = byName.get('default');
  // A single conflict controls both records. Even a one-sided URL edit must be
  // reviewed before replacing a configured connection on another computer.
  for (const id of different) {
    const owner = byName.get('provider:' + id);
    if (!owner) continue;
    owner.action = 'conflict';
    const key = byName.get('key:' + id);
    if (key && (key.local || key.remote)) { key.action = 'conflict'; key.owner = owner.name; }
    if (active?.action && active.local?.kind === 'default' && active.remote?.kind === 'default' &&
        active.local.id === id && active.remote.id === id) {
      active.action = 'conflict';
      active.owner = owner.name;
    }
  }
  for (const owner of decisions) {
    if (!owner.name.startsWith('provider:') || !owner.action || !!owner.local === !!owner.remote) continue;
    const id = owner.name.slice(9);
    const key = byName.get('key:' + id);
    const competingKey = key?.action === 'conflict' ||
      owner.action === 'deleteLocal' && key?.action === 'upload' ||
      owner.action === 'deleteCloud' && key?.action === 'restore';
    if (owner.action !== 'conflict' && !competingKey) continue;
    owner.action = 'conflict';
    if (key?.action) key.action = 'conflict';
    if (active?.action && [active.local, active.remote].some(v => v?.kind === 'default' && v.id === id)) {
      active.action = 'conflict';
    }
  }
  for (const { name, action, local, remote, owner } of decisions) {
    if (!action || owner) continue;
    const change: SyncItem = { id: name, title: itemTitle(name, choices), action, local: describe(local), cloud: describe(remote) };
    if (local?.kind === 'provider' && remote?.kind === 'provider' && different.has(local.id)) {
      const key = byName.get('key:' + local.id);
      const label = (p: typeof local, side: 'local' | 'remote') => {
        const address = p.baseUrl ?? allowed.get(p.id)?.baseUrl;
        const current = active?.[side];
        const model = current?.kind === 'default' && current.id === p.id && p.models.find(m => m.id === current.model);
        return [p.name ?? p.id, address, model && (model.name || model.id), key?.[side] ? t('已配置 Key') : t('未配置 Key')]
          .filter(Boolean).join(' · ');
      };
      change.differentAddress = true;
      change.local = label(local, 'local');
      change.cloud = label(remote, 'remote');
    }
    changes.push(change);
  }

  return { changes, retainedProviders, finish(conflicts) {
    const next = { ...records };
    const incoming: Values = new Map();
    let upload = false;
    for (const decision of decisions) {
      const { name, local, remote, action } = decision;
      const side = conflicts[decision.owner ?? name];
      if (action === 'conflict' && !['local', 'cloud'].includes(side)) throw new AccountNotice(t('请先选择要保留的版本。'));
      if (decision.owner && conflicts[name] && conflicts[name] !== side) throw addressMismatch();
      if (action === 'upload' || action === 'deleteCloud' || action === 'conflict' && side === 'local') {
        if (local?.kind === 'key' && !keyData.safeParse(local).success) throw new AccountNotice(t('API Key 格式不支持同步，请检查模型设置。'));
        next[name] = { version: (records[name]?.version ?? 0) + 1, value: local };
        upload = true;
      } else if (action) incoming.set(name, remote);
    }
    for (const record of Object.values(next)) {
      const key = record.value;
      if (key?.kind !== 'key') continue;
      const provider = next['provider:' + key.id]?.value;
      if (provider?.kind !== 'provider') throw new AccountNotice(t('密钥缺少对应的模型配置，请先保留该服务商。'));
      if (provider.target !== key.target || provider.id !== key.id) throw addressMismatch();
    }
    const patch = mergeIntoSettings(settings, incoming, allowed, next);
    const result = project({ ...settings, ...patch }, next, catalog);
    const base: Base = { ...retained };
    for (const { name } of decisions) {
      if (next[name]) base[name] = { version: next[name].version, local: fingerprint(result.local.get(name)) };
    }
    return { records: next, patch, base, upload };
  } };
}

function addressMismatch(): AccountNotice {
  return new AccountNotice(t('服务商地址与 Key 不匹配，请重新预览并选择同一端的配置。'));
}

function mergeIntoSettings(settings: PortableSettings, incoming: Values, allowed: Allowed,
  records: Contents['records']): Partial<PortableSettings> {
  const patch: Partial<PortableSettings> = {};
  const llm: LlmConfig = structuredClone(settings.llm ?? { activeProviderId: '', activeModelId: '', providers: [] });
  for (const [name, item] of incoming) {
    if (item && 'value' in item) Object.assign(patch, { [item.kind]: item.value });
    if (!name.startsWith('provider:')) continue;
    const id = name.slice(9);
    const index = llm.providers.findIndex(p => p.id === id);
    if (!item) {
      if (index !== -1) {
        if (llm.providers[index].apiKey && incoming.get('key:' + id) !== null) {
          throw new AccountNotice(t('密钥缺少对应的模型配置，请先保留该服务商。'));
        }
        llm.providers.splice(index, 1);
      }
    } else if (item.kind === 'provider') {
      const meta = allowed.get(id);
      const current = llm.providers[index];
      const same = current && resolveDestination(id, current.baseUrl, meta, item)?.target === item.target;
      // Never carry local-only request fields or secrets to a different endpoint.
      const previous = same ? current : undefined;
      if (current?.apiKey && !same && !incoming.has('key:' + id)) throw addressMismatch();
      // Canonically identical URLs may differ by a trailing slash. Keep the
      // exact local spelling that its protected credential was saved against.
      const baseUrl = previous?.baseUrl ?? item.baseUrl ?? meta?.baseUrl;
      if (!baseUrl || resolveDestination(id, baseUrl, meta, item)?.target !== item.target) throw addressMismatch();
      const models = item.models.map(m => {
        const prior = previous?.models.find(old => old.id === m.id);
        const { contextWindow, maxTokens, reasoning, multimodal, multimodalExplicit, ...other } = prior ?? { id: m.id };
        return { ...other, ...m, name: m.name ?? prior?.name ?? meta?.models.find(row => row.id === m.id)?.name ?? m.id };
      });
      const p: LlmProviderConfig = {
        ...previous, id, name: item.name ?? previous?.name ?? meta?.name ?? id, baseUrl,
        api: item.api, apiKey: previous?.apiKey || '', models, enabled: item.enabled, thinking: item.thinking,
        compat: item.compat === undefined ? previous?.compat : item.compat ?? undefined
      };
      if (current) llm.providers[index] = p; else llm.providers.push(p);
    }
    patch.llm = llm;
  }
  for (const [name, item] of incoming) {
    if (!name.startsWith('key:')) continue;
    const p = llm.providers.find(p => p.id === name.slice(4));
    if (item && !p) throw new AccountNotice(t('密钥缺少对应的模型配置，请先保留该服务商。'));
    if (p) {
      if (item?.kind === 'key') {
        const provider = records['provider:' + p.id]?.value;
        if (provider?.kind !== 'provider' || item.id !== p.id ||
          resolveDestination(p.id, p.baseUrl, allowed.get(p.id), provider)?.target !== item.target) throw addressMismatch();
      }
      p.apiKey = item?.kind === 'key' ? item.key : '';
      patch.llm = llm;
    }
  }
  const active = incoming.get('default');
  if (active?.kind === 'default') {
    const next = llm.providers.find(p => p.id === active.id && p.enabled !== false && p.models.some(m => m.id === active.model));
    const usable = llm.providers.some(p => p.id === llm.activeProviderId && p.apiKey && p.enabled !== false && p.models.length);
    if (next && (next.apiKey || !usable)) {
      llm.activeProviderId = active.id;
      llm.activeModelId = active.model;
      patch.llm = llm;
    }
  }
  if (patch.llm && !llm.providers.some(p => p.id === llm.activeProviderId && p.models.some(m => m.id === llm.activeModelId))) {
    const fallback = llm.providers.find(p => p.enabled !== false && p.apiKey && p.models.length) ?? llm.providers[0];
    llm.activeProviderId = fallback?.id ?? '';
    llm.activeModelId = fallback?.models[0]?.id ?? '';
  }
  return patch;
}
