import React, { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { canChangeUpdateChannel, isUpdateChannel, type UpdaterStatus } from '../../../../shared/updater';
import { PRODUCT_NAME_ZH, PRODUCT_REPOSITORY_URL } from '../../../../shared/productIdentity';
import { useUpdaterStatus } from '../../updaterStatus';
import { CustomSelect } from '../CustomSelect';
import { SettingRow, SettingsRows, SettingsSection } from './shared';
import { FeedbackPane } from './FeedbackPane';

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function formatTime(ts: number | undefined): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString();
  } catch {
    return '';
  }
}

/** 「关于」页：版本号 + 检查更新/下载进度/重启安装（主进程 updater 状态机的渲染层镜像）。 */
export function AboutPane(): React.JSX.Element {
  const { t } = useTranslation();
  const status = useUpdaterStatus();
  const [revealMiss, setRevealMiss] = useState<UpdaterStatus>();
  const [openFailed, setOpenFailed] = useState(false);
  const [channelChangeFailed, setChannelChangeFailed] = useState(false);
  const channelId = useId();
  const channelHintId = useId();
  const updateBusy = status?.state === 'checking' || status?.state === 'downloading' || status?.state === 'installing';
  const canSwitchChannel = status ? canChangeUpdateChannel(status.state) : false;

  const check = (): void => {
    void window.api.updater.check();
  };

  const changeChannel = async (value: string): Promise<void> => {
    if (!isUpdateChannel(value) || value === status?.channel) return;
    setChannelChangeFailed(false);
    try {
      const changed = await window.api.updater.setChannel(value);
      setChannelChangeFailed(!changed);
    } catch {
      setChannelChangeFailed(true);
    }
  };

  const reveal = (): void => {
    if (!status) return;
    void window.api.updater.revealInstaller().then(ok => {
      if (!ok) setRevealMiss(status);
    }, () => setRevealMiss(status));
  };

  const openReleases = async (): Promise<void> => {
    setOpenFailed(false);
    try {
      const result = await window.api.shell.openExternal(`${PRODUCT_REPOSITORY_URL}/releases`);
      setOpenFailed(!result.ok);
    } catch {
      setOpenFailed(true);
    }
  };
  const releasesButton = <button type="button" className="btn ghost tiny" onClick={() => void openReleases()}>
    {t('打开版本发布页')}
  </button>;

  const stateLine = (): React.ReactNode => {
    if (!status) return null;
    if (status.state === 'idle') {
      return status.checkedAt
        ? `${t('已是最新版本')} · ${formatTime(status.checkedAt)}`
        : t('尚未检查更新');
    }
    if (status.state === 'no-release') {
      return status.channel === 'stable'
        ? t('还没有发布稳定版。可切换到预览版检查更新。')
        : t('还没有可用的预览版或稳定版。');
    }
    if (status.state === 'checking') return t('正在检查更新…');
    if (status.state === 'downloading' && !status.progress) {
      return `${t('发现新版本，正在准备下载…')}${status.availableVersion ? ` v${status.availableVersion}` : ''}`;
    }
    if (status.state === 'downloading' && status.progress) {
      const size = formatBytes(status.progress.total)
        ? ` · ${formatBytes(status.progress.transferred)}/${formatBytes(status.progress.total)}`
        : '';
      const speed = formatBytes(status.progress.bytesPerSecond)
        ? ` · ${formatBytes(status.progress.bytesPerSecond)}/s`
        : '';
      return `${t('正在下载')} v${status.availableVersion ?? ''} · ${Math.round(status.progress.percent)}%${size}${speed}`;
    }
    if (status.state === 'downloaded') {
      return `${t('新版本已就绪')}${status.availableVersion ? ` v${status.availableVersion}` : ''}`;
    }
    if (status.state === 'installing') {
      return `${t('正在安装更新，应用即将重启…')}${status.availableVersion ? ` v${status.availableVersion}` : ''}`;
    }
    if (status.state === 'error') {
      return `${t('检查更新失败')}: ${status.errorMessage ?? t('网络不可用或更新源不可达')}`;
    }
    return null;
  };

  return (
    <div className="settings-section about-pane">
      {status ? <SettingsSection title={t('版本')} item="about-update">
        <SettingsRows>
          <SettingRow
            title={<span>{t(PRODUCT_NAME_ZH)} <code className="mono">v{status.currentVersion}</code></span>}
            desc={
              status.state === 'unsupported'
                ? t('当前安装方式需要手动下载新版。')
                : <><span role="status">{!updateBusy && stateLine()}</span>{updateBusy && stateLine()}</>
            }
          >
            {status.state !== 'unsupported' ? (
              <button
                type="button"
                className="btn tiny"
                disabled={
                  updateBusy ||
                  (status.state === 'downloaded' && revealMiss !== status)
                }
                onClick={check}
              >
                {status.state === 'checking' ? t('检查中…') : t('检查更新')}
              </button>
            ) : releasesButton}
            {status.state === 'error' || status.state === 'no-release' ? releasesButton : null}
          </SettingRow>
          {status.state === 'downloading' && status.progress ? (
            <SettingRow title={t('下载进度')} desc={
              formatBytes(status.progress.bytesPerSecond)
                ? `${formatBytes(status.progress.bytesPerSecond)}/s`
                : undefined
            }>
              <div className="about-progress" style={{ width: 160 }} role="progressbar"
                aria-label={t('下载进度')} aria-valuenow={Math.min(100, Math.max(0, status.progress.percent))}>
                <div className="about-progress-fill" style={{ width: `${Math.min(100, Math.max(0, status.progress.percent))}%` }} />
              </div>
            </SettingRow>
          ) : null}
          {status.state === 'downloaded' ? (
            <SettingRow
              title={t('新版本已就绪')}
              desc={<span role="status">
                {status.errorMessage || (revealMiss === status ? t('安装包已被清理，请重新检查更新')
                  : status.installOnQuit ? t('不立即重启也可以：退出应用时会自动完成安装。')
                    : status.requiresAdminApproval ? t('安装 deb 更新时，系统可能要求管理员授权。') : null)}
              </span>}
            >
              <button type="button" className="btn tiny" onClick={() => void window.api.updater.install()}>
                {t('重启并安装更新')}
              </button>
              {status.installerPath && revealMiss !== status ? <button type="button" className="btn ghost tiny" onClick={reveal}>
                {t('打开安装包文件夹')}
              </button> : releasesButton}
            </SettingRow>
          ) : null}

          {status.state === 'installing' ? (
            <SettingRow
              title={t('正在安装更新')}
              desc={<span role="status">
                {t('应用即将退出，安装完成后会自动重新打开。若长时间没有回来，请从开始菜单手动启动（安装日志在 logs/updater-install.log）。')}
              </span>}
            >
              <span className="s-tag ok">{t('安装中…')}</span>
            </SettingRow>
          ) : null}

          {status.state !== 'unsupported' ? (
            <SettingRow
              title={<label htmlFor={channelId}>{t('更新渠道')}</label>}
              desc={<span id={channelHintId}>
                {canSwitchChannel
                  ? status.channel === 'stable' ? t('只接收正式发布的版本。') : t('接收 Beta 预览版和正式版。')
                  : t('当前更新流程结束后可切换渠道。')}
              </span>}
            >
              <CustomSelect
                id={channelId}
                ariaDescribedBy={channelHintId}
                value={status.channel}
                options={[
                  { value: 'stable', label: t('稳定版') },
                  { value: 'preview', label: t('预览版') }
                ]}
                disabled={!canSwitchChannel}
                onChange={value => void changeChannel(value)}
              />
            </SettingRow>
          ) : null}

          <SettingRow
            title={t('自动更新')}
            desc={status.state !== 'unsupported'
              ? status.installOnQuit ? t('发现新版本自动下载，退出应用时完成安装。') : t('发现新版本自动下载，确认后安装。')
              : undefined}
          >
            <span className={`s-tag ${status.state === 'unsupported' ? '' : 'ok'}`}>
              {status.state === 'unsupported' ? t('此平台不适用') : t('已启用')}
            </span>
          </SettingRow>
        </SettingsRows>
        <div role="status">
          {channelChangeFailed ? <div>{t('暂时无法切换更新渠道，请稍后重试。')}</div> : null}
          {openFailed ? <div>{t('无法打开版本发布页。')}</div> : null}
        </div>
      </SettingsSection> : <p className="empty-hint">{t('加载版本信息…')}</p>}
      <FeedbackPane />
    </div>
  );
}
