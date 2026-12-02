import React from 'react';
import { t } from '../../../shared/i18n';
import { parseWorkflowSchedule, WORKFLOW_LIMITS, type WorkflowScheduleSessionMode } from '../../../shared/workflow';
import { CustomSelect } from '../components/CustomSelect';

type IntervalUnit = 'm' | 'h';
export type WorkflowScheduleDraft =
  | { kind: 'none' | 'invalid' }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; weekdays: number[] }
  | { kind: 'interval'; amount: string; unit: IntervalUnit };

export type WorkflowScheduleError = { field: 'frequency' | 'interval' | 'weekday-1'; message: string };

const clockOptions = (length: number) => Array.from({ length }, (_, index) => {
  const time = String(index).padStart(2, '0');
  return { value: time, label: time };
});
const hours = clockOptions(24);
const minutes = clockOptions(60);

export function workflowScheduleDraft(raw: string): WorkflowScheduleDraft {
  if (!raw.trim()) return { kind: 'none' };
  const { schedule } = parseWorkflowSchedule(raw);
  if (schedule?.kind === 'daily' || schedule?.kind === 'weekly') return schedule;
  if (schedule?.kind === 'interval' && Number.isSafeInteger(schedule.intervalMinutes)) {
    const unit = /h$/i.test(raw.trim()) ? 'h' : 'm';
    return { kind: schedule.kind, amount: String(schedule.intervalMinutes / (unit === 'h' ? 60 : 1)), unit };
  }
  return { kind: 'invalid' };
}

export function encodeWorkflowSchedule(draft: WorkflowScheduleDraft): { schedule: string } | WorkflowScheduleError {
  if (draft.kind === 'none') return { schedule: '' };
  if (draft.kind === 'daily') return { schedule: `daily ${draft.time}` };
  if (draft.kind === 'weekly') {
    if (!draft.weekdays.length) return { field: 'weekday-1', message: t('请至少选择一个星期几。') };
    return { schedule: `weekly ${[...draft.weekdays].sort((a, b) => a - b).join(',')} ${draft.time}` };
  }
  if (draft.kind === 'interval') {
    const amount = draft.amount.trim();
    const interval = Number(amount) * (draft.unit === 'h' ? 60 : 1);
    if (!/^\d+$/.test(amount) || !Number.isSafeInteger(interval) || interval < WORKFLOW_LIMITS.minScheduleEveryMin) {
      const minimum = draft.unit === 'h' ? 1 : WORKFLOW_LIMITS.minScheduleEveryMin;
      return { field: 'interval', message: t('请输入不小于 {{n}} 的整数。', { n: minimum }) };
    }
    if (!Number.isSafeInteger(interval * 60_000)) return { field: 'interval', message: t('定时间隔过大，请缩短间隔。') };
    return { schedule: `every ${Number(amount)}${draft.unit}` };
  }
  return { field: 'frequency', message: t('现有规则无法识别，请重新选择定时频率。') };
}

