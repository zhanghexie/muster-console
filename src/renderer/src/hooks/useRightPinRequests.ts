import { useEffect, type Dispatch, type MutableRefObject } from 'react';
import { runtimeSurface, type SessionMeta } from '../../../shared/types';
import { projectRightTabs, rightContentKey, RIGHT_UTILITY_TITLES, type RightAction, type RightContent, type RightUtilityId, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import { onRightPinRequest } from '../rightDock';
import type { useRuntimesStore } from '../store';

/** Resolve workspace-scoped pin requests against live sessions and right-panel tabs. */
export function useRightPinRequests(model: MutableRefObject<RightWorkspaceModel>, sessions: MutableRefObject<SessionMeta[]>, runtimes: MutableRefObject<ReturnType<typeof useRuntimesStore>['runtimes']>, dispatch: Dispatch<RightAction>, show: () => void): void {
  useEffect(() => onRightPinRequest(({ workspaceId, ref, command }) => {
    if (workspaceId !== model.current.workspaceId) return;
    const tabs = projectRightTabs(model.current);
    if (ref.kind === 'utility' && ref.sel.startsWith('nav:')) {
      const tab = tabs.find(tab => tab.content.kind === 'extension' && tab.content.nodeId === ref.sel.slice(4));
      if (tab) dispatch({ type: 'select', id: tab.id });
      show(); return;
    }
    const session = ref.kind === 'session' ? sessions.current.find(item => item.id === ref.sessionId) : undefined;
    const content: RightContent | null = ref.kind === 'session' ? session ? { kind: 'session', sessionId: session.id, title: session.name,
      chat: runtimeSurface(runtimes.current.find(runtime => runtime.id === session.runtime)) === 'chat' } : null
      : { kind: 'utility', sel: ref.sel as RightUtilityId, title: RIGHT_UTILITY_TITLES[ref.sel as RightUtilityId] };
    if (!content) return;
    const existing = tabs.find(tab => rightContentKey(tab.content) === rightContentKey(content));
    if (command === 'unpin') { if (existing) dispatch({ type: 'close', ids: [existing.id] }); return; }
    if (command === 'reveal' && existing) dispatch({ type: 'select', id: existing.id });
    else if (command === 'pin' && existing) {
      dispatch({ type: 'select', id: existing.id });
      if (!existing.pinned) dispatch({ type: 'pin', id: existing.id });
    } else if (command === 'pin') dispatch({ type: 'open', content, origin: 'user' });
    show();
  }), [model, sessions, runtimes, dispatch, show]);
}
