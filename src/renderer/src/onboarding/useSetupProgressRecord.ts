import { useEffect, useState } from 'react';
import { t } from '../../../shared/i18n';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { showTip } from '../tips';
import { readSetupProgress, reconcileSetupStep, writeSetupProgress, type DeferredSetupStep, type SetupState } from './setupProgress';

const emptyDeferred: readonly DeferredSetupStep[] = [];

/** Persist the onboarding record as workspaces and sessions become available. */
export function useSetupProgressRecord(workspacesKnown: boolean, hasWorkspaces: boolean, workspaceId: string | null, hasSession: boolean) {
  const [record, setRecord] = useState(readSetupProgress);
  const [notice, setNotice] = useState<string>();
  const deferred = record?.deferred ?? emptyDeferred;
  // A seeded development sandbox is the only automatic exemption. A restored
  // workspace in a product profile does not prove the user took the tour.
  const checkSandbox = workspacesKnown && hasWorkspaces && !record;
  const sandbox = useAsyncQuery(checkSandbox ? ['sandbox'] : null, () => window.api.sandbox.getInfo());
  const progress = checkSandbox && sandbox.data?.enabled ? 'done' : reconcileSetupStep(record, workspaceId, hasSession);

  const save = (next: SetupState): void => {
    setRecord(next);
    if (writeSetupProgress(next)) { setNotice(undefined); return; }
    const message = t('无法保存引导进度，重启后可能需要重新进入这一步。');
    showTip(message, { tone: 'error' });
    setNotice(message);
  };
  useEffect(() => {
    if (!workspacesKnown || (!record && progress !== 'done') || record?.step === progress) return;
    save({ ...record, step: progress, deferred: [...deferred] });
  }, [workspacesKnown, record, progress, deferred]);

  return { record, deferred, progress, checkingSandbox: sandbox.loading, notice, setNotice, save };
}
