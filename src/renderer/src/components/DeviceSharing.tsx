import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deviceLabel, type DeviceChange, type DeviceOverview, type SshWorkspaceProfile } from '../../../shared/sshWorkspace';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { CustomSelect } from './CustomSelect';
import { IconBranch, IconDispatch, IconMinus, IconPlus } from './icons';
import { usePresence } from './motion';

export function DeviceSharing({ workspaceId, overview, profile, loading, refresh, disabled, unavailable }: {
  workspaceId: string; overview?: DeviceOverview; profile?: SshWorkspaceProfile;
  loading: boolean; refresh: () => void; disabled?: boolean; unavailable?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const owner = useRequestOwner(workspaceId);
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState('');
  const [limit, setLimit] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const presence = usePresence(editing);
  const state = profile && overview?.devices[profile.id];
  const enabled = profile ? !!state?.enabled : !!overview?.receive;
  const saved = profile ? state?.limit : overview?.receive;
  const choices = state?.candidates.filter(item => item.hasBase && item.limit) ?? [];
  const chosen = choices.find(item => item.id === target);
  const localMax = Math.min(4, overview?.workspaceLimit || Infinity, overview?.localLimit || Infinity);
  const max = profile ? chosen?.limit ?? 0 : localMax;
  const currentMax = profile ? choices.find(item => item.id === state?.checkout)?.limit ?? 4 : localMax;
  const value = Math.min(limit, max);
  const eligible = !!overview?.source && (!profile || choices.length > 0);
  const reason = unavailable || overview?.message || state?.message;
  const title = profile ? t('分担本机任务') : t('允许接收任务');
  const locked = busy || loading || !!disabled;
  const hint = loading ? t('正在检查仓库…') : reason || (enabled
    ? t('最多同时执行 {{count}} 项', { count: Math.min(saved ?? 0, currentMax) })
    : profile && eligible ? t('已匹配同一仓库') : '');
  const description = profile
    ? t('{{host}} 执行部分新任务，结果回到本机看板。', { host: deviceLabel(profile) })
    : t('允许通过 SSH 登录的同一系统账号为这个仓库派发隔离任务，使用本机的模型账号。');

  function edit() {
    setError('');
    setLimit(saved || 2);
    setTarget(choices.find(item => item.id === state?.checkout)?.id ?? choices[0]?.id ?? '');
    setEditing(true);
  }
  async function save(next: number) {
    if (locked || !overview?.source || (next > 0 && (!eligible || next > max))) return;
    const change: DeviceChange = profile ? {
      action: 'share', source: overview.source, profileId: profile.id, limit: next,
      checkout: next ? target : state?.checkout ?? ''
    } : { action: 'receive', source: overview.source, limit: next };
    const generation = owner.begin();
    setBusy(true);
    setError('');
    try {
      const reply = await window.api.sshWorkspace.change(workspaceId, change);
      if (!owner.isCurrent(generation)) return;
      if (!reply.ok) { setError(reply.error); return; }
      setEditing(false);
      refresh();
    } catch {
      if (owner.isCurrent(generation)) setError(t('操作失败，请重试。'));
    } finally {
      if (owner.isCurrent(generation)) setBusy(false);
    }
  }

  return <div className="device-sharing">
    <div className="device-action">
      <span className="device-icon share"><IconDispatch size={17} /></span>
      <div className="device-copy">
        <h4 id={id + '-label'}>{title}</h4>
        <p id={id + '-description'}>{description}</p>
        <div className="device-detail" id={id + '-hint'}>
          {overview?.workspace && <span className="device-repo" title={overview.workspace}>
            <IconBranch size={12} /><bdi>{overview.workspace}</bdi></span>}
          {hint && <span>{hint}</span>}
          {enabled && eligible && !editing && !unavailable && <button className="btn ghost" type="button" disabled={locked}
            onClick={edit}>{t('调整')}</button>}
        </div>
      </div>
      <label className="device-switch">
        <span>{enabled ? t('已开启') : t('未开启')}</span>
        <input className="s-switch" type="checkbox" role="switch" {...{ switch: '' }} checked={enabled}
          aria-label={profile ? t('让 {{host}} 分担本机任务', { host: deviceLabel(profile) }) : title}
          aria-describedby={id + '-description ' + id + '-hint'} disabled={locked || editing || (!eligible && !enabled)}
          onChange={event => event.target.checked ? edit() : void save(0)} />
      </label>
    </div>
    {presence.mounted && <div className={'acc' + (editing && presence.stage === 'in' ? ' is-open' : '')}
      {...presence.spread} aria-hidden={!editing} ref={node => { if (node) node.inert = !editing; }}>
      <div className="acc-body"><div className="device-grant">
        {profile && choices.length > 1 && <>
          <label htmlFor={id + '-target'}>{t('远端项目目录')}</label>
          <CustomSelect id={id + '-target'} value={target} onChange={setTarget}
            options={choices.map(row => ({ value: row.id, label: row.name, description: row.path }))}
            disabled={locked} />
        </>}
        <p>{profile ? t('仅分担这个仓库的新隔离任务。远端使用自己的模型账号，提交回到本机任务树。关闭后只暂停新任务。')
          : t('只接受已匹配仓库的任务，允许在本机运行开发工具。关闭后已启动的任务继续执行。')}</p>
        {profile && chosen && <bdi className="device-path" dir="ltr">{chosen.path}</bdi>}
        <div className="device-cap">
          <span>{t('最多同时执行')}</span>
          <div className="device-stepper">
            <button className="btn" type="button" disabled={locked || value <= 1}
              aria-label={t('减少并发数')} onClick={() => setLimit(value - 1)}><IconMinus size={14} /></button>
            <output>{t('{{count}} 项', { count: value })}</output>
            <button className="btn" type="button" disabled={locked || value >= max}
              aria-label={t('增加并发数')} onClick={() => setLimit(value + 1)}><IconPlus size={14} /></button>
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" autoFocus disabled={busy}
            onClick={() => { setError(''); setEditing(false); }}>{t('取消')}</button>
          <button type="button" className="btn primary" disabled={locked || !value} onClick={() => void save(value)}>
            {enabled ? t('保存') : profile ? t('开启分担') : t('允许接收')}
          </button>
        </div>
      </div></div>
    </div>}
    {error && <p role="alert" className="ssh-ws-error">{error}</p>}
  </div>;
}
