import React, { useId, useState } from 'react';
import { t } from '../../../shared/i18n';
import type { WorkflowGraphDefinition } from '../../../shared/workflowGraph';
import { CustomSelect } from '../components/CustomSelect';

export type WorkflowInput = NonNullable<WorkflowGraphDefinition['inputs']>[number];
export type WorkflowInputDraft = Record<string, string | null>;

function inputText(input: WorkflowInput): string | undefined {
  if (input.default === undefined) return undefined;
  return input.type === 'json' ? JSON.stringify(input.default, null, 2) : String(input.default);
}

export function parseInputDraft(input: WorkflowInput, raw: string): unknown {
  if (input.type === 'string') return raw;
  if (input.type === 'boolean') return raw === 'true';
  if (input.type === 'number') {
    const value = Number(raw);
    if (raw.trim() && Number.isFinite(value)) return value;
    throw new Error(t('请输入有效数字'));
  }
  try { return JSON.parse(raw) as unknown; }
  catch { throw new Error(t('请输入有效 JSON')); }
}

export function WorkflowInputFields({ inputs, mode, values, errors, busy, onChange }: {
  inputs: WorkflowInput[];
  mode: 'default' | 'run';
  values: WorkflowInputDraft;
  errors: Record<string, string>;
  busy: boolean;
  onChange: (name: string, value: string | null) => void;
}): React.JSX.Element {
  const prefix = useId();
  const [filter, setFilter] = useState('');
  const search = mode === 'default' && inputs.length > 6;
  const matches = search ? inputs.filter(input => input.name.toLowerCase().includes(filter.toLowerCase()) || (Object.hasOwn(errors, input.name) && !!errors[input.name])) : inputs;
  const types = { string: t('文本'), number: t('数字'), boolean: t('布尔值'), json: 'JSON' };
  return <div className="workflow-definition-fields">
    {search && <div className="workflow-definition-field"><input type="search" aria-label={t('查找参数')} placeholder={t('查找参数')} value={filter} onChange={event => setFilter(event.target.value)} /></div>}
    {!matches.length && <small>{t('没有匹配的参数')}</small>}
    {matches.map(input => {
      const id = `${prefix}-${input.name}`;
      const suppliedDefault = inputText(input);
      const raw = Object.hasOwn(values, input.name) ? values[input.name] : mode === 'default' ? suppliedDefault : undefined;
      const error = Object.hasOwn(errors, input.name) ? errors[input.name] : undefined;
      const hint = mode === 'run' && suppliedDefault !== undefined ? t('默认值 {{value}}', { value: suppliedDefault || '""' })
        : input.required ? t('必填参数') : null;
      const empty = mode === 'run' && suppliedDefault !== undefined ? t('使用默认值') : t('未设置');
      const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
      const valueProps = { id, name: input.name, disabled: busy, 'aria-invalid': !!error || undefined, 'aria-describedby': describedBy, value: raw ?? '' };
      const change = (value: string) => onChange(input.name, value === '' && input.type !== 'string' ? null : value);
      return <div className="workflow-definition-field" key={input.name}>
        <div className="workflow-definition-label-row">
          <label htmlFor={id} data-workflow-input={input.name}>{input.name}</label>
          <small className="workflow-parameter-type">{types[input.type]}</small>
          {input.type !== 'boolean' && raw != null && <button type="button" className="bg-btn ghost" disabled={busy}
            aria-label={t('清除 {{name}}', { name: input.name })} onClick={() => onChange(input.name, null)}>{mode === 'default' ? t('移除默认值') : t('清除')}</button>}
        </div>
        {input.type === 'boolean' ? <CustomSelect id={id} ariaLabel={input.name} value={raw ?? ''} disabled={busy}
          ariaInvalid={!!error} ariaDescribedBy={describedBy} onChange={change}
          options={[{ value: '', label: empty }, { value: 'true', label: t('是') }, { value: 'false', label: t('否') }]} />
          : input.type === 'json' ? <textarea {...valueProps} onChange={event => change(event.target.value)} spellCheck={false} rows={3} />
          : <input {...valueProps} type="text" inputMode={input.type === 'number' ? 'decimal' : undefined}
              onChange={event => change(event.target.value)} />}
        {hint && <small id={`${id}-hint`}>{hint}</small>}
        {error && <small id={`${id}-error`} className="workflow-definition-error">{error}</small>}
      </div>;
    })}
  </div>;
}
