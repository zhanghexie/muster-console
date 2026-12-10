import type { projectCuaActionResult } from './cuaSemanticSession';
import type { CuaWindowSequenceEffect } from './cuaWindowSequence';
import { boundedVisibleActionResult } from './visibleActionJson';

export type CuaSemanticEffect = ReturnType<typeof projectCuaActionResult> | CuaWindowSequenceEffect;

export function isCuaWindowSequenceEffect(value: Record<string, unknown>): boolean {
  if (!value.sequence || typeof value.sequence !== 'object' || Array.isArray(value.sequence) ||
      value.verification !== 'per_step' || value.delivery !== 'unknown' || value.code !== undefined) return false;
  const { requestedSteps, dispatchedSteps, verifiedSteps, stoppedAt, reason } =
    value.sequence as CuaWindowSequenceEffect['sequence'];
  return Number.isSafeInteger(requestedSteps) && requestedSteps >= 1 &&
    Number.isInteger(dispatchedSteps) && dispatchedSteps >= 0 && dispatchedSteps <= requestedSteps &&
    Number.isInteger(verifiedSteps) && verifiedSteps >= 0 && verifiedSteps <= dispatchedSteps &&
    value.effect === (dispatchedSteps ? 'unverifiable' : 'not_applied') &&
    (stoppedAt === null ? value.ok === true && dispatchedSteps === requestedSteps && reason === undefined :
      value.ok === false && Number.isInteger(stoppedAt) && stoppedAt >= 1 && stoppedAt <= requestedSteps && typeof reason === 'string');
}

/** Bind the entire known effect, including a sequence's observed result, to engine delivery. */
export function cuaEffectKey(value: unknown, envelope = false): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.ok !== 'boolean' || typeof item.delivery !== 'string' || typeof item.effect !== 'string' ||
      typeof item.verification !== 'string' || (item.code !== undefined && typeof item.code !== 'string') ||
      Object.keys(item).some(key => !['ok', 'delivery', 'effect', 'verification', 'code', 'sequence'].includes(key) &&
        !(envelope && ['outcome', 'invocationId'].includes(key)))) return undefined;
  const key = [item.ok, item.delivery, item.effect, item.verification, item.code ?? null];
  if (item.sequence === undefined) return JSON.stringify(key);
  if (!isCuaWindowSequenceEffect(item)) return undefined;
  try { return JSON.stringify([...key, boundedVisibleActionResult(item.sequence)]); }
  catch { return undefined; }
}
