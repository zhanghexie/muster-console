import { HUMAN_RESPONSE_MAX_MS } from '../../shared/humanInteraction';

export function humanResponseDeadline(timeoutMs = HUMAN_RESPONSE_MAX_MS, now = Date.now()): number {
  return now + Math.min(HUMAN_RESPONSE_MAX_MS, Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : HUMAN_RESPONSE_MAX_MS));
}

export function scheduleHumanResponseDeadline(deadlineAt: number, expire: () => void): () => void {
  const timer = setTimeout(expire, Math.max(0, deadlineAt - Date.now()));
  timer.unref?.();
  return () => clearTimeout(timer);
}
