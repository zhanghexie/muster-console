import { useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { requestFieldsIssue, type RequestFields, type ThinkingFields } from '../../../../shared/modelRequestFields';

type Field = 'requestFields' | 'thinkingFields';
export interface RequestFieldsDraft {
  requestFields?: string;
  thinkingFields?: string;
  invalidField?: Field;
}

function parse(text?: string) {
  if (!text?.trim()) return;
  try { return JSON.parse(text); } catch { return null; }
}

export function readRequestFields(draft: RequestFieldsDraft) {
  const requestFields: RequestFields | undefined = parse(draft.requestFields);
  const thinkingFields: ThinkingFields | undefined = parse(draft.thinkingFields);
  const invalidField: Field | undefined = requestFields !== undefined && requestFieldsIssue(requestFields) ? 'requestFields'
    : thinkingFields !== undefined && requestFieldsIssue(thinkingFields, true) ? 'thinkingFields' : undefined;
  return { invalidField, requestFields, thinkingFields };
}

export function ModelRequestFields({ draft, api, onChange }: {
  draft: RequestFieldsDraft;
  api?: string;
  onChange: (field: Field, text: string) => void;
}) {
  const { t } = useTranslation();
  const google = api === 'google-generative-ai' || api === 'google-vertex';
  const responses = api === 'openai-responses' || api === 'azure-openai-responses';
  const prefix = useId();
  const invalid = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (draft.invalidField) invalid.current?.focus();
  }, [draft.invalidField]);
  const issue = draft.invalidField && requestFieldsIssue(parse(draft[draft.invalidField]), draft.invalidField === 'thinkingFields');
  const message = issue === 'levels' ? t('请填写 1 至 32 个档位，每档对应一个 JSON 对象。档名用小写字母开头，可含数字、下划线和短横线。')
    : issue === 'reserved' ? t('请移除保留字段。模型、对话、工具、流式开关和凭证由应用管理。')
    : issue === 'size' ? t('请将 JSON 缩短到 32,768 个字符以内。')
    : t('请填写有效的 JSON 对象，或留空以恢复默认。');
  return <>
    {(['requestFields', 'thinkingFields'] as const).map(field => {
      const id = prefix + field;
      const fixed = field === 'requestFields';
      const error = draft.invalidField === field;
      return <div key={field} className="llm-dialog-field">
        <label className="llm-dialog-label" htmlFor={id}>{fixed ? t('固定请求字段（JSON）') : t('按思考档位发送（JSON）')}</label>
        <textarea id={id} className="llm-field-input llm-request-fields" rows={fixed ? 2 : 3}
          ref={error ? invalid : undefined} spellCheck={false} autoCapitalize="off"
          aria-invalid={error || undefined} aria-describedby={id + '-hint' + (error ? ' ' + id + '-error' : '')}
          placeholder={fixed ? (google ? '{"generationConfig":{"temperature":0.5}}' : '{"temperature":0.5}')
            : google ? '{"high":{"generationConfig":{"thinkingConfig":{"thinkingLevel":"HIGH"}}}}'
            : responses ? '{"low":{"reasoning":{"effort":"low"}},\n "high":{"reasoning":{"effort":"high"}}}'
            : api === 'anthropic-messages' ? '{"high":{"thinking":{"type":"enabled","budget_tokens":8192}}}'
            : '{"low":{"reasoning_effort":"low"},\n "high":{"reasoning_effort":"high"}}'}
          value={draft[field] ?? ''} onChange={e => onChange(field, e.target.value)} />
        <span id={id + '-hint'} className="llm-request-hint">{fixed
          ? t('每次合并到请求体。嵌套对象逐层合并，null 删除字段。请勿填写密钥。')
          : t('档名将替代自动档位。选中后覆盖固定字段，跟随默认时只发固定字段。')}</span>
        {error && <span id={id + '-error'} role="alert" className="llm-request-error">{message}</span>}
      </div>;
    })}
  </>;
}
