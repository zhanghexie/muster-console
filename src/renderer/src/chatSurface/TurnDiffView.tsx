import { BrandLoading } from '../components/BrandLoader';
import { lazy, Suspense } from 'react';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useTranslation } from 'react-i18next';
import type { TurnChangeTarget } from '../../../shared/turnChanges';
import { turnChangeDisplayText } from '../turnChangeDisplay';

const FileDiffView = lazy(() => import('../panels/FileDiffView').then(m => ({ default: m.FileDiffView })));

/** Mounted on demand; stale responses never replace a newly selected file. */
export function TurnDiffView({ target, file, onError }: { target: TurnChangeTarget; file: string; onError?: () => void }) {
  const { t } = useTranslation();
  const state = useAsyncQuery([target.kind, target.id, target.messageId, file, t], async () => {
    const result = await window.api.turnChanges.diff(target, file);
    if (!result.ok) throw result.error ?? t('无法读取本轮 Diff');
    return result.diff ?? '';
  }, onError);
  return state.loading ? <p className="turn-changes-note" role="status"><BrandLoading>{t('正在读取 Diff…')}</BrandLoading></p> : state.error != null ? <p className="turn-changes-note" role="alert">{turnChangeDisplayText(String(state.error), t)}</p> :
    <Suspense fallback={<p role="status"><BrandLoading>{t('正在读取 Diff…')}</BrandLoading></p>}><FileDiffView diffText={state.data ?? ''}/></Suspense>;
}
