import type { ModelParameterState, ModelParameterValues } from './modelParameters';
import type { RuntimePreflightResult } from './runtimePreflight';
import type { SessionChangeApplied } from './sessionModelChange';

export interface HarnessPickerIdentity {
  harnessId: string;
  surface: 'gui' | 'cli';
  runtimeId: string;
  acpPresetId?: string;
}

export interface HarnessPickerModelIdentity { providerId: string; modelId: string }

/** Presentation metadata only; never derive a provider from a display name or opaque ID. */
export interface HarnessModelGroup { id: string; label: string }

export interface HarnessPickerModel extends HarnessPickerModelIdentity {
  label: string;
  group?: HarnessModelGroup;
  detail?: string;
  nativeLaunchModel?: string;
}

export interface HarnessPickerSource {
  workspaceId: string;
  rootId: string;
  rootsRevision: number;
  cwd: string;
}

export interface HarnessPickerChoice extends HarnessPickerIdentity {
  label: string;
  available: boolean;
  status: RuntimePreflightResult['status'];
  warning?: string;
}

export interface HarnessPickerAvailability { choices: HarnessPickerChoice[]; checkedAt: number }

export type HarnessPickerRequest = (
  { source: Pick<HarnessPickerSource, 'workspaceId' | 'rootId'> & Partial<Pick<HarnessPickerSource, 'rootsRevision' | 'cwd'>>; harness: HarnessPickerIdentity }
  | { sessionId: string; harness?: HarnessPickerIdentity }
  | { dispatch: { workspaceId: string }; harness?: HarnessPickerIdentity }
) & { requestId: string; refresh?: boolean; discoverReasoning?: true; model?: HarnessPickerModelIdentity | null };

export interface HarnessPickerCatalog {
  harness: HarnessPickerIdentity;
  source: HarnessPickerSource;
  models: HarnessPickerModel[];
  defaultModel: HarnessPickerModelIdentity | null;
  state: 'ready' | 'missing' | 'unsupported';
  warning?: string;
  parameterState: 'not-requested' | 'ready' | 'unknown';
  parameters?: ModelParameterState[];
  parameterWarning?: string;
  canDiscoverReasoning?: boolean;
  reasoningDiscoveryWarning?: string;
  selectedModel?: HarnessPickerModelIdentity | null;
  selectedParameters?: ModelParameterValues;
  /** Active session or scheduler Harness, even when previewing a different target. */
  currentHarness?: HarnessPickerIdentity;
  sessionStamp?: string;
  /** Includes the current directory generation; use for a configuration commit. */
  commitStamp?: string;
  canRefresh: boolean;
  /** Native event identity. CLI products can share a GUI or ACP catalog. */
  catalogAdapter?: { runtimeId: string; agentId?: string };
  canSetModel?: boolean;
}

export type HarnessPickerResult = { ok: true; catalog: HarnessPickerCatalog } | { ok: false; error: string; cleanupFailed?: true };

export interface SetModelConfigurationInput {
  sessionId: string;
  expected: string;
  harness?: HarnessPickerIdentity;
  model: HarnessPickerModelIdentity | null;
  /** Complete set of explicit overrides for the chosen model. An empty set follows defaults. */
  parameters: ModelParameterValues;
}

export type SetModelConfigurationResult = { ok: true; applied: SessionChangeApplied; warning?: string } | { ok: false; error: string };
export const CORE_DISPATCH_HARNESS: HarnessPickerIdentity = { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui' };

export interface SchedulerHarnessSelection {
  harness: HarnessPickerIdentity;
  model: HarnessPickerModelIdentity | null;
  parameters: ModelParameterValues;
}

export function sameHarness(a: HarnessPickerIdentity, b: HarnessPickerIdentity): boolean {
  return a.harnessId === b.harnessId && a.runtimeId === b.runtimeId && a.surface === b.surface && a.acpPresetId === b.acpPresetId;
}

export type SetDispatchModelConfigurationOptions = Pick<SetModelConfigurationInput, 'expected' | 'parameters'> & {
  harness?: HarnessPickerIdentity;
};
