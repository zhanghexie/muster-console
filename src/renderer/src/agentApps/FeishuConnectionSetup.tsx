import { useRequestOwner } from '../hooks/useRequestOwner';
import { ErrorTip } from '../components/ErrorTip';
import { useFeishuStatus } from './useFeishuStatus';
import { useTranslation } from 'react-i18next';
import { localizeAppUserErrorText } from '../../../shared/appUserErrors';
import { usePresenceValue } from '../components/motion';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Connect one dedicated robot. Conversations are discovered by incoming messages. */
export function FeishuConnectionSetup({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { status, setStatus, busy, setBusy, error, setError, revision, readStatus } = useFeishuStatus(workspaceId);
  const owner = useRequestOwner(workspaceId);
  const qr = usePresenceValue(status?.appBound ? null : status?.onboarding);
  const authorize = async (cancel = false) => {
    if (busy) return;
    setBusy(true); setError('');
    const current = revision.current;
    const token = owner.begin();
    try {
      if (cancel) await window.api.agentApps.cancelFeishuSetup(workspaceId);
      else {
        const result = await window.api.agentApps.startFeishuSetup(workspaceId);
        if (!result.ok) throw new Error(result.error || t('扫码接入失败，请重试'));
        if (owner.isCurrent(token) && current === revision.current && result.url) setStatus(old => old && !old.appBound ? { ...old, onboarding: { url: result.url!, qrDataUrl: result.qrDataUrl } } : old);
      }
      if (owner.isCurrent(token)) await readStatus();
    } catch (err) { if (owner.isCurrent(token)) setError(message(err)); }
    finally { if (owner.isCurrent(token)) setBusy(false); }
  };
  return <section className="ap-feishu-setup" aria-label={t('连接飞书')}>
    {error && <ErrorTip message={error} />}
    {!status && !error && <p role="status" className="ap-muted">{t('正在检查手机专用机器人…')}</p>}
    {status?.appBound ? <>
      <p className="ap-feishu-connected">{status.receiving ? t('✓ 手机机器人已连接') : t('手机机器人已配置')}</p>
      <p className="ap-muted">{t('私信和 @ 机器人的群消息会自动出现在短信中，直接打开对话即可回复。')}</p>
      {!status.receiving && !status.lastError && !status.pairingError && <p role="status" className="ap-muted">{t('正在连接收信服务…')}</p>}
    </> : status && <>
      <p className="ap-muted">{t('为这台手机扫码创建一个专用机器人。接入一次，就能自动接收私信和群里的 @ 消息。')}</p>
      {!status.cliReady && <ErrorTip message={t('飞书组件未安装，请重新安装完整版工作台。')} />}
      {!status.onboarding && <button type="button" className="ap-primary" disabled={busy || status.starting || !status.cliReady} onClick={() => void authorize()}>{busy || status.starting ? t('正在生成二维码…') : t('扫码创建专用机器人')}</button>}
    </>}
    {qr.presence.mounted && qr.value && <div className="ap-feishu-qr mp-panel" {...qr.presence.spread} {...(status?.appBound ? { inert: '' as unknown as boolean } : {})}>
      {qr.value.qrDataUrl ? <img src={qr.value.qrDataUrl} alt={t('飞书接入二维码')}/> : <p role="status">{t('二维码生成中…')}</p>}
      <p className="ap-muted">{t('用飞书扫一扫并完成创建，之后直接给机器人发消息。')}</p>
      <a href={qr.value.url} target="_blank" rel="noreferrer">{t('在浏览器打开授权页')}</a>
      <button type="button" disabled={busy} onClick={() => void authorize(true)}>{t('取消扫码')}</button>
    </div>}
    {(status?.lastError || status?.pairingError) && <ErrorTip message={localizeAppUserErrorText(status.lastError || status.pairingError!)} />}
    {(error || status?.lastError || status?.pairingError) && <button type="button" disabled={busy} onClick={() => void authorize()}>{t('重试连接')}</button>}
  </section>;
}
