import type { AppContext } from '../context';
import { t } from '../../shared/i18n';
import { compactInterruptProgress } from '../../shared/interruptSnapshot';

/** Capture the latest visible progress from the interrupted GUI turn. */
export function captureGuiWorkContext(ctx: AppContext, sessionId: string): string | undefined {
  const entry = ctx.agentSessions?.entries?.get(sessionId);
  if (!entry?.busy) return undefined;
  const parts = entry.assistant?.parts ?? [];
  let toolName: string | undefined;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.kind === 'text') {
      const progress = compactInterruptProgress(part.text);
      if (progress) return progress;
    } else if (part.kind === 'tool' && !toolName) {
      toolName = part.tool.name.trim();
    }
  }
  return toolName ? compactInterruptProgress(t('最近工具 {{name}}', { name: toolName })) : undefined;
}
