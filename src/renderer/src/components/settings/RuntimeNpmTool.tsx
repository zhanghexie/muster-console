import React, { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { RuntimeNpmIssue, RuntimeNpmOperation, RuntimeNpmSnapshot } from '../../../../shared/runtimeNpmTools';
import { useAsyncQuery } from '../../hooks/useAsyncQuery';
import { useIpcEvent } from '../../hooks/useIpcEvent';
import { SettingsDetailSection, SettingsResourceStatus } from './SettingsResource';
import { SettingRow } from './shared';
import './runtime-npm-tool.css';

function issueMessage(t: TFunction, issue: RuntimeNpmIssue): string {
  switch (issue.code) {
    case 'npmMissing': return t('工作台找不到 npm。请安装 Node.js 和 npm，确认终端可运行 npm --version 后重启工作台。');
    case 'offline': return t('无法连接 npm registry。请检查网络与 npm 的离线设置，然后重新检查。');
    case 'registry': return t('无法读取 npm 最新版本。请检查 npm registry 配置后重试。');
    case 'location': return t('无法确认 npm 安装位置。请检查 npm 配置及安装目录。');
    case 'external': return t('此程序由其他安装方式管理。请按原安装方式更新。');
    case 'conflict': return t('发现多个安装位置。请核对 PATH 和 Harness 程序配置后重新检查。');
    case 'permission': return t('npm 无权写入安装目录。请在终端修复原目录的写入权限，或联系管理员按原方式安装或更新。');
    case 'windowsPath': return t('当前路径无法通过 Windows npm.cmd 安全传递。请在终端使用原安装方式处理。');
    case 'busy': return t('另一个 npm 工具正在安装或更新，请在操作结束后重试。');
    case 'changed': return t('版本或安装位置已变化。请重新检查后再操作。');
    case 'verification': return t('npm 已退出，但未验证到目标版本和启动程序。请查看日志后重新检查。');
    case 'cleanup': return t('无法确认 npm 子进程已退出。请结束相关进程，再重启工作台检查安装状态。');
    default: return t('npm 执行失败。请查看错误详情。');
  }
}

const running = (operation?: RuntimeNpmOperation): boolean =>
  operation?.phase === 'checking' || operation?.phase === 'running' || operation?.phase === 'verifying';

export function RuntimeNpmTool({ id, packageName, active }: {
  id: string;
  packageName: string;
  active: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [revision, setRevision] = useState(0);
  const [mutation, setMutation] = useState<{ revision: number; snapshot: RuntimeNpmSnapshot }>();
  const invoking = useRef(false);
  const query = useAsyncQuery(active ? [id, revision] : null, () => window.api.runtimes.npmStatus(id));
  const changed = mutation?.revision === revision ? mutation.snapshot : undefined;
  const status = changed?.status ?? query.data?.status;
  const operation = changed?.operation ?? query.data?.operation;
  const inProgress = running(operation);
  useIpcEvent('runtimes:npmProgress', event => {
    if (event.id === id) setMutation({ revision, snapshot: event });
  });

  const action = status?.action;
  const disabled = inProgress || query.loading || !!query.error || (action !== 'install' && action !== 'update') ||
    operation?.issue?.code === 'changed' || operation?.issue?.code === 'cleanup';
  const invoke = async (): Promise<void> => {
    if (invoking.current || disabled || (action !== 'install' && action !== 'update') || !status?.latestVersion ||
        status.location?.kind !== 'global') return;
    invoking.current = true;
    setMutation({ revision, snapshot: { status, operation: { action, phase: 'checking', output: '' } } });
    try {
      const snapshot = await window.api.runtimes.npmApply({ id, action, version: status.latestVersion, prefix: status.location.path });
      setMutation({ revision, snapshot });
    } catch (error) {
      setMutation({ revision, snapshot: { status, operation: { action, phase: 'failed', output: '',
        issue: { code: 'command', detail: (error as Error).message } } } });
    } finally { invoking.current = false; }
  };
  const actionLabel = action === 'install' ? t('安装') : action === 'update' ? t('更新') :
    action === 'current' ? t('已是最新版本') : action === 'newer' ? t('已安装较新版本') : t('暂不可操作');
  const location = status?.location;
  const installedLabel = status?.installed === 'yes' ? t('已安装') : status?.installed === 'no' ? t('未安装') : t('状态未知');
  const progressLabel = operation?.phase === 'checking' ? t('正在检查版本和安装位置…') :
    operation?.phase === 'verifying' ? t('正在验证安装结果…') :
    operation?.action === 'update' ? t('正在更新 npm 工具…') : t('正在安装 npm 工具…');
  const queryIssue: RuntimeNpmIssue | undefined = query.error
    ? { code: 'location', detail: (query.error as Error).message } : undefined;
  const issues = [queryIssue, status?.localIssue, status?.latestIssue, operation?.issue].filter((issue, index, all): issue is RuntimeNpmIssue =>
    !!issue && all.findIndex(item => item?.code === issue.code && item?.detail === issue.detail) === index);
  const npmLog = operation?.output;

  return <SettingsDetailSection title={t('npm 安装与更新')} actions={
    <button type="button" className="btn tiny" aria-disabled={query.loading || inProgress}
      onClick={() => { if (!query.loading && !inProgress) setRevision(value => value + 1); }}>{t('检查版本')}</button>
  }>
    <div className="runtime-npm-tool">
      <SettingRow title={<code>{packageName}</code>} desc={<SettingsResourceStatus state={status?.installed === 'yes' ? 'success' : 'neutral'}>
        {query.loading ? t('正在检查版本…') : installedLabel}
      </SettingsResourceStatus>}>
        <button type="button" className="btn tiny" aria-disabled={disabled} onClick={() => void invoke()}>{actionLabel}</button>
      </SettingRow>
      <dl className="runtime-npm-versions">
        <dt>{t('已安装版本')}</dt><dd>{status?.installedVersion ? <code>{status.installedVersion}</code> :
          status?.installed === 'yes' ? t('无法读取版本') : '—'}</dd>
        <dt>{t('npm 最新版本')}</dt><dd>{status?.latestVersion ? <code>{status.latestVersion}</code> : '—'}</dd>
        <dt>{location?.kind === 'global' ? t('npm 全局 prefix') : t('安装位置')}</dt>
        <dd>{location ? <code>{location.path}</code> : '—'}</dd>
      </dl>
      {status?.missingLauncher ? <p className="s-row-d">{t('已找到 npm 软件包，但启动程序缺失或无法验证。请检查原安装目录。')}</p> : null}
      {status?.needsPath ? <p className="s-row-d">{t('此 prefix 的启动目录不在 PATH。若工作台无法启动工具，请加入 PATH 后重启工作台。')}</p> : null}
      {inProgress ? <p role="progressbar" aria-label={progressLabel} className="s-row-d">{progressLabel}</p> : null}
      <div role="status" className="runtime-npm-result">
        {operation?.phase === 'succeeded' ? <p className="s-row-d">{operation.action === 'update' ? t('更新完成') : t('安装完成')}</p> : null}
      </div>
      {issues.map((issue, index) => <div key={index} className="runtime-npm-issue" role={issue === operation?.issue ? 'alert' : undefined}>
        <p>{issueMessage(t, issue)}</p>
        {issue.detail && !npmLog?.includes(issue.detail) ? <pre>{issue.detail}</pre> : null}
      </div>)}
      {npmLog ? <pre className="runtime-npm-log" tabIndex={0} aria-label={t('npm 执行日志')}>{npmLog}</pre> : null}
    </div>
  </SettingsDetailSection>;
}
