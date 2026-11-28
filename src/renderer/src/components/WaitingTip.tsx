import React from 'react';
import { useTranslation } from 'react-i18next';
import { useRotatingWaitingTip } from '../waitingTips';
import { WaitingActivityIcon } from './ActivityIcons';

/** Display-only: never added to the message or model context. */
export function WaitingTip(): React.JSX.Element {
  const { i18n, t } = useTranslation();
  const tip = useRotatingWaitingTip();
  const text = tip ? (i18n.resolvedLanguage?.startsWith('en') ? tip.en : tip['zh-CN']) : '';
  const label = t('努力工作中');
  return <div className="chat-pending-lite waiting-tip" role="status" aria-live="off" aria-label={text ? `${label} · Tips：${text}` : label}>
    <WaitingActivityIcon />
    <span className="waiting-tip-working" aria-hidden="true">{label}</span>
    {text ? <><span className="waiting-tip-separator" aria-hidden="true">·</span><span className="waiting-tip-label" aria-hidden="true">Tips</span><span className="waiting-tip-text" title={text} aria-hidden="true">{text}</span></> : null}
  </div>;
}
