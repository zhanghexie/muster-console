import { useAsyncQuery } from '../hooks/useAsyncQuery';
import React from 'react';
import { useTranslation } from 'react-i18next';
import { BrandLoader } from './BrandLoader';

/**
 * 启动链失败页：此时主进程绝大部分 ipcMain.handle 都没注册，
 * 挂主界面只会得到满屏「No handler registered」，不如把真实原因摆出来。
 */
export function BootFailure({ waiting, error }: { waiting: true; error?: never } | { waiting?: false; error: string }): React.JSX.Element {
  const { t } = useTranslation();
  const { data: logDir } = useAsyncQuery([], () => window.api.app.logDir());

  return (
    <div className="boot-failure">
      <div className="boot-failure-card">
        {waiting && <BrandLoader size={36} />}
        <h1 className="boot-failure-title">{waiting ? t('正在等待工作台就绪') : t('工作台启动失败')}</h1>
        <div className="boot-failure-desc">
          {waiting ? t('工作区信息尚未加载。准备好后会自动继续，也可以重试或重启应用。')
            : t('后台初始化链中断，界面功能不可用。重启通常可以恢复；若反复失败，请把下面的错误信息连同日志一起反馈。')}
        </div>
        {!waiting && <pre role="alert">{error}</pre>}
        {logDir ? <div className="boot-failure-path">{t('日志目录：{{dir}}', { dir: logDir })}</div> : null}
        <div className="boot-failure-actions">
          <button
            type="button"
            className="btn primary"
            onClick={() => void window.api.app.relaunch()}
          >
            {t('重启应用')}
          </button>
          {waiting
            ? <button type="button" className="btn" onClick={() => window.location.reload()}>{t('重试')}</button>
            : <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(error)}>{t('复制错误信息')}</button>}
        </div>
      </div>
    </div>
  );
}
