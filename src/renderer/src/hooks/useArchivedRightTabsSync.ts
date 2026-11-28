import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { serializeArchivedRightTabs, writeArchivedRightTabs, type readArchivedRightTabs } from '../archivedRightTabs';
import { useUiStore } from '../store';

/** Persist archive-backed tab descriptors, protecting invalid stored data from overwrite. */
export function useArchivedRightTabsSync(model: RightWorkspaceModel, loaded: ReturnType<typeof readArchivedRightTabs>): void {
  const { t } = useTranslation();
  const { flashTip } = useUiStore();
  const saved = useRef('');
  useEffect(() => {
    if (loaded.error) flashTip(t('归档标签恢复记录不可用：{{error}}', { error: loaded.error }));
  }, [loaded.error, flashTip, t]);
  useEffect(() => {
    if (loaded.error) return;
    const value = serializeArchivedRightTabs(model);
    if (value === saved.current) return;
    try { writeArchivedRightTabs(value); saved.current = value; }
    catch (error) { flashTip(t('归档标签恢复记录不可用：{{error}}', { error: error instanceof Error ? error.message : String(error) })); }
  }, [model.tabs, loaded.error, flashTip, t]);
}
