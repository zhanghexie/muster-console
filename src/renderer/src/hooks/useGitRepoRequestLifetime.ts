import { useEffect, useRef } from 'react';

/** Own independent list, status and diff request generations for a visible Git scope. */
export function useGitRepoRequestLifetime(scope: string, active: boolean) {
  const mounted = useRef(true);
  const list = useRef(0), status = useRef(0), diff = useRef(0);
  const scopeRef = useRef(scope);
  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    list.current++; status.current++; diff.current++;
  }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => { list.current++; status.current++; diff.current++; }, [scope]);
  useEffect(() => {
    if (!active) { list.current++; status.current++; diff.current++; }
  }, [active]);
  return { mounted, list, status, diff, scopeRef };
}
