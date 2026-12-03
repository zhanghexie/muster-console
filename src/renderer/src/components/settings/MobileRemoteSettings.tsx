import React, { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MobilePairingInvite } from '../../../../shared/mobileRemoteAccess';
import { useDomEvent } from '../../hooks/useDomEvent';
import { usePollingQuery } from '../../hooks/usePollingQuery';
import { useTimeoutAfter, useTimeoutAt } from '../../hooks/useTimeoutAfter';
import { usePresenceValue } from '../motion';
import { SettingRow, SettingsSection } from './shared';

const POLL_MS = 2500;
const COPY_FEEDBACK_MS = 2200;
const INVITE_COMMAND = '--copy-mobile-invite';
type InvokerCommand = Event & { command?: string; source?: HTMLElement };

export function MobileRemoteSettings({ active }: { active: boolean }): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [invite, setInvite] = useState<MobilePairingInvite | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copyFeedback, setCopyFeedback] = useState<{ message: string } | null>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const inviteInput = useId();
  const canUseCommands = 'CommandEvent' in window;
  const query = usePollingQuery(active ? [revision] : null, () => window.api.mobileRemote.status(), () => POLL_MS);
  const status = query.data;
  const inviteId = invite && new URL(invite.link).searchParams.get('id');
  const paired = status?.devices.some(device => device.id === inviteId);
  if (invite && paired) {
    setInvite(null);
    setCopyFeedback(null);
    setNotice(t('手机配对完成。'));
  }
  const { presence, value: shownInvite } = usePresenceValue(active && !paired ? invite : null);
  const inviteVisible = !!(active && invite && !paired);
  useTimeoutAt(invite?.expiresAt ?? null, () => {
    if (document.activeElement === copyButton.current) pairButton.current?.focus();
    setInvite(null);
    setCopyFeedback(null);
    setNotice(t('配对码已过期，请重新生成。'));
  });
  useTimeoutAfter(copyFeedback ? COPY_FEEDBACK_MS : null, () => setCopyFeedback(null), copyFeedback);

  async function copy(): Promise<void> {
    if (!inviteVisible || !invite) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopyFeedback({ message: t('已复制配对链接。') });
    } catch {
      setCopyFeedback({ message: t('复制失败，请手动选择链接复制。') });
    }
  }
  useDomEvent(canUseCommands && inviteVisible ? document : null, 'command', event => {
    const command = event as InvokerCommand;
    if (command.command === INVITE_COMMAND && command.source === copyButton.current) {
      void copy();
    }
  }, true);

  async function createInvite(): Promise<void> {
    setPending(true);
    setError('');
    setNotice('');
    setCopyFeedback(null);
    try {
      const result = await window.api.mobileRemote.createInvite();
      if (result.ok) setInvite(result.invite);
      else setError(result.error);
    } catch {
      setError(t('无法生成手机配对链接。'));
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string): Promise<void> {
    setPending(true);
    setError('');
    setNotice('');
    try {
      const result = await window.api.mobileRemote.revoke(id);
      if (result.ok) {
        pairButton.current?.focus();
        setRevision(current => current + 1);
        setNotice(t('已撤销手机授权。'));
      } else setError(result.error);
    } catch {
      setError(t('无法撤销手机授权，请检查桌面诊断日志。'));
    } finally {
      setPending(false);
    }
  }

  const statusError = query.error ? t('无法读取手机配对状态。') : '';
  return (
    <SettingsSection
      title={t('Muster 手机 App')}
      desc={status?.rendezvousReady
        ? t('在手机 App 的「添加设备」中扫码，App 会尝试直连电脑。')
        : t('手机与电脑连到同一个局域网，或同一个 Tailscale 网络。在手机 App 的「添加设备」中扫码。')}
      item="mobile-remote"
      side={<button
        type="button"
        className="btn tiny"
        ref={pairButton}
        aria-disabled={pending || !(status?.canPair || statusError)}
        onClick={() => {
          if (pending) return;
          if (statusError) setRevision(current => current + 1);
          else if (status?.canPair) void createInvite();
        }}
      >
        {statusError ? t('重试') : inviteVisible ? t('重新生成配对码') : t('生成配对码')}
      </button>}
    >
      {status?.disabledReason && <p className="s-sec-desc">{status.disabledReason}</p>}
      {status?.rendezvousMessage && <p className="s-sec-desc">{status.rendezvousMessage}</p>}
      <div className="mobile-remote-feedback" role="status">{error || statusError || copyFeedback?.message || notice}</div>
      {presence.mounted && shownInvite && (
        <div className="webaccess-hero mobile-remote-invite mp-panel" {...presence.spread}
          aria-hidden={!inviteVisible || undefined} {...(!inviteVisible ? { inert: '' } : {})}>
          {shownInvite.qrDataUrl && <img className="webaccess-qr" src={shownInvite.qrDataUrl} alt={t('手机 App 配对二维码')} />}
          <div className="webaccess-hero-body">
            <p className="s-sec-desc">
              {t('一次性配对码，有效期至 {{time}}。请仅向自己的手机出示。', {
                time: new Date(shownInvite.expiresAt).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })
              })}
            </p>
            <label htmlFor={inviteInput} className="s-row-d">{t('手机配对链接')}</label>
            <input id={inviteInput} className="s-input mobile-remote-link" value={shownInvite.link} readOnly />
            <button
              type="button"
              className="btn tiny mobile-remote-copy"
              ref={copyButton}
              {...{ command: INVITE_COMMAND, commandfor: inviteInput }}
              onClick={canUseCommands ? undefined : () => void copy()}
            >
              {t('复制配对链接')}
            </button>
          </div>
        </div>
      )}
      {status?.running && (status.devices.length > 0 ? (
        <ul className="s-rows mobile-remote-devices" role="list">
          {status.devices.map(device => (
            <li key={device.id}>
              <SettingRow
                title={t('手机 · {{name}}', { name: device.name })}
                desc={new Date(device.pairedAt).toLocaleString(i18n.language)}
                tag={<span className={device.connected ? 's-tag ok' : 's-tag'}>{device.connected ? t('已连接') : t('离线')}</span>}
              >
                <button type="button" className="btn danger tiny" disabled={pending}
                  aria-label={t('撤销授权 · {{name}}', { name: device.name })}
                  onClick={() => void revoke(device.id)}>{t('撤销授权')}</button>
              </SettingRow>
            </li>
          ))}
        </ul>
      ) : <p className="s-sec-desc">{t('还没有配对的手机。')}</p>)}
    </SettingsSection>
  );
}
