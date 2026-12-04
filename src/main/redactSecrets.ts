import { redactCredentialShapes } from './memory/redact';
const sensitive = /password|passwd|secret|token|authorization|credential|api.?key|private.?key|smtp.?pass/i;
const sensitiveEnv = /TOKEN|SECRET|PASSWORD|API.?KEY|AUTH/i;
/** Collect only non-trivial string values; callers can add protocol-specific key names. */
export function collectEnvSecrets(env: Readonly<Record<string, unknown>>, extraKey?: (name: string) => boolean): string[] {
  return Object.entries(env)
    .filter(([name, value]) => (sensitiveEnv.test(name) || extraKey?.(name)) && typeof value === 'string' && value.length >= 4)
    .map(([, value]) => value as string);
}
export function collectCredentialValues(value: unknown): string[] {
  const out: string[] = [];
  const visit = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    for (const [key, child] of Object.entries(item)) {
      if (sensitive.test(key) && typeof child === 'string' && child) out.push(child);
      else visit(child);
    }
  };
  visit(value);
  return out;
}
export function redactSecrets(text: string, secrets: string[] = []): string {
  let clean = redactCredentialShapes(text).text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) clean = clean.split(secret).join('[REDACTED]');
  return clean;
}
