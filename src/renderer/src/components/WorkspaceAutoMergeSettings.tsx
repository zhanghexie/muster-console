import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorMessage } from '../../../shared/errors';
import type { WorkspaceAutoMergeSnapshot } from '../../../shared/workspaceAutoMerge';
import { useExternalEvent } from '../hooks/useExternalEvent';
import { SettingRow, Switch } from './settings/shared';

export function WorkspaceAutoMergeSettings({ workspaceId, active = true, busy }: { workspaceId: string; active?: boolean; busy?: boolean }): React.JSX.Element {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<WorkspaceAutoMergeSnapshot>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const subscribe = useCallback((receive: (next: WorkspaceAutoMergeSnapshot) => void) => {
    let active = true, pushed = false;
    const unsubscribe = window.api.on('workspace:autoMergeChanged', next => {
      if (next.workspaceId !== workspaceId) return;
      pushed = true;
      receive(next);
    });
    void window.api.workspaces.getAutoMerge(workspaceId).then(next => {
      if (active && !pushed && next?.workspaceId === workspaceId) receive(next);
    }).catch((error: unknown) => { if (active && !pushed) setError(errorMessage(error)); });
    return () => { active = false; unsubscribe(); };
  }, [workspaceId]);
  useExternalEvent(active ? subscribe : null, setSnapshot);

  const policy = snapshot?.workspaceId === workspaceId ? snapshot.policy : undefined;
  const save = async (enabled: boolean) => {
    if (!policy || saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = await window.api.workspaces.setAutoMerge(workspaceId, enabled, policy.revision);
      setSnapshot(current => current?.workspaceId === workspaceId && current.policy.revision >= saved.policy.revision ? current : saved);
    }
    catch (error) { setError(errorMessage(error)); }
    finally { setSaving(false); }
  };
  const labels = {
    reviewing: t('审核中'),
    manual: t('等待人工确认'),
    merged: t('已自动合入'),
    'manual-merged': t('人工确认后合入'),
    failed: t('合入失败'),
    partial: t('部分仓库已合入')
  };
  return <section className="workspace-auto-merge">
    <SettingRow title={t('自动合入')} desc={t('允许审核通过的隔离任务自动合入。设置即时生效，关闭后每次合入都需确认。')}>
      <Switch label={t('自动合入')} checked={policy?.enabled ?? false} disabled={!active || !policy || saving || busy}
        onChange={next => void save(next)} />
    </SettingRow>
    {error && <p role="alert">{error}</p>}
    {policy && !!snapshot?.recent.length && <ul aria-label={t('最近合入记录')}>
      {snapshot.recent.slice(0, 4).map(attempt => <li key={attempt.id}>
        <strong><span>{labels[attempt.status]}</span> · {attempt.sessionName}</strong>
        {attempt.reason && <p>{attempt.reason}</p>}
        {attempt.review?.reason && attempt.review.reason !== attempt.reason && <p>{attempt.review.reason}</p>}
      </li>)}
    </ul>}
  </section>;
}
