import React, { useState } from 'react';
import { t } from '../../../shared/i18n';
import type { WorkflowRunView } from '../../../shared/workflow';
import { ErrorTip } from '../components/ErrorTip';

export function WorkflowAskForm({ workspaceId, run, onChanged }: {
  workspaceId: string;
  run: WorkflowRunView;
  onChanged: () => void;
}): React.JSX.Element {
  const ask = run.pendingAsk!;
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (answer: string | string[]): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await window.api.workflow.answer(workspaceId, run.runId, ask.askId, answer);
      onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  return <div className="wf-ask is-human">
    <div className="wf-ask-q">{ask.question}</div>
    {ask.options?.length ? <div className={`wf-ask-options${ask.multi ? ' is-multi' : ''}`}>
      {ask.options.map(option => ask.multi ? <label className="wf-check" key={option}>
        <input type="checkbox" checked={picked.includes(option)} disabled={busy}
          onChange={event => setPicked(current => event.target.checked ? [...current, option] : current.filter(item => item !== option))} />{option}
      </label> : <button type="button" className="bg-btn" key={option} disabled={busy} onClick={() => void submit(option)}>{option}</button>)}
    </div> : null}
    {ask.multi && <button type="button" className="bg-btn" disabled={busy || picked.length === 0} onClick={() => void submit(picked)}>{t('提交')}</button>}
    {error && <ErrorTip message={error} />}
  </div>;
}
