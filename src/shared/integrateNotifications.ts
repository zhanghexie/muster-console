import { t } from './i18n';

export const INTEGRATE_FAIL_UPDATE_KEY_PREFIX = 'integrate-fail:';

const INTEGRATE_FAIL_REASON_MAX = 800;

export function buildSchedulerIntegrationNotice(opts: {
  workspaceId: string;
  sessionId: string;
  sessionName?: string;
  target?: string;
  note?: string;
}) {
  const target = opts.target?.trim();
  const sessionName = opts.sessionName?.trim() || t('会话');
  const note = opts.note?.trim();
  const message = target
    ? t('调度已合入「{{name}}」→ {{target}}', { name: sessionName, target })
    : t('调度已合入「{{name}}」', { name: sessionName });
  return {
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName,
    label: t('调度合入'),
    kind: 'info' as const,
    text: note ? t('{{message}}（{{note}}）', { message, note }) : message,
    updateKey: `integrate:${opts.sessionId}`,
    update: true,
    toast: true as const
  };
}

export function clipIntegrateFailReason(reason: string): string {
  const r = reason.trim();
  if (r.length <= INTEGRATE_FAIL_REASON_MAX) return r;
  return `${r.slice(0, INTEGRATE_FAIL_REASON_MAX)}…`;
}

export function buildIntegrateFailNotify(opts: {
  sessionName?: string;
  sessionId?: string;
  reason: string;
}): { label: string; text: string; kind: 'error'; updateKey?: string; sessionName: string } {
  const sessionName = opts.sessionName?.trim() || t('会话');
  const reason = clipIntegrateFailReason(opts.reason) || t('未知原因');
  const sid = opts.sessionId?.trim();
  return {
    label: t('合入失败'),
    kind: 'error',
    sessionName,
    text: t('合入「{{name}}」失败：{{reason}}', { name: sessionName, reason }),
    ...(sid ? { updateKey: `${INTEGRATE_FAIL_UPDATE_KEY_PREFIX}${sid}` } : {})
  };
}

/** NotifyStore.push 入参（无 electron；toast=true 是唯一可见出口） */
export function buildIntegrateFailNotifyPush(opts: {
  workspaceId: string;
  sessionId: string;
  sessionName?: string;
  reason: string;
}): {
  workspaceId: string;
  sessionId: string;
  sessionName: string;
  label: string;
  kind: 'error';
  text: string;
  update: boolean;
  updateKey?: string;
  toast: true;
} {
  const trace = buildIntegrateFailNotify({
    sessionName: opts.sessionName,
    sessionId: opts.sessionId,
    reason: opts.reason
  });
  return {
    workspaceId: opts.workspaceId,
    sessionId: opts.sessionId,
    sessionName: trace.sessionName,
    label: trace.label,
    kind: 'error',
    text: trace.text,
    update: Boolean(trace.updateKey),
    ...(trace.updateKey ? { updateKey: trace.updateKey } : {}),
    toast: true
  };
}
