import { createContext } from 'react';
import { isWorktreeDiskSpaceFailure, type WorktreeDiskSpaceFailure } from '../../shared/worktreeStoragePolicy';

export const OpenWorktreeStorage = createContext<((sessionId: string) => void) | null>(null);

async function readCreationResult<T>(request: Promise<T | WorktreeDiskSpaceFailure>): Promise<T> {
  const result = await request;
  if (isWorktreeDiskSpaceFailure(result)) throw result;
  return result;
}

export function createTaskSession(options: NonNullable<Parameters<typeof window.api.sessions.create>[0]>) {
  return readCreationResult(window.api.sessions.create({ ...options, reportWorktreeDiskSpace: true }));
}

export function delegateTaskSession(options: Parameters<typeof window.api.sessions.delegate>[0]) {
  return readCreationResult(window.api.sessions.delegate({ ...options, reportWorktreeDiskSpace: true }));
}
