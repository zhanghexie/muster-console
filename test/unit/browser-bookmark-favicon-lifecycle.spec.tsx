import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useBookmarkFavicon } from '../../src/renderer/src/browser/useBookmarkFavicon';
import { initialRightWorkspace } from '../../src/shared/rightWorkspace';
import type { RightWorkspaceBridge } from '../../src/renderer/src/rightWorkspace';
import type { BrowserTabInfo } from '../../src/shared/browser';
import { currentApiMock } from './helpers/api-mock';

it('keeps the local bookmark icon silently on a cache miss and still reports IPC errors', async () => {
  const ipcError = new Error('IPC disconnected');
  const fetchIcon = vi.fn().mockResolvedValueOnce({ dataUrl: null }).mockRejectedValueOnce(ipcError);
  currentApiMock().override('browser.bookmarkFavicon', fetchIcon);
  const dispatch = vi.fn(), onError = vi.fn();
  const bridge = { model: initialRightWorkspace('ws', 'session'), dispatch } as unknown as RightWorkspaceBridge;
  const nodes = [{ id: 'site', label: 'Site', url: 'https://site.test/' }];
  const tab = { id: 'tab', url: nodes[0].url, favicon: 'https://site.test/favicon.ico' } as BrowserTabInfo;
  const view = renderHook(({ id }) => useBookmarkFavicon({ ...tab, id }, nodes, bridge, onError), { initialProps: { id: 'one' } });
  await act(async () => {});
  expect(fetchIcon).toHaveBeenCalledWith({ id: 'one' });
  expect(onError).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  await act(async () => view.rerender({ id: 'two' }));
  expect(onError).toHaveBeenCalledWith(ipcError);
  expect(dispatch).not.toHaveBeenCalled();
});

it('does not assign a late favicon to the bookmark for a previous navigation', async () => {
  const api = currentApiMock();
  const pending: Array<(result: { dataUrl: string }) => void> = [];
  api.override('browser.bookmarkFavicon', () => new Promise(resolve => pending.push(resolve)));
  const dispatch = vi.fn();
  const bridge = { model: initialRightWorkspace('ws', 'session'), dispatch } as unknown as RightWorkspaceBridge;
  const nodes = [{ id: 'old', label: 'Old', url: 'https://old.test/' }, { id: 'new', label: 'New', url: 'https://new.test/' }];
  const tab = (url: string) => ({ id: 'tab', url, title: url, favicon: 'icon', loading: false, canGoBack: false, canGoForward: false }) as BrowserTabInfo;
  function View({ url }: { url: string }) { useBookmarkFavicon(tab(url), nodes, bridge, () => {}); return null; }
  const view = render(<View url="https://old.test/"/>);
  view.rerender(<View url="https://new.test/"/>);
  await act(async () => pending[0]({ dataUrl: 'data:image/png;base64,YQ==' }));
  expect(dispatch).not.toHaveBeenCalled();
  await act(async () => pending[1]({ dataUrl: 'data:image/png;base64,Yg==' }));
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ change: expect.objectContaining({ id: 'new' }) }));
});
