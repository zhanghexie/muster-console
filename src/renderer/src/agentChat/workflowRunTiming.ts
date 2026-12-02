import { getResolvedLocale, t } from '../../../shared/i18n';
import type { WorkflowRunView } from '../../../shared/workflow';

type DurationUnit = 'hours' | 'minutes' | 'seconds' | 'milliseconds';
type Duration = Partial<Record<DurationUnit, number>>;

export function workflowRunTiming(run: WorkflowRunView): string {
  const elapsedMs = Math.max(0, run.elapsedMs ?? (run.endedAt ?? run.updatedAt) - run.startedAt);
  const seconds = Math.round(elapsedMs / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const duration: Duration = elapsedMs < 1000 ? { milliseconds: Math.round(elapsedMs) } : {
    ...(hours > 0 ? { hours } : {}), ...(minutes > 0 ? { minutes } : {}), seconds: seconds % 60
  };
  const locale = getResolvedLocale();
  const { DurationFormat } = Intl as typeof Intl & {
    DurationFormat?: new (locale: string, options: { style: 'short'; millisecondsDisplay?: 'always' }) => {
      format: (d: Duration) => string;
    };
  };
  const elapsed = DurationFormat ? new DurationFormat(locale, {
    style: 'short', ...(elapsedMs < 1000 ? { millisecondsDisplay: 'always' } : {})
  }).format(duration) :
    Object.entries(duration).map(([unit, value]) => new Intl.NumberFormat(locale, {
      style: 'unit', unit: unit.slice(0, -1), unitDisplay: 'short'
    }).format(value)).join(' ');
  return t('派活 {{d}} · 耗时 {{duration}}', { d: run.delegates, duration: elapsed });
}
