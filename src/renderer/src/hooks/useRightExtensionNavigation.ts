import { useCallback, useLayoutEffect, useRef, type Dispatch, type MutableRefObject } from 'react';
import type { ExtensionNavigationSnapshot } from '../../../shared/extension';
import type { RightAction } from '../../../shared/rightWorkspace';
import { subscribeExtensionNavigation } from '../extensionWorkbench';
import { useExternalEvent } from './useExternalEvent';

/** Reconcile native navigation snapshots with the current right workspace tabs. */
export function useRightExtensionNavigation(workspaceId: string,
  operation: MutableRefObject<{ extensions: string[] } | null>, dispatch: Dispatch<RightAction>): () => void {
  const last = useRef<ExtensionNavigationSnapshot | null>(null);
  const committed = useRef({ workspaceId, dispatch });

  useLayoutEffect(() => {
    if (committed.current.workspaceId !== workspaceId) last.current = null;
    committed.current = { workspaceId, dispatch };
  }, [workspaceId, dispatch]);
  const subscribe = useCallback((receive: (snapshot: ExtensionNavigationSnapshot) => void) =>
    workspaceId ? subscribeExtensionNavigation(workspaceId, receive) : () => {}, [workspaceId]);
  const reconcile = useCallback((navigation: ExtensionNavigationSnapshot, record: boolean) => {
    const current = committed.current;
    if (navigation.workspaceId !== current.workspaceId || !navigation.sourceRootId) return;
    const extensions = navigation.nodes.filter(node => node.kind === 'extension');
    current.dispatch({ type: 'extensions',
      contents: extensions.filter(node => node.placement === 'tab')
        .map(node => ({ kind: 'extension', nodeId: node.id, title: node.title })),
      available: extensions.map(node => node.id),
      held: operation.current?.extensions,
      record
    });
  }, [operation]);
  useExternalEvent(subscribe, navigation => {
    const previous = last.current;
    if (navigation === previous) return;
    last.current = navigation;
    reconcile(navigation, !!previous && previous.workspaceId === navigation.workspaceId &&
      previous.sourceRootId === navigation.sourceRootId && previous.selectionRevision === navigation.selectionRevision);
  });
  return useCallback(() => { if (last.current) reconcile(last.current, false); }, [reconcile]);
}
