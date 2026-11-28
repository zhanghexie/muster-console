import { useEffect, useState } from 'react';
import { persistNav, readPersistedNav, type MobilePage } from './nav';

function validStack(pages: MobilePage[], workspaces: ReadonlyArray<{ id: string }>, sessions: ReadonlyArray<{ id: string }>): MobilePage[] {
  if (!workspaces.length || pages.length <= 1) return pages;
  const workspace = pages[1];
  if (workspace?.kind !== 'workspace' || !workspaces.some(item => item.id === workspace.wsId)) return pages.slice(0, 1);
  const chat = pages[2];
  if (!chat) return pages;
  if (chat.kind !== 'chat' || chat.wsId !== workspace.wsId) return pages.slice(0, 2);
  const { target } = chat;
  return target.kind === 'dispatch' || sessions.some(session => session.id === target.sessionId) ? pages : pages.slice(0, 2);
}

/** Persist the mobile page stack and bound restore to surviving workspaces and sessions. */
export function useMobileNavigation(workspaces: ReadonlyArray<{ id: string }>, sessions: ReadonlyArray<{ id: string }>) {
  const [pages, setPages] = useState<MobilePage[]>(() => readPersistedNav() ?? [{ kind: 'workspaces' }]);
  const current = validStack(pages, workspaces, sessions);
  if (current !== pages) setPages(current);
  useEffect(() => persistNav(current), [current]);
  return [current, setPages] as const;
}
