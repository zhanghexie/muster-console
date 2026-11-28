import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useBrowserWorkspaceBridge } from '../../src/renderer/src/browser/useBrowserWorkspaceBridge';
import { initialRightWorkspace, reduceRightWorkspace, activeRightTab } from '../../src/shared/rightWorkspace';
import type { RightWorkspaceBridge } from '../../src/renderer/src/rightWorkspace';
import { currentApiMock } from './helpers/api-mock';

it('releases a restored native tab if its workspace owner unmounts before open resolves', async () => {
  const api = currentApiMock();
  let resolveOpen!: (value: { id: string }) => void;
  api.override('browser.open', () => new Promise(resolve => { resolveOpen = resolve; }));
  api.override('browser.close', async () => ({ ok: true }));
  let model = reduceRightWorkspace(initialRightWorkspace('ws', 'session'), { type: 'hydrate', workspaceId: 'ws' });
  model = reduceRightWorkspace(model, { type: 'open', content: { kind: 'web', browserId: '', url: 'https://example.test/', title: 'Example' } });
  const dispatch = vi.fn();
  const bridge = { model, current: activeRightTab(model), dispatch, toolbar: null, resourceHosts: { files: null, git: null, browser: null }, open: () => {}, registerFile: () => {} } satisfies RightWorkspaceBridge;
  function View() {
    useBrowserWorkspaceBridge({ bridge, payload: { tabs: [], activeId: null }, nativeReady: true, shown: true, onSideTab: () => {}, requestShowWorkspace: () => {}, onError: () => {} });
    return null;
  }
  const view = render(<View/>);
  await waitFor(() => expect(api.mockOf('browser.open')).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => resolveOpen({ id: 'late' }));
  expect(api.mockOf('browser.close')).toHaveBeenCalledWith({ id: 'late' });
  expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'bindWeb', browserId: 'late' }));
});
