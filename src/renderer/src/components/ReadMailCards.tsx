import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { mailActivityKey, type MailActivity, type MailBodyRef } from '../../../shared/mailActivity';
import { distinctReadMail, EVENT_NOTIFICATION_SUBJECT_PREFIX, readMailBodyRef, type ReadMailPresentation } from '../../../shared/mailReadPresentation';
import { DEFAULT_SUBAGENT_CHARACTER_ID, getSubagentCharacter, type SourceAgentIdentity } from '../../../shared/subagentCharacters';
import { HOST_AVATAR_FACE } from '../../../shared/userAvatar';
import { subagentAvatarUrl } from '../subagentAvatars';
import { ChatDisclosure } from './ChatDisclosure';
import { ChatMessageAvatar } from './ChatMessageAvatar';
import { notifyMailExpansion } from './envelope/mailExpansion';
import { MarkdownBody } from './MarkdownBody';

const pendingBodies = new Map<string, Promise<string | null>>();

function loadMailBody(source: MailBodyRef): Promise<string | null> {
  const key = JSON.stringify([source.mailboxWorkspaceId, source.messageId, source.from]);
  const pending = pendingBodies.get(key);
  if (pending) return pending;
  const request = Promise.resolve().then(() => window.api.sessions.readMailBody(source))
    .catch(() => null).finally(() => pendingBodies.delete(key));
  pendingBodies.set(key, request);
  return request;
}

function MailLetterMark() {
  return <svg className="read-mail-letter-mark" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="3" y="5" width="18" height="14" rx="1" /><path d="m3 6 9 7 9-7" />
  </svg>;
}

function MailLetterCard({ sender, peer, subject, text, readKey, sentKey, partial, source }: {
  sender?: SourceAgentIdentity;
  peer: string;
  subject?: string;
  text: string;
  readKey?: string;
  sentKey?: string;
  partial: boolean;
  source?: MailBodyRef;
}) {
  const { t, i18n } = useTranslation();
  // The keyed row keeps a successful read across toggles. A failed read can be retried on reopen.
  const [fullBody, setFullBody] = useState<string | null>();
  function openLetter() {
    if (!source) return;
    notifyMailExpansion({ direction: sender ? 'receive' : 'send', source });
    if (!partial || typeof fullBody === 'string') return;
    setFullBody(undefined);
    void loadMailBody(source).then(body => setFullBody(typeof body === 'string' ? body : null));
  }
  const loading = partial && !!source && fullBody === undefined;
  const unavailable = partial && (!source || fullBody === null);
  const suffix = sender && !i18n.resolvedLanguage?.startsWith('en');
  const fromHost = sender?.sessionId === 'host';
  return <article className="chat-msg assistant is-left-aligned is-avatarless"
    data-mail-letter="" data-mail-read={readKey} data-mail-sent={sentKey}>
    <div className="chat-msg-col">
      <ChatDisclosure className="read-mail-disclosure" bodyClassName="read-mail-letter"
        label={subject || peer} onOpen={openLetter} summary={<>
          {sender ? <ChatMessageAvatar decorative sender={fromHost ? 'host' : 'agent'}
            face={fromHost ? HOST_AVATAR_FACE : {
              type: 'image', shape: 'circle', value: subagentAvatarUrl(sender.characterId ?? DEFAULT_SUBAGENT_CHARACTER_ID)
            }}
            label={peer} /> : <MailLetterMark />}
          {!suffix && <span>{sender ? t('来信') : t('已发给')} </span>}
          <span className="read-mail-peer" title={peer}>{peer}</span>
          {suffix && <span> {t('来信')}</span>}
        </>}>
        {subject && <h3 className="read-mail-subject">{subject}</h3>}
        {(loading || unavailable) && <div className="read-mail-status" role="status">
          {loading ? t('正在读取信件正文…') : t('完整信件正文暂不可用')}
        </div>}
        {!loading && <MarkdownBody className="read-mail-letter-body" text={fullBody ?? text} displayOnly />}
      </ChatDisclosure>
    </div>
  </article>;
}

export function ReadMailCards({ pages }: { pages: ReadMailPresentation[] }) {
  const { t } = useTranslation();
  return <>{distinctReadMail(pages).map(page => {
    const { sessionId, characterId, name } = page.sender;
    const character = getSubagentCharacter(characterId);
    // Only localize the built-in prefix of a composed Worker name. A bare name
    // can be a user's choice even when it matches a character in the catalog.
    let sender = name;
    if (sessionId === 'host' && (name === 'host' || name === t('宿主', { lng: 'zh-CN' }))) sender = t('宿主');
    else if (sessionId.startsWith('orchestrator:') && name === t('调度', { lng: 'zh-CN' })) sender = t('调度');
    else if (character && name.startsWith(character.name + ' · ')) {
      sender = t(character.name) + name.slice(character.name.length);
    }
    const subject = page.subject && page.hostEvent
      ? t('事件通知：{{kind}}', { kind: page.subject.slice(EVENT_NOTIFICATION_SUBJECT_PREFIX.length) }) : page.subject;
    return <MailLetterCard key={page.key} readKey={page.key} sender={page.sender} peer={sender} subject={subject}
      text={page.text} partial={page.offset > 0 || page.nextOffset != null} source={readMailBodyRef(page)} />;
  })}</>;
}

export function SentMailCard({ letter }: { letter: MailActivity }) {
  const { t } = useTranslation();
  const recipient = letter.to.startsWith('orchestrator:') ? t('调度') : letter.toName || letter.to;
  const key = mailActivityKey(letter);
  return <MailLetterCard key={key} sentKey={key} peer={recipient} subject={letter.subject}
    text={letter.text} partial={letter.totalChars > letter.text.length}
    source={{ mailboxWorkspaceId: letter.mailboxWorkspaceId, messageId: letter.id, from: letter.from }} />;
}
