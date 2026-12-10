import React, { useCallback, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatLlmConfigJson, parseLlmConfigJson } from '../../../../shared/llmConfigJson';
import type { LlmConfig } from '../../../../shared/types';
import { AppConfirmDialog } from '../AppConfirmDialog';

export function LlmConfigJsonEditor({ value, onApply }: {
  value: LlmConfig;
  onApply: (next: LlmConfig) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const formId = useId();
  const inputId = useId();
  const labelId = useId();
  const hintId = useId();
  const errorId = useId();
  const input = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const attachInput = useCallback((node: HTMLTextAreaElement | null) => {
    input.current = node;
    if (node) queueMicrotask(() => {
      if (node.isConnected && !node.closest('[inert]')) node.focus();
    });
  }, []);

  return <>
    <button type="button" className="btn tiny" onClick={() => {
      setError('');
      setDraft(formatLlmConfigJson(value));
    }}>{t('编辑配置 JSON')}</button>
    <AppConfirmDialog open={draft !== null} title={t('模型配置 JSON')}
      confirmLabel={t('应用到草稿')} formId={formId} className="llm-json-editor"
      onCancel={() => setDraft(null)}
      content={<form id={formId} className="llm-json-form" aria-labelledby={labelId} onSubmit={event => {
        event.preventDefault();
        if (draft === null) return;
        try {
          onApply(parseLlmConfigJson(draft, value, 'settings'));
          setDraft(null);
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
          input.current?.focus();
        }
      }}>
        <label id={labelId} htmlFor={inputId}>{t('供应商、模型和默认项')}</label>
        <p id={hintId}>{t('API Key 以掩码显示，保留掩码可继续使用原密钥。应用到草稿后，点击设置页底部的保存。')}</p>
        <textarea ref={attachInput} id={inputId} name="modelConfigJson" className="ui-input s-input" rows={14}
          value={draft ?? ''} spellCheck={false} autoComplete="off" autoCapitalize="off"
          aria-invalid={!!error} aria-describedby={error ? hintId + ' ' + errorId : hintId}
          onChange={event => { setDraft(event.target.value); setError(''); }} />
        {error && <p id={errorId} className="llm-json-error" role="alert">{error}</p>}
      </form>} />
  </>;
}
