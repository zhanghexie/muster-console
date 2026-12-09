import { memo, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatChatTimeLabel } from '../../../shared/chatTime';
import type { MailActivity } from '../../../shared/mailActivity';
import { IconChevronDown } from '../components/icons';
import { MarkdownBody } from '../components/MarkdownBody';
import { usePresence } from '../components/motion';
import { MailLetterMark } from '../components/ReadMailCards';
import { getSentMailPreviews, sentMailKey, subscribeSentMailPreviews } from './sentMailStore';

function MailDisclosure({ summary, summaryClass, children }: {
  summary: ReactNode;
  summaryClass: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const presence = usePresence(open);
  return <>
    <button type="button" className={summaryClass} aria-expanded={open}
      aria-controls={presence.mounted ? id : undefined} onClick={() => setOpen(value => !value)}>
      {summary}
      <IconChevronDown size={14} className="sent-mail-chevron" />
    </button>
    {presence.mounted && <div id={id} className="mp-panel" {...presence.spread}
      aria-hidden={!open || undefined} {...(!open ? { inert: '' } : {})}>
      {children}
    </div>}
  </>;
}

function SentMailCard({ letter }: { letter: MailActivity }) {
  const { t } = useTranslation();
  const recipient = letter.to.startsWith('orchestrator:') && letter.toName === '调度'
    ? t('调度') : letter.toName || letter.to;
  const date = new Date(letter.ts);
  return <article className="sent-mail-card">
    <MailDisclosure summaryClass="read-mail-letter-heading sent-mail-summary" summary={<>
      <MailLetterMark />
      <span className="sent-mail-summary-copy">
        <span>
          <strong>{t('已发送')}</strong> · {t('收件人')} {recipient}
          {letter.totalChars > letter.text.length && <> · {t('信件节选')}</>}
        </span>
        {letter.subject && <span className="sent-mail-subject">{letter.subject}</span>}
      </span>
      <time dateTime={date.toISOString()} title={date.toLocaleString()}>{formatChatTimeLabel(letter.ts)}</time>
    </>}>
      <div className="sent-mail-content">
        <MarkdownBody className="read-mail-letter-body" text={letter.text} displayOnly />
      </div>
    </MailDisclosure>
  </article>;
}

export const SentMailHistory = memo(function SentMailHistory({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const previews = useSyncExternalStore(subscribeSentMailPreviews, getSentMailPreviews);
  const letters = previews.filter(letter => letter.from === sessionId);
  const latest = letters.at(-1);
  if (!latest) return null;
  return <section className="sent-mail-history" aria-label={t('已发送邮件')}>
    {letters.length > 1 && <MailDisclosure summaryClass="chat-clip-more-btn sent-mail-earlier"
      summary={t('更早的已发送邮件（{{count}}）', { count: letters.length - 1 })}>
      <div className="sent-mail-history sent-mail-earlier-list">
        {letters.slice(0, -1).map(letter => <SentMailCard key={sentMailKey(letter)} letter={letter} />)}
      </div>
    </MailDisclosure>}
    <SentMailCard key={sentMailKey(latest)} letter={latest} />
  </section>;
});
