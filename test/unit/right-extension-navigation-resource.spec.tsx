import { act, renderHook, waitFor } from '@testing-library/react';
import type { ExtensionNavigationSnapshot } from '../../src/shared/extension';
import { useRightExtensionNavigation } from '../../src/renderer/src/hooks/useRightExtensionNavigation';
import { currentApiMock } from './helpers/api-mock';

it('扩展导航只记录同一工作区和根身份的变更，操作中保留引用', async () => {
  const initial: ExtensionNavigationSnapshot = { workspaceId: 'right-history', sourceRootId: 'root', selectionRevision: 1, revision: 1, nodes: [], libraryExpanded: false };
  const operation = { current: { extensions: ['held'] } }, dispatch = vi.fn();
  const api = currentApiMock();
  api.override('workbench.navigation', async () => initial);
  const view = renderHook(() => useRightExtensionNavigation(initial.workspaceId, operation, dispatch));
  await waitFor(() => expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ held: ['held'], record: false })));
  act(() => api.emit('workbench:changed', { ...initial, revision: 2 }));
  expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ record: true }));
  act(() => api.emit('workbench:changed', { ...initial, sourceRootId: 'other', selectionRevision: 2 }));
  expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ record: false }));
  view.unmount();
});