export function WorkflowScheduleFields({ prefix, value, sessionMode, disabled, visible, error, onChange, onSessionModeChange }: {
  prefix: string;
  value: WorkflowScheduleDraft;
  sessionMode: WorkflowScheduleSessionMode;
  disabled: boolean;
  visible: boolean;
  error: WorkflowScheduleError | null;
  onChange: (value: WorkflowScheduleDraft) => void;
  onSessionModeChange: (value: WorkflowScheduleSessionMode) => void;
}): React.JSX.Element {
  const time = value.kind === 'daily' || value.kind === 'weekly' ? value.time : undefined;
  const bind = (field: string) => `${prefix}-${field}`;
  const errorId = bind('error');
  const weekdays = [[1, t('周一')], [2, t('周二')], [3, t('周三')], [4, t('周四')], [5, t('周五')], [6, t('周六')], [0, t('周日')]] as const;
  return <fieldset className="workflow-schedule-fields">
    <legend>{t('定时触发')}</legend>
    <div className="workflow-definition-field">
      <label htmlFor={bind('frequency')}>{t('定时频率')}</label>
      <CustomSelect id={bind('frequency')} ariaLabel={t('定时频率')} value={value.kind} placeholder={t('选择频率')}
        disabled={disabled} menuEnabled={visible} ariaInvalid={error?.field === 'frequency'}
        ariaDescribedBy={error?.field === 'frequency' ? errorId : undefined}
        options={[
          { value: 'none', label: t('不定时') }, { value: 'daily', label: t('每天') },
          { value: 'weekly', label: t('每周') }, { value: 'interval', label: t('固定间隔') }
        ]}
        onChange={kind => {
          if (kind === value.kind) return;
          if (kind === 'none') onChange({ kind });
          if (kind === 'daily') onChange({ kind, time: time ?? '09:00' });
          if (kind === 'weekly') onChange({ kind, time: time ?? '09:00', weekdays: [] });
          if (kind === 'interval') onChange({ kind, amount: '30', unit: 'm' });
        }} />
    </div>
    {value.kind === 'interval' && <fieldset className="workflow-schedule-pair">
      <legend>{t('运行间隔')}</legend>
      <div className="workflow-definition-field">
        <label htmlFor={bind('interval')} className="workflow-schedule-sr-only">{t('间隔时长')}</label>
        <input id={bind('interval')} name={bind('interval')} type="text" inputMode="numeric" value={value.amount} disabled={disabled}
          aria-invalid={error?.field === 'interval' || undefined} aria-describedby={error?.field === 'interval' ? errorId : undefined}
          onChange={event => onChange({ ...value, amount: event.target.value })} />
      </div>
      <CustomSelect id={bind('unit')} ariaLabel={t('时间单位')} value={value.unit} disabled={disabled} menuEnabled={visible}
        options={[{ value: 'm', label: t('分钟') }, { value: 'h', label: t('小时') }]}
        onChange={unit => { if (unit === 'm' || unit === 'h') onChange({ ...value, unit }); }} />
    </fieldset>}
    {(value.kind === 'daily' || value.kind === 'weekly') && <fieldset className="workflow-schedule-pair">
      <legend>{t('执行时间（本地时间）')}</legend>
      <CustomSelect id={bind('hour')} ariaLabel={t('执行小时')} value={value.time.slice(0, 2)} disabled={disabled} menuEnabled={visible}
        options={hours} onChange={hour => onChange({ ...value, time: `${hour}:${value.time.slice(3, 5)}` })} />
      <span aria-hidden="true">:</span>
      <CustomSelect id={bind('minute')} ariaLabel={t('执行分钟')} value={value.time.slice(3, 5)} disabled={disabled} menuEnabled={visible}
        options={minutes} onChange={minute => onChange({ ...value, time: `${value.time.slice(0, 2)}:${minute}` })} />
    </fieldset>}
    {value.kind === 'weekly' && <fieldset aria-describedby={error?.field === 'weekday-1' ? errorId : undefined}>
      <legend>{t('星期（可多选）')}</legend>
      <div className="workflow-schedule-weekdays">
        {weekdays.map(([day, label]) => <label key={day} className="workflow-schedule-weekday">
          <input id={bind(`weekday-${day}`)} name={bind('weekdays')} type="checkbox" className="workflow-schedule-sr-only"
            value={day} checked={value.weekdays.includes(day)} disabled={disabled}
            aria-invalid={day === 1 && error?.field === 'weekday-1' || undefined}
            aria-describedby={day === 1 && error?.field === 'weekday-1' ? errorId : undefined}
            onChange={event => onChange({ ...value, weekdays: event.target.checked
              ? [...value.weekdays, day] : value.weekdays.filter(item => item !== day) })} />
          <span>{label}</span>
        </label>)}
      </div>
    </fieldset>}
    {error && <p id={errorId} className="workflow-definition-error" role="alert">{error.message}</p>}
    {value.kind !== 'none' && value.kind !== 'invalid' && <div className="workflow-definition-field">
      <label htmlFor={bind('session')}>{t('定时会话')}</label>
      <CustomSelect id={bind('session')} ariaLabel={t('定时会话')} value={sessionMode} disabled={disabled} menuEnabled={visible}
        ariaDescribedBy={sessionMode === 'reuse' ? bind('reuse-hint') : undefined}
        options={[{ value: 'new', label: t('每次新建会话') }, { value: 'reuse', label: t('继续上次会话') }]}
        onChange={mode => { if (mode === 'new' || mode === 'reuse') onSessionModeChange(mode); }} />
      {sessionMode === 'reuse' && <small id={bind('reuse-hint')}>{t('每个智能体节点接续自己的上次定时会话，首次运行时新建。需要能恢复会话的 GUI Harness。')}</small>}
    </div>}
  </fieldset>;
}
