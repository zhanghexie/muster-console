import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiWidgetCard } from './UiWidgetCard';
import { localizeUiWidgetHostError } from '../../../shared/uiWidgetHostErrors';

/** UI-only transcript: reuse GUI cards, without chat or tool logs. */
export function UiSessionPage({ sessionId, visible, onDraft }: { sessionId: string; visible: boolean; onDraft?: (text: string) => void }): React.JSX.Element {
  const { t } = useTranslation();
  const [retry, setRetry] = React.useState(0);
  const root = React.useRef<HTMLDivElement>(null);
  const latest = React.useRef<string | null>(null);
  const initialScrolled = React.useRef<string | null>(null);
  const onSessionDraft = React.useCallback((ownerId: string, text: string) => {
    if (ownerId !== sessionId || !onDraft) throw new Error(t('找不到所属会话输入框'));
    onDraft(text);
  }, [sessionId, onDraft, t]);
  useIpcEvent('uiWidget:updated', event => {
    const path = event.path.replace(/\\/g, '/');
    if (path.split('/').slice(-3)[0] === sessionId) { latest.current = path; setRetry(value => value + 1); }
  });
  useIpcEvent('uiWidget:present', event => { if (event.sessionId === sessionId) setRetry(value => value + 1); });
  const query = useAsyncQuery([sessionId, retry], async () => ({ sessionId, widgets: (await window.api.uiWidgets.list(sessionId)).slice().sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })) }));
  const widgets = query.data?.sessionId === sessionId ? query.data.widgets : [];
  const error = query.error ? String((query.error as Error).message) : '';
  const attachCard = React.useCallback((node: HTMLDivElement | null) => {
    if (!node || !visible) return;
    const target = latest.current ?? (initialScrolled.current !== sessionId ? widgets.at(-1)?.path.replace(/\\/g, '/') : undefined);
    if (node.dataset.uiPath === target) { node.scrollIntoView?.({ block: 'start' }); latest.current = null; initialScrolled.current = sessionId; }
  }, [visible, sessionId, widgets]);
  return <div ref={root} className="ui-session-page" aria-label={t('交互 UI')} style={visible ? undefined : { display: 'none' }} aria-hidden={!visible} {...(visible ? {} : { inert: '' })}>
    {error ? <div role="alert">{localizeUiWidgetHostError(error)} <button type="button" className="ui-btn tiny" onClick={() => setRetry(value => value + 1)}>{t('重试')}</button></div> : null}
    {widgets.map(widget => <div ref={attachCard} key={widget.path} data-ui-path={widget.path.replace(/\\/g, '/')}>
      <UiWidgetCard match={{ path: widget.path, mode: 'inline' }} sessionPage presentationVisible={visible} onSessionDraft={onSessionDraft}/>
    </div>)}
  </div>;
}
