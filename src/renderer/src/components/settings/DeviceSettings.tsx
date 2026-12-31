import { useId, useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SshHostingStatus } from '../../../../shared/sshWorkspace';
import { useAsyncQuery } from '../../hooks/useAsyncQuery';
import { isWebGateway } from '../../webGatewayEnvironment';
import { DeviceManager } from '../SshWorkspaceButton';
import { DeviceSharing } from '../DeviceSharing';
import { CustomSelect } from '../CustomSelect';
import { SettingRow, SettingsSection, Switch } from './shared';

export function DeviceSettings({ workspaceId, active = true }: { workspaceId?: string; active?: boolean }) {
  const { t } = useTranslation();
  if (!active || isWebGateway()) return null;
  return <div className="settings-section">
    <SettingsSection title={t('其他电脑')} item="ssh-workspace">
      <DeviceManager key={workspaceId} workspaceId={workspaceId} />
    </SettingsSection>
    <SettingsSection title={t('这台电脑')} item="device-receive">
      <Receiving key={workspaceId} workspaceId={workspaceId} />
    </SettingsSection>
  </div>;
}

function Receiving({ workspaceId }: { workspaceId?: string }) {
  const { t } = useTranslation();
  const hintId = useId();
  const initial = useAsyncQuery([], () => window.api.sshWorkspace.hosting());
  const [updated, setUpdated] = useState<SshHostingStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = updated ?? (initial.data?.ok ? initial.data.status : undefined);
  const message = error || status?.message || (initial.data?.ok === false ? initial.data.error
    : initial.error ? t('操作失败，请重试。') : '');
  const title = t('允许通过 SSH 自动发现本机');
  async function change(enabled: boolean) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const reply = await window.api.sshWorkspace.hosting(enabled);
      if (!reply.ok) setError(reply.error);
      else setUpdated(reply.status);
    } catch { setError(t('操作失败，请重试。')); }
    finally { setBusy(false); }
  }
  const [revision, refresh] = useReducer(value => value + 1, 0);
  const local = useAsyncQuery(workspaceId ? [workspaceId, revision] : null, () => window.api.sshWorkspace.overview(workspaceId!, true));
  const overview = local.data?.ok ? local.data.overview : undefined;
  const [limitError, setLimitError] = useState('');
  const limitTitle = t('本机并发上限');
  const configured = overview?.localLimit ?? 0;
  const ceiling = overview?.workspaceLimit ?? 0;
  async function changeLimit(value: string) {
    if (!workspaceId || busy || local.loading) return;
    setBusy(true);
    setLimitError('');
    try {
      const result = await window.api.sshWorkspace.change(workspaceId, { action: 'limit', limit: Number(value) });
      if (!result.ok) setLimitError(result.error);
      refresh();
    } catch { setLimitError(t('操作失败，请重试。')); }
    finally { setBusy(false); }
  }
  const options = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 24, 32, 50, configured, ceiling])]
    .filter(value => value > 0 && value <= 50 && (!ceiling || value <= ceiling || value === configured))
    .sort((a, b) => a - b);
  return <>
  {overview?.workspaceLimit !== undefined && <SettingRow title={limitTitle} item="device-local-limit" desc={<>
    <span id={hintId}>{t('限制「{{workspace}}」在本机同时执行的调度任务，包含接收的任务。已启动的任务不受影响。', { workspace: overview.workspace })}</span>
    {limitError && <p className="ssh-ws-error" role="alert">{limitError}</p>}
  </>}>
    <CustomSelect ariaLabel={limitTitle} ariaDescribedBy={hintId} value={String(configured)}
      onChange={value => void changeLimit(value)} disabled={local.loading || busy} options={[
        { value: '0', label: t('跟随工作区（{{limit}}）', { limit: ceiling || t('不限') }) },
        ...options.map(value => ({ value: String(value), label: ceiling && value > ceiling
          ? t('{{count}} 项（当前 {{limit}}）', { count: value, limit: ceiling }) : t('{{count}} 项', { count: value }),
          disabled: !!ceiling && value > ceiling }))
      ]} />
  </SettingRow>}
  <SettingRow title={title} desc={<>
    {t('使用本机同一系统账号登录 SSH 后，可查看和操作整个工作台。关闭会断开通过自动发现建立的连接。')}
    <span role="status">{message && <><br />{message}</>}</span>
  </>}>
    <Switch label={title} checked={!!status?.enabled} disabled={!status?.available || busy} onChange={value => void change(value)} />
  </SettingRow>
  {workspaceId && <DeviceSharing workspaceId={workspaceId} overview={overview} loading={local.loading}
    unavailable={!status?.enabled ? t('请先开启网页访问和 SSH 自动发现。') : undefined}
    disabled={!status?.enabled && !overview?.receive} refresh={refresh} />}
  {local.data?.ok === false && <p className="ssh-ws-error" role="alert">{local.data.error}</p>}
  {local.error ? <p className="ssh-ws-error" role="alert">{t('操作失败，请重试。')}</p> : null}
  </>;
}
