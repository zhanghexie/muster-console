import React, { createContext, useContext } from 'react';
import { useGitScopedOperations } from '../../hooks/useGitScopedOperations';
import type { GitOperationScope, GitScopedOperations } from '../../../../shared/gitOperations';

export { createScopedGit } from '../../hooks/useGitScopedOperations';

const GitWorkspaceContext = createContext<{ git: GitScopedOperations; scope: GitOperationScope } | null>(null);

export function GitWorkspaceProvider({ scope, children }: { scope: GitOperationScope; children: React.ReactNode }): React.JSX.Element {
  const api = useGitScopedOperations(scope);
  return <GitWorkspaceContext.Provider value={api}>{children}</GitWorkspaceContext.Provider>;
}

export function useScopedGit(): GitScopedOperations {
  return useGitWorkspace().git;
}

export function useGitWorkspaceScope(): GitOperationScope {
  return useGitWorkspace().scope;
}

function useGitWorkspace() {
  const api = useContext(GitWorkspaceContext);
  if (!api) throw new Error('Git workspace scope is missing');
  return api;
}
