import { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { PrDetail, PrRepoScope, PrSummary, PrVersion } from '../../../shared/githubPr';

function versionFor(pr: PrDetail): PrVersion {
  return { repository: pr.repository, number: pr.number, headSha: pr.headSha, baseSha: pr.baseSha };
}

/** Own PR detail reads and version-checked file/thread pagination while visible. */
export function usePrDetailResource(active: boolean, scope: PrRepoScope, number: number, busy: boolean,
  markSeen: (pr: PrSummary) => void, t: TFunction) {
  const [detail, setDetail] = useState<PrDetail>();
  const [loading, setLoading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [authFailed, setAuthFailed] = useState(false);
  const [error, setError] = useState('');
  const [installUrl, setInstallUrl] = useState<string>();
  const [pageBusy, setPageBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const detailGeneration = useRef(0);
  const extendedAtRefresh = useRef<number>();

  useEffect(() => {
    ++detailGeneration.current;
    if (!active) {
      setLoading(false);
      setPageBusy(false);
      return;
    }
    // Like the PR list, keep an explicitly paginated view until manual refresh.
    if (extendedAtRefresh.current === refresh) return;
    let alive = true;
    setLoading(true);
    setError('');
    setAuthFailed(false);
    setInstallUrl(undefined);
    void (async () => {
      try {
        const result = await window.api.pr.detail(scope, number);
        if (!alive || !activeRef.current) return;
        if (!result.ok) {
          setError(result.message);
          setAuthFailed(result.kind === 'auth');
          setInstallUrl(result.installUrl);
          setReadFailed(true);
          if (result.kind !== 'network' && result.kind !== 'rateLimit' && result.kind !== 'failed') setDetail(undefined);
          return;
        }
        const snapshot = result.value;
        setReadFailed(false);
        setDetail(snapshot);
        markSeen(snapshot);
      } catch {
        if (alive && activeRef.current) { setError(t('读取 GitHub 失败，请重试')); setReadFailed(true); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [active, scope, number, markSeen, refresh, t]);


  const paginate = async (kind: 'files' | 'threads') => {
    if (!activeRef.current || !detail || loading || readFailed || busy || pageBusy) return;
    const version = versionFor(detail);
    const generation = detailGeneration.current;
    const current = () => activeRef.current && generation === detailGeneration.current;
    setPageBusy(true);
    setError('');
    setAuthFailed(false);
    try {
      if (kind === 'files') {
        const result = await window.api.pr.files(scope, version, detail.filesPage + 1);
        if (!current()) return;
        if (!result.ok) { setError(result.message); setAuthFailed(result.kind === 'auth'); }
        else {
          extendedAtRefresh.current = refresh;
          setDetail(pr => pr?.headSha === version.headSha && pr.baseSha === version.baseSha ? {
            ...pr, ...result.value, files: [...new Map([...pr.files, ...result.value.files].map(item => [item.path, item])).values()],
            filesPage: pr.filesPage + 1
          } : pr);
        }
      } else if (detail.threadCursor) {
        const result = await window.api.pr.threads(scope, version, detail.threadCursor);
        if (!current()) return;
        if (!result.ok) { setError(result.message); setAuthFailed(result.kind === 'auth'); }
        else {
          extendedAtRefresh.current = refresh;
          setDetail(pr => pr?.headSha === version.headSha && pr.baseSha === version.baseSha ? { ...pr, ...result.value,
            threads: [...new Map([...pr.threads, ...result.value.threads].map(item => [item.id, item])).values()] } : pr);
        }
      }
    } catch { if (current()) setError(t('读取 GitHub 失败，请重试')); }
    finally { if (current()) setPageBusy(false); }
  };


  return { detail, setDetail, loading, readFailed, authFailed, error, setError, installUrl, setInstallUrl,
    pageBusy, setRefresh, activeRef, paginate };
}
