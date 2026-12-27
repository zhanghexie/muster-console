import { RUN_TOOL_DOMAINS } from './runTools';
import type { ProjectedHostDefinition } from './hostProjection';
import type { ToolDef } from './types';

// The full field reference remains in the source catalog and the sessions skill.
// Keep every validation constraint, plus the few field hints needed before a call.
const residentHints: Record<string, string[]> = {
  'host.sessions.create': ['isolation', 'asSubagent', 'requirements', 'notifyOnCompletion'],
  'host.sessions.observe': ['sessionId', 'deliverySources', 'queueId'],
  'host.sessions.review': ['decision', 'previewRef'],
  'host.sessions.integrate': ['target', 'previewRef', 'onGateFail'],
  'host.sessions.isolate': ['isolationGroups'],
  'host.sessions.interrupt': ['queueRevision'],
  'host.sessions.setStatus': ['phase', 'reason'],
  'host.sessions.recover': ['retryInitialDelivery'],
  'host.sessions.restart': [],
  'host.sessions.select': [],
  'host.sessions.search': [],
  'host.mail.send': ['to', 'interrupt', 'deliveryRef', 'newDelivery'],
  'host.mail.read': ['cursor', 'includeBody']
};

function residentParameters(name: string, schema: ToolDef['parameters']): ToolDef['parameters'] {
  const hints = residentHints[name];
  if (!hints) return schema;
  const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => {
    if (!value || typeof value !== 'object' || hints.includes(key)) return [key, value];
    const { description: _help, ...constraints } = value as Record<string, unknown>;
    return [key, constraints];
  }));
  return { ...schema, properties };
}

/** Rewrite only explanatory text; schema keys, constants and executable values stay unchanged. */
export function projectHostDescriptions(entries: readonly ProjectedHostDefinition[]): ProjectedHostDefinition[] {
  const replacements = new Map<string, string>();
  for (const entry of entries) for (const source of entry.sources) {
    if (source === 'sessions.run' || source.startsWith('ext.')) continue;
    const suffix = source === 'llm.quota' ? ' (action: quota)' : source === 'ui.confirm' ? ' (kind: confirm)'
      : source === 'ui.prompt' ? ' (kind: text)' : source === 'askQuestion' ? ' (kind: choice)' : '';
    replacements.set(source, `${entry.name}${suffix}`);
  }
  for (const domain of RUN_TOOL_DOMAINS) {
    const entry = entries.find(item => item.sources.includes(domain.runName));
    if (!entry) continue;
    for (const action of domain.actions) {
      if (!replacements.has(action.targetTool)) replacements.set(action.targetTool, `${entry.name} (action: ${action.action})`);
    }
  }
  const names = [...replacements.keys()].sort((a, b) => b.length - a.length);
  const pattern = names.length ? new RegExp(`(?<![\\w./])(?:${names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w]|\\.[A-Za-z_])`, 'g') : null;
  const rewrite = (value: string): string => {
    const expanded = value.replace(/(?<![\w./])events\.list\/read(?![\w.])/g, 'events.list / events.read');
    return pattern ? expanded.replace(pattern, match => replacements.get(match)!) : expanded;
  };
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      (key === 'description' || key === 'summary') && typeof item === 'string' ? rewrite(item) : walk(item)]));
  };
  return entries.map(entry => ({ ...entry, def: { ...entry.def, description: rewrite(entry.def.description),
    ...(entry.def.summary ? { summary: rewrite(entry.def.summary) } : {}),
    parameters: walk(residentParameters(entry.name, entry.def.parameters)) as ToolDef['parameters'] } }));
}
