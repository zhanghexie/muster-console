import { MarkdownBody } from './MarkdownBody';
import { useTranslation } from 'react-i18next';
import { distinctReadMail, EVENT_NOTIFICATION_SUBJECT_PREFIX, readMailBodyRef, type ReadMailPresentation } from '../../../shared/mailReadPresentation';
import { DEFAULT_SUBAGENT_CHARACTER_ID, getSubagentCharacter, type SourceAgentIdentity } from '../../../shared/subagentCharacters';
import { ChatMessageAvatar } from './ChatMessageAvatar';
import { subagentAvatarUrl } from '../subagentAvatars';
import { mailActivityKey, type MailActivity, type MailBodyRef } from '../../../shared/mailActivity';
import { useRef, useState } from 'react';
import { useIntersectionVisibility } from '../hooks/useIntersectionVisibility';

const pendingBodies = new Map<string, Promise<string | null>>();

function loadMailBody(key: string, source: MailBodyRef): Promise<string | null> {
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

function MailLetterCard({ identity, heading, text, readKey, sentKey, partial, source }: {
  identity?: SourceAgentIdentity;
  heading: string;
  text: string;
  readKey?: string;
  sentKey?: string;
  partial: boolean;
  source?: MailBodyRef;
}) {
  const { t } = useTranslation();
  const node = useRef<HTMLElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; text: string | null }>();
  const loading = useRef<string>();
  const key = source ? JSON.stringify([source.mailboxWorkspaceId, source.messageId, source.from]) : '';
  const current = loaded?.key === key ? loaded : undefined;
  useIntersectionVisibility(node, partial && !!source && !current, visible => {
    if (!visible || !source || loading.current === key) return;
    loading.current = key;
    void loadMailBody(key, source).then(body => {
      if (loading.current !== key) return;
      loading.current = undefined;
      setLoaded({ key, text: typeof body === 'string' ? body : null });
    });
  }, '200px');
  const status = partial && (!source || current?.text === null)
    ? t('完整信件正文暂不可用')
    : partial && !current ? t('正在读取信件正文…') : undefined;
  return <article ref={node} className="chat-msg assistant is-left-aligned is-avatarless"
    data-mail-letter="" data-mail-read={readKey} data-mail-sent={sentKey}>
    <div className="chat-msg-col">
      <div className="chat-body"><div className="chat-text read-mail-letter">
        <header className="read-mail-letter-heading">
          {identity ? <ChatMessageAvatar sender="agent"
            face={{ type: 'image', shape: 'circle', value: subagentAvatarUrl(identity.characterId ?? DEFAULT_SUBAGENT_CHARACTER_ID) }}
            label={identity.name} /> : <MailLetterMark />}
          <span>{heading}</span>
        </header>
        <MarkdownBody className="read-mail-letter-body" text={current?.text ?? text} displayOnly />
      </div></div>
      {status && <div className="chat-role" role="status">{status}</div>}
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
    if (sessionId.startsWith('orchestrator:') && name === t('调度', { lng: 'zh-CN' })) sender = t('调度');
    else if (character && name.startsWith(character.name + ' · ')) {
      sender = t(character.name) + name.slice(character.name.length);
    }
    const subject = page.subject && page.hostEvent
      ? t('事件通知：{{kind}}', { kind: page.subject.slice(EVENT_NOTIFICATION_SUBJECT_PREFIX.length) }) : page.subject;
    return <MailLetterCard key={page.key} readKey={page.key} identity={{ ...page.sender, name: sender }} text={page.text}
      partial={page.offset > 0 || page.nextOffset != null} source={readMailBodyRef(page)}
      heading={[sender, t('来信'), subject].filter(Boolean).join(' · ')} />;
  })}</>;
}

export function SentMailCard({ letter }: { letter: MailActivity }) {
  const { t } = useTranslation();
  const recipient = letter.to.startsWith('orchestrator:') ? t('调度') : letter.toName || letter.to;
  return <MailLetterCard sentKey={mailActivityKey(letter)}
    text={letter.text} partial={letter.totalChars > letter.text.length}
    source={{ mailboxWorkspaceId: letter.mailboxWorkspaceId, messageId: letter.id, from: letter.from }}
    heading={[t('已发送'), `${t('收件人')} ${recipient}`, letter.subject].filter(Boolean).join(' · ')} />;
}
