import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { ExtensionPublishingApi, ExtensionPublishingSession, ExtensionSubmission } from '../../../shared/extensionPublishing';
import { useInterval } from './useInterval';
import { useRequestOwner } from './useRequestOwner';
import { useScopedState } from './useScopedState';

/** Own the publishing login and submission snapshots and pending-review polling. */
export function useExtensionPublishing(api?: ExtensionPublishingApi) {
  const [session, setSession] = useScopedState<ExtensionPublishingSession | undefined>([api], undefined);
  const [mine, setMine] = useScopedState<ExtensionSubmission[]>([api], () => []);
  const owner = useRequestOwner(api);
  const committedApi = useRef(api);
  useLayoutEffect(() => { committedApi.current = api; }, [api]);
  const refresh = useCallback(async () => {
    if (!api || committedApi.current !== api) return;
    const request = owner.begin();
    const current = await api.session().catch(error => {
      if (owner.isCurrent(request) && committedApi.current === api) { setSession(undefined); setMine([]); }
      throw error;
    });
    if (!owner.isCurrent(request) || committedApi.current !== api) return;
    setSession(current);
    const submissions = current.login ? await api.mine() : [];
    if (owner.isCurrent(request) && committedApi.current === api) setMine(submissions);
  }, [api, owner, setSession, setMine]);
  useEffect(() => { void refresh().catch(() => {}); }, [refresh]);
  const pending = mine.some(row => row.status === 'checking' || row.status === 'ready');
  useInterval(pending ? 3000 : null, () => void refresh().catch(() => {}), { restartKey: refresh });
  return { session, mine, refresh };
}
