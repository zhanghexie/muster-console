import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HarnessQuotaReading, HarnessQuotaRow, HarnessQuotaSnapshot, HarnessQuotaStatus, HarnessQuotaWindow } from '../../../shared/harnessQuota';
import { isVisibleHarnessQuotaRow } from '../../../shared/harnessQuota';
import { useUiActionsStore } from '../store';
import { ErrorTip } from './ErrorTip';
import { HarnessIcon } from './HarnessIcon';
import { IconRefresh, IconSpinner } from './icons';

function useQuotaLabels() {
  const { t } = useTranslation();
  return {
    status: (state: HarnessQuotaStatus): string => {
      switch (state) {
        case 'unchecked': return t('等待手动刷新');
        case 'not-installed': return t('未安装');
        case 'not-configured': return t('未配置');
        case 'disabled': return t('已停用');
        case 'manual': return t('请在原生服务中查看');
        case 'unsupported': return t('暂无额度来源');
        case 'sign-in': return t('请检查登录或凭据');
        case 'other-route': return t('当前连接无此套餐额度');
        case 'no-data': return t('来源未返回额度');
        case 'ready': return t('已读取');
        case 'rate-limited': return t('额度查询受限，请稍后重试');
        case 'failed': return t('额度读取失败');
      }
    },
    period: (window: HarnessQuotaWindow): string => {
      switch (window.period) {
        case 'five-hour': return t('5 小时窗口');
        case 'week': return t('每周窗口');
        case 'month': return t('每月窗口');
        default: return window.durationMinutes ? t('{{n}} 分钟窗口', { n: window.durationMinutes }) : t('额度窗口');
      }
    }
  };
}

function QuotaReading({ value }: { value: HarnessQuotaReading }): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const labels = useQuotaLabels();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  return (
    <div className="quota-reading">
      <div className="quota-reading-meta">
        {value.label && <strong>{value.label}</strong>}
        <span className={`quota-status is-${value.status}`}>{labels.status(value.status)}</span>
        {value.checkedAt !== undefined && <time dateTime={new Date(value.checkedAt).toISOString()}>{t('查询于 {{time}}', { time: date.format(value.checkedAt) })}</time>}
      </div>
      {!!value.windows?.length && <ul className="quota-windows">
        {value.windows.map((window, index) => {
          const name = window.label ? `${window.label} · ${labels.period(window)}` : labels.period(window);
          const remaining = window.remainingPercent;
          const reset = window.resetsAt;
          const expired = reset !== undefined && reset <= Date.now();
          return <li className="quota-window" key={index}>
            <span>{name}</span>
            <span className="quota-amount">{window.unlimited ? t('无预算上限') : expired ? t('等待手动刷新') : remaining === undefined
              ? t('剩余未知') : t('剩余 {{percent}}%', { percent: number.format(remaining) })}</span>
            {remaining !== undefined && !expired && <meter className="quota-meter" min={0} max={100} value={remaining} aria-label={t('{{name}}剩余比例', { name })} />}
            {reset !== undefined && <time dateTime={new Date(reset).toISOString()}>{t('{{time}} 重置', { time: date.format(reset) })}</time>}
          </li>;
        })}
      </ul>}
      {!!value.balances?.length && <dl className="quota-balances">
        {value.balances.map((balance, index) => <div key={index}>
          <dt>{balance.type === 'balance' ? t('可用余额') : balance.type === 'key-budget' ? t('Key 剩余预算') : 'Credits'}</dt>
          <dd>{balance.amount}{balance.currency ? ` ${balance.currency}` : ''}</dd>
        </div>)}
      </dl>}
    </div>
  );
}

interface RowRefreshState {
  busy: boolean;
  row?: HarnessQuotaRow | null;
  failed?: boolean;
}

export function HarnessQuotaPanel({ snapshot, busy, failed }: {
  snapshot?: HarnessQuotaSnapshot; busy: boolean; failed: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { flashTip } = useUiActionsStore();
  const [refreshes, setRefreshes] = useState(() => new Map<string, RowRefreshState>());
  const pending = useRef(new Set<string>());
  const rows = snapshot?.rows.flatMap(row => {
    const updated = refreshes.get(row.id)?.row;
    const current = updated === undefined ? row : updated;
    return current && isVisibleHarnessQuotaRow(current) ? [current] : [];
  });

  const refreshRow = async (id: string, button: HTMLButtonElement) => {
    if (!snapshot || busy || pending.current.has(id)) return;
    pending.current.add(id);
    const previous = refreshes.get(id);
    const update = (value: RowRefreshState) => setRefreshes(current => new Map(current).set(id, value));
    update({ ...previous, busy: true, failed: false });
    try {
      const result = await window.api.usage.harnessQuotas(true, id);
      if (result.workspaceId !== snapshot.workspaceId) throw new Error('Quota workspace changed');
      const row = result.rows.find(item => item.id === id && isVisibleHarnessQuotaRow(item)) ?? null;
      if (!row && document.activeElement === button) button.closest<HTMLElement>('[role="tabpanel"]')?.focus();
      update({ busy: false, row });
    } catch {
      update({ ...previous, busy: false, failed: true });
    } finally { pending.current.delete(id); }
  };
  const openHelp = async (url: string) => {
    try {
      const result = await window.api.shell.openExternal(url);
      if (!result.ok) flashTip(result.error || t('无法打开链接'));
    } catch { flashTip(t('无法打开链接')); }
  };
  return (
    <div className="usage-body quota-body" aria-busy={busy}>
      {failed && <ErrorTip message={t('额度读取失败，请重新刷新。')} />}
      {busy && <p className="hint-muted" role="status">{t('正在读取 Harness 额度…')}</p>}
      {rows?.length === 0 && !busy && <p className="hint-muted">{t('未检测到已安装且启用的 Harness')}</p>}
      {!!rows?.length && <ul className="quota-list" aria-label={t('Harness 额度状态')}>
        {rows.map(row => {
          const refresh = refreshes.get(row.id);
          const label = t('刷新 {{name}} 额度', { name: row.name });
          return <li className="quota-row" key={row.id}>
            <div className="quota-row-identity">
              <HarnessIcon harnessId={row.id.replace(/^runtime:/, '')} size={20} className="quota-row-icon" />
              <div className="quota-row-title">
                <h2>{row.name}</h2>
                {row.help && <a href={row.help.url} target="_blank" rel="noreferrer"
                  onClick={event => {
                    event.preventDefault();
                    void openHelp(event.currentTarget.href);
                  }}>{row.help.command ? <code>{row.help.command}</code> : t('查看官方说明')}</a>}
              </div>
            </div>
            <div className="quota-row-details" aria-busy={refresh?.busy || undefined}>
              {row.readings.map(value => <QuotaReading key={value.id} value={value} />)}
              {refresh?.failed && <span className="quota-row-error" role="status">{t('额度读取失败，请重新刷新。')}</span>}
            </div>
            <button type="button" className="ui-btn ghost tiny quota-row-refresh" aria-label={label} data-tooltip={label}
              aria-disabled={busy || refresh?.busy || undefined} onClick={event => void refreshRow(row.id, event.currentTarget)}>
              {refresh?.busy ? <IconSpinner size={15} /> : <IconRefresh size={15} />}
            </button>
          </li>;
        })}
      </ul>}
    </div>
  );
}
