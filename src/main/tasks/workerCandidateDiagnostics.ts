import type { WorkerCandidateDiagnostic, WorkerRouteCandidate, WorkerRouteState } from '../../shared/workerRouting';
import { WorkerOptionError } from './workerRoutingCatalog';
import { classifyWorkerRuntimeFailure } from './workerRoutingPolicy';

// Details are host-owned descriptions: raw transport/config errors can contain secrets.
const details: Record<string, string> = {
  selected: 'Candidate passed launch validation and was selected.',
  duplicate: 'An identical configuration was already considered.',
  cooldown: 'Candidate is cooling down after a confirmed runtime failure.',
  'invalid-choice': 'Candidate model or launch settings failed validation. Choose it again in Settings.',
  'invalid-model': 'The selected model is missing or disabled in the current catalog.',
  'invalid-parameters': 'The selected model parameters are no longer supported. Choose them again in Settings.',
  'request-rejected': 'The provider rejected the model request after launch validation.',
  permission: 'Candidate cannot preserve the required Harness permissions.',
  'engine-unavailable': 'The Harness is disabled, unavailable, or not configured.',
  'catalog-unavailable': 'The native model catalog or parameter catalog could not be confirmed. Refresh it in Settings.',
  'output-contract': 'The Harness cannot provide the required workflow output and turn-completion contract.',
  'surface-incompatible': 'Running GUI tasks cannot switch to a CLI surface.',
  'handoff-permission': 'Running cross-Harness handoff requires this candidate’s confirmed permission approval.',
  'source-changed': 'The candidate source or Harness changed during validation.',
  quota: 'The candidate reported a confirmed quota failure.',
  'rate-limit': 'The candidate reported a confirmed rate limit.',
  authentication: 'The candidate could not authenticate with its configured provider.',
  'temporary-service': 'The candidate reported a temporary service failure.',
};

export function workerCandidateFailureCode(error: unknown): string {
  if (!(error instanceof WorkerOptionError)) return classifyWorkerRuntimeFailure(error)?.reason ?? 'launch-failed';
  // Classify only host validation errors; never copy their text into persisted diagnostics.
  if (/only in workspace/i.test(error.message)) return 'workspace-permission';
  if (/permission|policy|Cross-Harness|caller|native settings/i.test(error.message)) return 'permission';
  if (/parameter|reasoning/i.test(error.message)) return error.availability === 'unknown' ? 'catalog-unavailable' : 'invalid-parameters';
  if (/model.*missing|model.*disabled|concrete model/i.test(error.message)) return 'invalid-model';
  if (error.availability === 'unavailable') return 'engine-unavailable';
  if (error.availability === 'unknown') return 'catalog-unavailable';
  return 'invalid-choice';
}

export function noteWorkerCandidate(state: WorkerRouteState, candidate: WorkerRouteCandidate,
  stage: WorkerCandidateDiagnostic['stage'], code: string): WorkerCandidateDiagnostic {
  const diagnostic: WorkerCandidateDiagnostic = {
    rank: Math.max(0, state.plan.candidates.findIndex(item => item.memberId === candidate.memberId && item.tierId === candidate.tierId &&
      JSON.stringify(item.config) === JSON.stringify(candidate.config))) + 1,
    ...(candidate.tierId ? { tierId: candidate.tierId } : {}),
    ...(candidate.memberId ? { memberId: candidate.memberId } : {}),
    harnessId: candidate.config.harnessId, runtimeId: candidate.config.runtimeId,
    ...(candidate.config.model?.providerId ? { providerId: candidate.config.model.providerId } : {}),
    ...((candidate.config.model?.modelId ?? candidate.config.cliLaunchOptions?.model) ? {
      modelId: candidate.config.model?.modelId ?? candidate.config.cliLaunchOptions?.model
    } : {}),
    ...(candidate.config.modelParameters ? { parameterKeys: Object.keys(candidate.config.modelParameters) } : {}),
    stage, code, detail: details[code] ?? 'Candidate failed before a safe launch could be confirmed.',
  };
  state.candidateDiagnostics = [...(state.candidateDiagnostics ?? []), diagnostic].slice(-192);
  return diagnostic;
}

export function workerCandidateSummary(state: WorkerRouteState): string {
  return (state.candidateDiagnostics ?? []).map(item => `#${item.rank} ${item.harnessId}: ${item.stage} (${item.code}) — ${item.detail}`).join('\n');
}

/** Existing settings ErrorTip displays this message even though there is no session. */
export function workerSettingsCandidateError(error: unknown, tier: { id: string; name: string }, rank: number,
  candidate: { id: string; config: WorkerRouteCandidate['config'] }): WorkerOptionError {
  const code = workerCandidateFailureCode(error);
  const field = code === 'invalid-model' ? (candidate.config.surface === 'cli' ? 'cliLaunchOptions.model' : 'model')
    : code === 'invalid-parameters' ? 'modelParameters'
      : code === 'permission' || code === 'workspace-permission' ? 'permissions'
        : code === 'engine-unavailable' ? 'harness'
          : code === 'catalog-unavailable' ? 'model catalog' : 'configuration';
  const detail = code === 'workspace-permission' ? 'Cross-Harness permission approval is available only in workspace routing settings.'
    : code === 'permission' ? 'Candidate permissions changed or could not be confirmed. Confirm its native permissions again.'
    : details[code] ?? 'Candidate validation could not be completed. Refresh the Harness in Settings and retry.';
  return new WorkerOptionError(`Worker tier ${JSON.stringify(tier.name)} (${tier.id}), candidate #${rank} ${candidate.id} (${candidate.config.harnessId}), field ${field}: ${detail}`,
    error instanceof WorkerOptionError ? error.availability : 'unknown');
}
