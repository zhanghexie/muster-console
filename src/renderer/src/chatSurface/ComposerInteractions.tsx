import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatHumanCountdown, isApprovalPending, type HumanInteraction, type HumanInteractionMessage
} from '../../../shared/humanInteraction';
import { IconChevronDown, IconChevronRight } from '../components/icons';
import { usePresence, usePresenceValue } from '../components/motion';
import { isWebGateway } from '../webGatewayEnvironment';
import { ApprovalCard, DispatchUserQuestionCard, UserQuestionCard, type UserQuestionRespondArgs } from './guiApprovalCards';

function subscribeToSeconds(notify: () => void): () => void {
  const timer = setInterval(notify, 250);
  return () => clearInterval(timer);
}

const subscribeNever = () => () => {};

function requestKey(item: HumanInteraction): string {
  return item.kind === 'approval' ? item.card.approvalId : item.card.questionId;
}

function PendingCard({ item, scope, scheduler, disabled, visible, onRespond }: {
  item: HumanInteraction; scope: string; scheduler: boolean; disabled: boolean; visible: boolean;
  onRespond?: (args: UserQuestionRespondArgs) => Promise<{ ok: boolean }>;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const contentId = useId();
  const deadline = item.card.deadlineAt;
  const remaining = useSyncExternalStore(visible && deadline !== undefined ? subscribeToSeconds : subscribeNever,
    () => deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
  const locked = disabled || remaining === 0 || (item.kind === 'question' && item.card.localOnly === true && isWebGateway());
  const detail = usePresence(expanded);
  const title = item.kind === 'approval' ? item.card.toolName : item.card.questions[0]?.question;
  const approval = item.kind === 'approval' || item.card.approval;
  const Chevron = expanded ? IconChevronDown : IconChevronRight;
  return <div className="composer-request" hidden={!visible}>
    <button type="button" className="composer-request-summary" aria-expanded={expanded} aria-controls={contentId}
      onClick={() => setExpanded(!expanded)}>
      <span className="composer-request-title">
        <span>{t(approval ? '待审批' : '待回答')}</span>
        {title ? <strong title={title}>{title}</strong> : null}
      </span>
      {remaining !== undefined ? <span role="timer" className="composer-request-countdown">
        {t('剩余 {{time}}', { time: formatHumanCountdown(remaining) })}
      </span> : null}
      <Chevron size={14} />
    </button>
    <div id={contentId} className={`acc${expanded && detail.stage === 'in' ? ' is-open' : ''}`}
      hidden={!detail.mounted} {...detail.spread} {...(!expanded ? { inert: '' } : {})}>
      <div className="acc-body">
        <div className="composer-request-content">
          {item.kind === 'approval' ? <ApprovalCard sessionId={scope} approval={item.card} disabled={locked} /> :
            scheduler ? <DispatchUserQuestionCard workspaceId={scope} card={item.card} disabled={locked} embedded /> :
              <UserQuestionCard sessionId={scope} card={item.card} onRespond={onRespond} disabled={locked} embedded />}
          {item.kind === 'question' && item.card.localOnly && isWebGateway() ?
            <p>{t('请在宿主电脑上处理此审批')}</p> : null}
        </div>
      </div>
    </div>
  </div>;
}

export function ComposerInteractions({ messages, scope, scheduler = false, disabled = false, onRespond }: {
  messages: readonly HumanInteractionMessage[];
  scope: string;
  scheduler?: boolean;
  disabled?: boolean;
  onRespond?: (args: UserQuestionRespondArgs) => Promise<{ ok: boolean }>;
}) {
  const { t } = useTranslation();
  const [preferred, setPreferred] = useState<string>();
  const pending = useMemo(() => {
    const items: HumanInteraction[] = [];
    for (const message of messages) {
      if (message.approval && isApprovalPending(message.approval)) items.push({ kind: 'approval', card: message.approval });
      if (message.userQuestion?.status === 'pending') items.push({ kind: 'question', card: message.userQuestion });
    }
    return items;
  }, [messages]);
  const { presence, value } = usePresenceValue(pending.length ? pending : null);
  if (!presence.mounted || !value) return null;
  const selected = Math.max(0, value.findIndex(item => requestKey(item) === preferred));
  const exiting = !pending.length;
  return <section className="composer-requests mp-pop" aria-label={t('待处理请求')} {...presence.spread}
    {...(exiting ? { inert: '', 'aria-hidden': true } : {})}>
    {value.length > 1 ? <nav className="composer-request-nav" aria-label={t('待处理请求')}>
      <span>{t('{{count}} 条待处理请求', { count: value.length })}</span>
      <button type="button" className="ui-btn tiny" disabled={selected === 0}
        onClick={() => setPreferred(requestKey(value[selected - 1]!))}>{t('上一条')}</button>
      <button type="button" className="ui-btn tiny" disabled={selected >= value.length - 1}
        onClick={() => setPreferred(requestKey(value[selected + 1]!))}>{t('下一条')}</button>
    </nav> : null}
    {value.map((item, index) => <PendingCard key={requestKey(item)} item={item} scope={scope} scheduler={scheduler}
      disabled={disabled || exiting} visible={index === selected} onRespond={onRespond} />)}
  </section>;
}
