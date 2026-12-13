import React, { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PRODUCT_REPOSITORY_URL } from '../../../../shared/productIdentity';
import type { MobilePairingInvite, MobileRemoteStatus, MobileRendezvousChange, MobileRendezvousSettings } from '../../../../shared/mobileRemoteAccess';
import { useDomEvent } from '../../hooks/useDomEvent';
import { usePollingQuery } from '../../hooks/usePollingQuery';
import { useTimeoutAfter, useTimeoutAt } from '../../hooks/useTimeoutAfter';
import { AnimatedDetails } from '../AnimatedDetails';
import { CustomSelect } from '../CustomSelect';
import { IconExpand, IconExternalLink } from '../icons';
import { usePresence } from '../motion';
import { MobilePairingQrDialog } from './MobilePairingQrDialog';
import { Chevron, SettingRow, SettingsSection } from './shared';

const POLL_MS = 2500;
const COPY_FEEDBACK_MS = 2200;
const INVITE_COMMAND = '--copy-mobile-invite';
type InvokerCommand = Event & { command?: string; source?: HTMLElement };

function RendezvousForm({ settings, pending, onSave }: {
  settings: MobileRendezvousSettings;
  pending: boolean;
  onSave: (change: MobileRendezvousChange | null) => Promise<boolean>;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const guideFile = i18n.language === 'en' ? 'SELF-HOSTING.md' : 'SELF-HOSTING.zh-CN.md';
  const guide = (
    <a className="mobile-rendezvous-guide" target="_blank" rel="noopener noreferrer"
      href={`${PRODUCT_REPOSITORY_URL}/blob/main/apps/mobile-signaling/${guideFile}`}>
      {t('查看自托管指南')} <IconExternalLink />
    </a>
  );
  const id = useId();
  const [draftOrigin, setDraftOrigin] = useState<string | null>(null);
  const [invalidOrigin, setInvalidOrigin] = useState(false);
  const [keyError, setKeyError] = useState('');
  const origin = draftOrigin ?? settings.origin ?? '';
  const canKeepKey = settings.hasKey && URL.canParse(origin) && new URL(origin).origin === settings.origin;

  if (settings.source === 'environment') return (
    <div className="mobile-rendezvous settings-subgroup">
      <div className="settings-subgroup-heading s-frow-label"><h3>{t('公网信令')}</h3>{guide}</div>
      <p className="s-sec-desc">{t('由桌面启动环境管理。')}</p>
      {settings.origin && <p className="s-sec-desc mobile-rendezvous-origin">{settings.origin}</p>}
    </div>
  );

  async function submit(form: HTMLFormElement, clear: boolean): Promise<void> {
    if (pending) return;
    const data = new FormData(form);
    const key = String(data.get('key') ?? '').trim();
    const change = clear ? null : { origin: origin.trim(), ...(key ? { key } : {}) };
    if (!await onSave(change)) return;
    form.reset();
    setDraftOrigin(null);
    setInvalidOrigin(false);
    setKeyError('');
  }

  return (
    <form method="post" className="mobile-rendezvous settings-subgroup" aria-label={t('公网信令')}
      onSubmit={event => { event.preventDefault(); void submit(event.currentTarget, false); }}>
      {settings.source !== 'official' && <div className="settings-subgroup-heading"><h3>{t('公网信令')}</h3></div>}
      <div className="s-frow">
        <div className="s-frow-label">
          <label htmlFor={`${id}-origin`}>{t('公网信令地址')}</label>
          {guide}
        </div>
        <input id={`${id}-origin`} name="origin" type="url" className="s-input" value={origin} required
          autoCorrect="off" autoCapitalize="none" spellCheck={false} readOnly={pending}
          placeholder="https://signals.example.com"
          aria-invalid={invalidOrigin} aria-describedby={invalidOrigin ? `${id}-origin-error` : undefined}
          onInvalid={() => setInvalidOrigin(true)}
          onChange={event => {
            setDraftOrigin(event.currentTarget.value);
            if (event.currentTarget.validity.valid) setInvalidOrigin(false);
            setKeyError('');
          }} />
        {invalidOrigin && <p className="s-sec-desc mobile-rendezvous-error" id={`${id}-origin-error`}>{t('请输入有效的信令地址。')}</p>}
      </div>
      <div className="s-frow">
        <label className="s-frow-label" htmlFor={`${id}-key`}>{t('部署密钥')}</label>
        {canKeepKey && <p className="s-sec-desc" id={`${id}-key-help`}>{t('已保存密钥。保留原地址时可以留空。')}</p>}
        <input id={`${id}-key`} name="key" type="password" className="s-input" required={!canKeepKey}
          maxLength={128} pattern="[A-Za-z0-9_\-]{32,128}" autoComplete="off" readOnly={pending}
          placeholder={canKeepKey ? undefined : t('部署时生成的 32–128 位密钥')}
          aria-invalid={Boolean(keyError)} aria-describedby={keyError ? `${id}-key-error` : canKeepKey ? `${id}-key-help` : undefined}
          onInvalid={event => setKeyError(event.currentTarget.validity.valueMissing
            ? t('请输入部署密钥。') : t('密钥应为 32–128 位字母、数字、下划线或连字符。'))}
          onChange={event => { if (event.currentTarget.validity.valid) setKeyError(''); }} />
        {keyError && <p className="s-sec-desc mobile-rendezvous-error" id={`${id}-key-error`}>{keyError}</p>}
      </div>
      <div className="s-sec-actions mobile-rendezvous-actions">
        {settings.source === 'saved' && <button type="button" className="btn tiny" disabled={pending}
          onClick={event => { if (event.currentTarget.form) void submit(event.currentTarget.form, true); }}>
          {t('移除公网配置')}
        </button>}
        <button type="submit" className="btn tiny" disabled={pending}>{t('保存公网配置')}</button>
      </div>
    </form>
  );
}

export function MobileRemoteSettings({ active }: { active: boolean }): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const [refresh, setRefresh] = useState<{ status?: MobileRemoteStatus }>({});
  const [pending, setPending] = useState(false);
  const [invite, setInvite] = useState<MobilePairingInvite | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [selectedEndpoint, setSelectedEndpoint] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copyFeedback, setCopyFeedback] = useState<{ message: string } | null>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const inviteInput = useId();
  const canUseCommands = 'CommandEvent' in window;
  const query = usePollingQuery(active ? [refresh] : null, () => window.api.mobileRemote.status(), () => POLL_MS);
  const status = query.data ?? (active && !query.error ? refresh.status : undefined);
  const paired = status?.devices.some(device => device.id === invite?.id);
  const inactiveInvite = !!(invite && status && status.pendingInviteId !== invite.id);
  if (invite && (paired || inactiveInvite)) {
    setInvite(null);
    setCopyFeedback(null);
    setNotice(paired ? t('手机配对完成。') : t('配对码已失效，请重新生成。'));
  }
  const shownInvite = active && !paired && !inactiveInvite ? invite : null;
  const inviteVisible = shownInvite !== null;
  const presence = usePresence(inviteVisible);
  const previewOpen = !!shownInvite?.qrDataUrl && previewId === shownInvite.id;
  if (previewId && !previewOpen) setPreviewId(null);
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

  async function createInvite(endpoint = selectedEndpoint): Promise<void> {
    setPending(true);
    setError('');
    setNotice('');
    setCopyFeedback(null);
    try {
      const result = await window.api.mobileRemote.createInvite(endpoint || undefined);
      if (result.ok) {
        setSelectedEndpoint(endpoint);
        setInvite(result.invite);
        setRefresh({ status: result.status });
      }
      else setError(result.error);
    } catch {
      setError(t('无法生成手机配对链接。'));
    } finally {
      setPending(false);
    }
  }

  async function cancelInvite(id: string): Promise<void> {
    setPending(true);
    setError('');
    try {
      const result = await window.api.mobileRemote.cancelInvite(id);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      pairButton.current?.focus();
      setInvite(null);
      setCopyFeedback(null);
      setRefresh({ status: result.status });
      setNotice(t('配对码已取消。'));
    } catch {
      setError(t('无法取消配对码，请稍后重试。'));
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
        setRefresh({ status: result.status });
        setNotice(t('已撤销手机授权。'));
      } else setError(result.error);
    } catch {
      setError(t('无法撤销手机授权，请检查桌面诊断日志。'));
    } finally {
      setPending(false);
    }
  }

  async function saveRendezvous(change: MobileRendezvousChange | null): Promise<boolean> {
    setPending(true);
    setError('');
    setNotice('');
    try {
      const result = await window.api.mobileRemote.saveRendezvous(change);
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      setInvite(null);
      setCopyFeedback(null);
      setRefresh({ status: result.status });
      setNotice(change ? t('公网信令配置已保存。') : t('已移除本机公网信令配置。'));
      return true;
    } catch {
      setError(t('无法保存公网信令配置。'));
      return false;
    } finally {
      setPending(false);
    }
  }

  const statusError = query.error ? t('无法读取手机配对状态。') : '';
  const settings = status?.rendezvousSettings;
  const official = settings?.source === 'official';
  const localInvite = shownInvite?.endpoint.startsWith('http://');
  const endpoints = status?.pairingEndpoints ?? [];
  const routeUnavailable = !!(status && selectedEndpoint && !endpoints.includes(selectedEndpoint));
  return (
    <SettingsSection
      title={t('Muster 手机 App')}
      desc={official || status?.rendezvousReady
        ? t('在手机 App 的「添加设备」中扫码，App 会尝试直连电脑。')
        : t('手机与电脑连到同一个局域网，或同一个 Tailscale 网络。在手机 App 的「添加设备」中扫码。')}
      item="mobile-remote"
      side={<button
        type="button"
        className="btn tiny"
        ref={pairButton}
        aria-disabled={pending || !(status?.canPair || statusError) || routeUnavailable}
        onClick={() => {
          if (pending || routeUnavailable) return;
          if (statusError) setRefresh({});
          else if (status?.canPair) void createInvite();
        }}
      >
        {statusError ? t('重试') : inviteVisible ? t('重新生成配对码') : t('生成配对码')}
      </button>}
    >
      {status?.disabledReason && <p className="s-sec-desc">{status.disabledReason}</p>}
      {status?.rendezvousMessage && <p className="s-sec-desc">{status.rendezvousMessage}</p>}
      {(endpoints.length > 1 || routeUnavailable) && (
        <CustomSelect ariaLabel={t('配对地址')} value={selectedEndpoint} disabled={pending}
          onChange={endpoint => {
            if (inviteVisible) void createInvite(endpoint);
            else setSelectedEndpoint(endpoint);
          }}
          placeholder={t('所选配对地址已不可用，请重新选择。')}
          options={[{ value: '', label: t('自动选择配对地址') }, ...endpoints.map(endpoint => ({
            value: endpoint, label: new URL(endpoint).origin
          }))]} />
      )}
      <div className="mobile-remote-feedback" role="status">{error || statusError || copyFeedback?.message || notice}</div>
      {presence.mounted && (
        <div className="webaccess-hero mobile-remote-invite mp-panel" {...presence.spread}
          aria-hidden={!inviteVisible || undefined} {...(!inviteVisible ? { inert: '' } : {})}>
          {shownInvite && <>
          {shownInvite.qrDataUrl && (
            <button type="button" className="mobile-remote-qr-trigger" aria-haspopup="dialog" aria-label={t('放大二维码')}
              onClick={event => {
                if (!inviteVisible) return;
                event.currentTarget.focus({ preventScroll: true });
                setPreviewId(shownInvite.id);
              }}>
              <img className="mobile-remote-qr-image" src={shownInvite.qrDataUrl} alt={t('手机 App 配对二维码')} draggable={false} />
              <span className="mobile-remote-qr-trigger-label"><IconExpand size={13} />{t('放大二维码')}</span>
            </button>
          )}
          <div className="webaccess-hero-body">
            <p className="s-sec-desc">
              {t('一次性配对码，有效期至 {{time}}。请仅向自己的手机出示。', {
                time: new Date(shownInvite.expiresAt).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })
              })}
            </p>
            {localInvite && <p className="s-sec-desc">{t('这个配对码仅限局域网。公网信令恢复后可以重新生成。')}</p>}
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
            <button type="button" className="btn tiny mobile-remote-copy" disabled={pending}
              onClick={() => void cancelInvite(shownInvite.id)}>
              {t('取消配对码')}
            </button>
          </div>
          </>}
        </div>
      )}
      <MobilePairingQrDialog open={previewOpen} qrDataUrl={shownInvite?.qrDataUrl ?? null} onDismiss={() => setPreviewId(null)} onClosed={() => {
        if (active && !inviteVisible && document.activeElement === document.body) pairButton.current?.focus({ preventScroll: true });
      }} />
      {official ? (
        <AnimatedDetails className="s-adv" summary={<><Chevron />{t('自托管信令')}</>}>
          <RendezvousForm settings={settings} pending={pending} onSave={saveRendezvous} />
        </AnimatedDetails>
      ) : settings && <RendezvousForm settings={settings} pending={pending} onSave={saveRendezvous} />}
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
