/**
 * 手机 Web PTY 会话的回复、宿主提问和历史记录。
 */
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppLogo } from '../components/AppLogo';
import { PtyQuestionsHistory, PtyQuestionsInput, usePtyQuestions } from '../chatSurface/ptyHostQuestions';

export function MobilePtyReply(props: { sessionId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const questions = usePtyQuestions(props.sessionId, true);

  const submit = useCallback(async (): Promise<void> => {
    const task = text.trim();
    if (!task || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await window.api.sessions.sendMessage({ sessionId: props.sessionId, text: task });
      if (!res.ok) {
        setNote(res.message);
        return;
      }
      setText('');
      setNote(t('已保存到会话信箱，空闲后读取'));
    } catch (e) {
      setNote((e as Error).message || t('发送失败'));
    } finally {
      setBusy(false);
    }
  }, [busy, props.sessionId, t, text]);

  return (
    <div className="ma-pty-reply">
      <div className="empty-hint chat-welcome">
        <div className="empty-logo" aria-hidden>
          <AppLogo size={40} />
        </div>
        {t('终端输出可在电脑端查看。回复 Worker 会存入会话信箱。')}
      </div>
      <PtyQuestionsHistory sessionId={props.sessionId} records={questions} />
      {note ? (
        <div className="ma-pty-reply-note" role="status">
          {note}
        </div>
      ) : null}
      <div className="ma-pty-reply-bar">
        <PtyQuestionsInput sessionId={props.sessionId} records={questions} />
        <textarea
          className="ma-pty-reply-input"
          rows={3}
          value={text}
          disabled={busy}
          placeholder={t('回复 Worker…')}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="button"
          className="ma-pty-reply-send"
          disabled={busy || !text.trim()}
          onClick={() => void submit()}
        >
          {busy ? t('发送中…') : t('发送')}
        </button>
      </div>
    </div>
  );
}
