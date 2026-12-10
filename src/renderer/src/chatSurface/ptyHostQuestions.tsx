import { useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { IpcEventMap } from '../../../shared/ipcEvents';
import { AnimatedDetails } from '../components/AnimatedDetails';
import { ComposerInteractions } from './ComposerInteractions';
import { UserQuestionCard } from './guiApprovalCards';

type Records = IpcEventMap['pty:hostQuestions']['records'];
const empty: Records = [];

export function usePtyQuestions(sessionId: string, enabled: boolean): Records {
  const source = useMemo(() => {
    let records = empty;
    return {
      read: () => records,
      subscribe(changed: () => void) {
        if (!enabled) return () => {};
        let requested = true;
        const apply = (next: Records) => { records = next ?? empty; changed(); };
        const off = window.api.on('pty:hostQuestions', event => {
          if (event.sessionId !== sessionId) return;
          requested = false;
          apply(event.records);
        });
        void window.api.pty.hostQuestions?.(sessionId)?.then(next => {
          if (requested) apply(next);
        }).catch(error => console.error('Could not load terminal question records', error));
        return () => { requested = false; off(); };
      }
    };
  }, [sessionId, enabled]);
  return useSyncExternalStore(source.subscribe, source.read);
}

export function PtyQuestionsInput({ sessionId, records }: { sessionId: string; records: Records }) {
  return <ComposerInteractions scope={sessionId} messages={records}
    onRespond={({ questionId, action, answers }) => window.api.pty.answerHostQuestion(sessionId, questionId, action, answers)} />;
}

export function PtyQuestionsHistory({ sessionId, records }: { sessionId: string; records: Records }) {
  const { t } = useTranslation();
  const settled = records.filter(item => item.userQuestion.status !== 'pending');
  if (!settled.length) return null;
  const last = settled.at(-1)!.userQuestion;
  const label = last.status === 'timedOut' ? t(last.approval ? '未处理 · 已超时' : '未回答 · 已超时') :
    last.status === 'aborted' ? t('已取消') : t(last.approval ? '已处理' : '已回答');
  return <AnimatedDetails className="pty-question-history" summary={<>
    <span>{last.questions[0]?.question ?? t('待处理请求')}</span><small>{label}</small>
  </>}>
    <div className="pty-question-history-list">
      {settled.map(({ userQuestion }) => <UserQuestionCard key={userQuestion.questionId} sessionId={sessionId} card={userQuestion} />)}
    </div>
  </AnimatedDetails>;
}
