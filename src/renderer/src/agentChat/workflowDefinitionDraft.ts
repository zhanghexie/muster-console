import { useSyncExternalStore } from 'react';
import type { WorkflowDefinitionDetails, WorkflowDefinitionUpdate } from '../../../shared/workflow';
import type { WorkflowInputDraft } from './WorkflowInputFields';
import { encodeWorkflowSchedule, workflowScheduleDraft, type WorkflowScheduleDraft } from './WorkflowScheduleFields';

export interface ConfigurationDraft {
  fingerprint: string;
  displayName: string;
  schedule: string;
  inputs: WorkflowInputDraft;
  scheduleDraft?: WorkflowScheduleDraft;
  scheduleSessionMode?: WorkflowDefinitionUpdate['scheduleSessionMode'];
  nodeEdits?: WorkflowDefinitionUpdate['nodeEdits'];
  roleEdits?: WorkflowDefinitionUpdate['roleEdits'];
}

// Lives with the center panel. Opening a run may unmount its definition, including both split views.
export class WorkflowDrafts {
  private readonly entries = new Map<string, ConfigurationDraft>();
  private readonly listeners = new Set<() => void>();
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  read(key: string) { return this.entries.get(key) ?? null; }
  write(key: string, value: ConfigurationDraft | null) {
    if (value) this.entries.set(key, value);
    else this.entries.delete(key);
    this.listeners.forEach(notify => notify());
  }
}

export function useConfigurationDraft(store: WorkflowDrafts, workspaceId: string, name: string, details: WorkflowDefinitionDetails) {
  const key = JSON.stringify([workspaceId, name]);
  const read = () => store.read(key);
  const draft = useSyncExternalStore(store.subscribe, read);
  const setDraft = (next: ConfigurationDraft | null | ((old: ConfigurationDraft | null) => ConfigurationDraft)) => {
    const value = typeof next === 'function' ? next(read()) : next;
    store.write(key, value && hasChanges(value, details) ? value : null);
  };
  return [draft, setDraft] as const;
}

function edited(value: object, saved: object | undefined): boolean {
  return !saved || Object.entries(value).some(([key, field]) =>
    JSON.stringify(field ?? undefined) !== JSON.stringify(Reflect.get(saved, key)));
}

function hasChanges(draft: ConfigurationDraft, details: WorkflowDefinitionDetails): boolean {
  const def = details.definition;
  if (!def || def.fingerprint !== draft.fingerprint || draft.displayName !== (def.description || def.name)) return true;
  if (draft.scheduleDraft) {
    const result = encodeWorkflowSchedule(draft.scheduleDraft);
    const original = encodeWorkflowSchedule(workflowScheduleDraft(details.schedule));
    if ('field' in result || 'field' in original || result.schedule !== original.schedule) return true;
  }
  if ((draft.scheduleDraft?.kind ?? workflowScheduleDraft(draft.schedule).kind) !== 'none'
      && draft.scheduleSessionMode && draft.scheduleSessionMode !== (details.scheduleSessionMode ?? 'new')) return true;
  if (Object.entries(draft.nodeEdits ?? {}).some(([id, edit]) => edited(edit, details.nodes?.find(node => node.id === id)))) return true;
  if (Object.entries(draft.roleEdits ?? {}).some(([id, edit]) => edited(edit, details.roles?.find(role => role.id === id)))) return true;
  return details.inputs.some(input => {
    if (!Object.hasOwn(draft.inputs, input.name)) return false;
    const raw = draft.inputs[input.name];
    if (raw === null) return input.default !== undefined;
    // Preserve partly typed numbers and JSON (e.g. "1." and whitespace) until the user finishes.
    const original = input.default === undefined ? undefined
      : input.type === 'json' ? JSON.stringify(input.default, null, 2) : String(input.default);
    return raw !== original;
  });
}
