import { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { GitHubConnection, PrFilter, PrRepoScope, PrRepository, PrResult, PrSummary } from '../../../shared/githubPr';

type Failure = Extract<PrResult<never>, { ok: false }>;
const POLL_INTERVAL = 45_000;
const AUTH_STATUS_INTERVAL = 1000;

/** Own the connection, repository and PR-list reads, paging and visibility polling. */
export function usePrListResource(active: boolean, scope: PrRepoScope, accountRevision: number, t: TFunction) {
  const [connection, setConnection] = useState<GitHubConnection>();
  const [repository, setRepository] = useState<PrRepository>();
  const [filter, setFilter] = useState<PrFilter>('authored');
  const [prs, setPrs] = useState<PrSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [failure, setFailure] = useState<Failure>();
  const [loading, setLoading] = useState(false);
  const activeList = useRef<(() => void) | null>(null);
  const more = useRef<object | null>(null);
  const extended = useRef(false);
  const listOwner = useRef<object>({});
  const listIdentity = useRef<{ login: string; repository: string }>();
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (!active) {
      setLoading(false);
      return;
    }
    const owner = {};
    listOwner.current = owner;
    let stopped = false;
    let running = false;
    let queued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !stopped && activeRef.current && listOwner.current === owner;
    const forgetRepository = () => {
      listIdentity.current = undefined;
      extended.current = false;
      setRepository(undefined);
      setPrs([]);
      setCursor(null);
      setSelected(null);
    };
    const refresh = async (mode: 'poll' | 'resume' | 'manual' = 'poll') => {
      if (!current() || document.hidden) return;
      if (more.current === owner || (mode === 'poll' && extended.current)) {
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), POLL_INTERVAL);
        return;
      }
      if (running) { queued = true; return; }
      running = true;
      if (mode === 'manual') extended.current = false;
      clearTimeout(timer);
      setLoading(true);
      let wait = POLL_INTERVAL;
      try {
        const account = await window.api.pr.connection();
        if (!current()) return;
        if (!account.ok) {
          setFailure(account);
          if (account.kind === 'auth' || account.kind === 'configuration') {
            forgetRepository();
            setConnection({ state: account.kind === 'auth' ? 'signedOut' : 'unconfigured' });
          }
          return;
        }
        setConnection(account.value);
        if (account.value.state === 'pending') wait = AUTH_STATUS_INTERVAL;
        if (account.value.state !== 'connected') { forgetRepository(); setFailure(undefined); return; }
        const login = account.value.login.toLowerCase();
        if (listIdentity.current && listIdentity.current.login !== login) forgetRepository();
        const repo = await window.api.pr.repository(scope);
        if (!current()) return;
        if (!repo.ok) {
          if (repo.kind !== 'network' && repo.kind !== 'rateLimit' && repo.kind !== 'failed') forgetRepository();
          setFailure(repo);
          return;
        }
        const repository = repo.value.name.toLowerCase();
        if (listIdentity.current && listIdentity.current.repository !== repository) forgetRepository();
        listIdentity.current = { login, repository };
        setRepository(repo.value);
        if (extended.current) { setFailure(undefined); return; }
        const page = await window.api.pr.list(scope, filter);
        if (!current()) return;
        if (!page.ok) {
          if (page.kind !== 'network' && page.kind !== 'rateLimit' && page.kind !== 'failed') forgetRepository();
          setFailure(page);
          return;
        }
        setFailure(undefined);
        setPrs(page.value.prs);
        setCursor(page.value.cursor);
      } catch {
        if (current()) setFailure({ ok: false, kind: 'network', message: t('读取 GitHub 失败，请重试') });
      } finally {
        running = false;
        if (current()) {
          setLoading(false);
          const next = queued ? 0 : wait;
          queued = false;
          timer = setTimeout(() => void refresh(), next);
        }
      }
    };
    activeList.current = () => { void refresh('manual'); };
    void refresh('resume');
    const show = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', show);
    window.addEventListener('focus', show);
    return () => {
      stopped = true;
      listOwner.current = {};
      activeList.current = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('focus', show);
    };
  }, [active, scope, filter, accountRevision, t]);


  const loadMore = async () => {
    const owner = listOwner.current;
    if (!cursor || more.current === owner || loading) return;
    more.current = owner;
    setLoading(true);
    try {
      const result = await window.api.pr.list(scope, filter, cursor);
      if (owner !== listOwner.current) return;
      if (result.ok) {
        extended.current = true;
        setPrs(prev => [...new Map([...prev, ...result.value.prs].map(pr => [pr.number, pr])).values()]);
        setCursor(result.value.cursor);
      } else setFailure(result);
    } catch {
      if (owner === listOwner.current) setFailure({ ok: false, kind: 'network', message: t('读取 GitHub 失败，请重试') });
    } finally {
      if (more.current === owner) more.current = null;
      if (owner === listOwner.current) setLoading(false);
    }
  };


  return { connection, setConnection, repository, setRepository, filter, setFilter, prs, setPrs, cursor, setCursor,
    selected, setSelected, failure, setFailure, loading, activeList, extended, listOwner, listIdentity, activeRef, loadMore };
}
