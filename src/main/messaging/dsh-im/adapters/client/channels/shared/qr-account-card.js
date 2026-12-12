import * as React from 'react';
import { ConnectionError } from '../../connection-error.js';
import { BotName } from '../../bot-alias.js';
import { AccountSettingsToggle, CollapsibleAccountSection } from './collapsible-account.js';
import { h, localizeTemplate } from '../../i18n.js';
import { BotStatusMeta, ChannelListHeading, LastMessageErrorSummary } from '../../channel-card-meta.js';

export const Button = React.forwardRef(function Button({ children, kind = 'secondary', className = '', ...props }, ref) {
  return h('button', {
    ...props,
    ref,
    type: 'button',
    className: `ddt-button ${className}`.trim(),
    'data-kind': kind,
  }, children);
});

function checkedTime(value) {
  if (!value) return '尚未检查';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(new Date(value));
  } catch {
    return '刚刚';
  }
}

function RemoveConfirmation({ warning, account, busy, onConfirm, onCancel }) {
  return h('div', { className: 'ddt-confirm dim-confirm', role: 'alertdialog' },
    h('strong', null, localizeTemplate('从 Muster 移除“{name}”？', { name: account.bot.name })),
    h('p', null, warning),
    h('div', { className: 'ddt-actions dim-viewActions' },
      h(Button, { onClick: onCancel, disabled: busy }, '保留机器人'),
      h(Button, { kind: 'danger', onClick: onConfirm, disabled: busy }, busy ? '正在移除…' : '确认移除接入')));
}

export function QrAccountCard({
  brand,
  account,
  busy,
  feedback,
  removing,
  onReconnect,
  onAliasSave,
  onRequestRemove,
  onConfirmRemove,
  onCancelRemove,
}) {
  const tone = account.connected ? 'success' : account.state === 'error' ? 'error' : 'warning';
  const stateLabel = account.connected ? '运行正常' : account.state === 'connecting' ? '正在连接' : '连接未就绪';
  const summary = account.error?.message ?? (account.connected ? null : account.health.summary);
  return h('article', { className: 'ddt-card dim-botCard', 'data-bot-id': account.botId },
    h('div', { className: 'ddt-cardBody dim-botCardBody' },
      h(CollapsibleAccountSection, {
        id: `${brand.id}-settings-${account.botId.replace(/[^a-zA-Z0-9_-]/g, '-')}`,
        header: h('div', { className: 'ddt-accountTop dim-botCardTop' },
        h('div', { className: 'ddt-accountIdentity dim-botIdentity' },
          h('div', { className: `ddt-avatar dim-botAvatar ${brand.avatar}`, 'aria-hidden': 'true' }, h(brand.logo, { size: 29 })),
          h('div', { className: 'dim-botName' },
            h(BotName, { bot: account.bot, disabled: Boolean(busy), onSave: onAliasSave }), h('p', null, account.bot.appIdMasked))),
        h('div', {
            className: 'dim-botCardTools',
            // The header is the collapse toggle; keep inner controls clickable.
            onClick: (event) => { event.stopPropagation(); },
            onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); },
          },
          h(BotStatusMeta, {
            className: 'ddt-health',
            dotClassName: 'ddt-dot',
            tone,
            stateLabel,
            lastCheckedAt: account.health.lastCheckedAt,
            formatCheckedTime: checkedTime,
          }),
          h(AccountSettingsToggle)))
      },
      h('div', { className: 'ddt-accountFooter dim-cardFooter' },
        h('div', { className: 'dim-cardFooterLayout' },
          h('div', { className: 'ddt-actions dim-cardActions' },
            h(Button, { className: 'dim-cardAction', onClick: onReconnect, disabled: Boolean(busy) }, busy === 'reconnect' ? '检查中…' : account.connected ? '检查连接' : '重试连接'),
            h(Button, { className: 'dim-cardAction', kind: 'danger', onClick: onRequestRemove, disabled: Boolean(busy) }, '移除接入')),
          summary ? h('div', { className: 'ddt-summary dim-cardSummary' }, summary) : null,
          account.error ? h(ConnectionError, { error: account.error, showMessage: false }) : null,
          account.lastMessageError ? h(LastMessageErrorSummary, {
            className: 'ddt-summary',
            error: account.lastMessageError,
          }) : null,
          feedback ? h('div', {
            className: 'ddt-summary dim-cardFeedback',
            role: 'status',
            'aria-live': 'polite',
          }, feedback) : null)),
      ),
    ),
    removing ? h(RemoveConfirmation, {
      warning: brand.warning, account, busy: busy === 'delete', onConfirm: onConfirmRemove, onCancel: onCancelRemove,
    }) : null);
}

export function QrAccountList({ connection, endpoints, title, AccountCard, reconnect }) {
  const { model, busyByBot, feedbackByBot, removeTarget, setRemoveTarget, mounted, botAction } = connection;
  if (!model.bots.length) return null;
  return h('section', { className: 'dim-listSection' },
    h(ChannelListHeading, { className: 'ddt-listHeading', title, connectionLabel: 'WebSocket 长连接' }),
    h('ul', { className: 'ddt-list dim-botList' }, model.bots.map((account) => {
      const { botId } = account;
      return h('li', { key: botId }, h(AccountCard, {
        account,
        busy: busyByBot[botId],
        feedback: feedbackByBot[botId],
        removing: removeTarget === botId,
        onReconnect: () => void reconnect(account),
        onAliasSave: (alias) => botAction(account, 'alias', endpoints.setAlias, { botId, alias }),
        onRequestRemove: () => setRemoveTarget(botId),
        onCancelRemove: () => setRemoveTarget(null),
        onConfirmRemove: async () => {
          await botAction(account, 'delete', endpoints.deleteBot, { botId, confirm: true });
          if (mounted.current) setRemoveTarget(null);
        },
      }));
    })));
}
