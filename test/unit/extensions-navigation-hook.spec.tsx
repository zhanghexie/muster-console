import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ExtensionNavigationSnapshot } from '../../src/shared/extension';
import { useExtensionWorkbenchNavigation } from '../../src/renderer/src/extensionWorkbench';
import { useRightExtensionNavigation } from '../../src/renderer/src/hooks/useRightExtensionNavigation';
import { currentApiMock } from './helpers/api-mock';

it('ignores a late navigation response after switching projects away and back', async () => {
  const snapshot = (root: string, selectionRevision: number): ExtensionNavigationSnapshot => ({ workspaceId: 'nav-extension', sourceRootId: root, selectionRevision, revision: 1, libraryExpanded: false, nodes: [{ id: root, kind: 'folder', title: root, parentId: null, expanded: false }] });
  currentApiMock().override('workbench.navigation', async () => snapshot('one', 0));
  const view = renderHook(() => useExtensionWorkbenchNavigation('nav-extension'));
  await waitFor(() => expect(view.result.current.sourceRootId).toBe('one'));
  await act(async () => currentApiMock().emit('workbench:changed', snapshot('two', 1)));
  await act(async () => currentApiMock().emit('workbench:changed', snapshot('one', 2)));
  await act(async () => currentApiMock().emit('workbench:changed', snapshot('two', 1)));
  expect(view.result.current.sourceRootId).toBe('one');
  expect(view.result.current.selectionRevision).toBe(2);
});

it('deduplicates initial native reads across two subscribers to the same workspace', async () => {
  const api = currentApiMock();
  api.override('workbench.navigation', async () => ({ workspaceId: 'nav-shared', sourceRootId: 'root',
    selectionRevision: 0, revision: 1, libraryExpanded: false, nodes: [] }));
  const first = renderHook(() => useExtensionWorkbenchNavigation('nav-shared'));
  const second = renderHook(() => useExtensionWorkbenchNavigation('nav-shared'));
  await waitFor(() => expect(second.result.current.sourceRootId).toBe('root'));
  expect(first.result.current).toBe(second.result.current);
  expect(api.mockOf('workbench.navigation')).toHaveBeenCalledTimes(1);
});

it('reconciles cached docked extensions when returning from an unloaded workspace', async () => {
  const snapshot: ExtensionNavigationSnapshot = {
    workspaceId: 'right-extension-cached', sourceRootId: 'root', selectionRevision: 0, revision: 1,
    libraryExpanded: false,
    nodes: [{ kind: 'extension', id: 'entry', title: 'Extension', parentId: null, extensionId: 'example', viewId: 'main', placement: 'tab' }]
  };
  const pending: Array<(value: ExtensionNavigationSnapshot) => void> = [];
  currentApiMock().mockOf('workbench.navigation').mockResolvedValueOnce(snapshot)
    .mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  const dispatch = vi.fn(), operation = { current: null };
  const view = renderHook(({ workspaceId }) => useRightExtensionNavigation(workspaceId, operation, dispatch),
    { initialProps: { workspaceId: snapshot.workspaceId } });
  await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
  view.rerender({ workspaceId: 'right-extension-unloaded' });
  view.rerender({ workspaceId: snapshot.workspaceId });
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.lastCall?.[0]).toMatchObject({ type: 'extensions', record: false, contents: [{ nodeId: 'entry' }] });
  view.unmount();
  await act(async () => pending.forEach(resolve => resolve(snapshot)));
});
