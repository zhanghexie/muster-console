import { useEffect, useMemo, useRef } from 'react';
import { GIT_SCOPED_METHODS, type GitOperationScope, type GitScopedOperations } from '../../../shared/gitOperations';

export function createScopedGit(scope: GitOperationScope, isCurrent: () => boolean = () => true): GitScopedOperations {
  const owner = { ...scope };
  return new Proxy({} as GitScopedOperations, {
    get: (_target, method: keyof GitScopedOperations) => {
      if (!(GIT_SCOPED_METHODS as readonly string[]).includes(method)) return undefined;
      return async (...args: Parameters<GitScopedOperations[typeof method]>) => {
        if (!isCurrent()) throw new Error('Git panel scope changed');
        const result = await window.api.git.invokeScoped(owner, method, ...args);
        if (!isCurrent()) throw new Error('Git panel scope changed');
        return result;
      };
    }
  });
}


/** Own scoped Git IPC access, invalidating old proxies on scope change or teardown. */
export function useGitScopedOperations(scope: GitOperationScope): { git: GitScopedOperations; scope: GitOperationScope } {
  const key = JSON.stringify([scope.workspaceId, scope.rootsRevision]);
  const generation = useRef({ key });
  if (generation.current.key !== key) generation.current = { key };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return useMemo(() => {
    const token = generation.current;
    return { git: createScopedGit(scope, () => mounted.current && generation.current === token), scope };
  }, [scope.workspaceId, scope.rootsRevision]);
}
