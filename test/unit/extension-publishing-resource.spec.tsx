import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useExtensionPublishing } from '../../src/renderer/src/hooks/useExtensionPublishingResource';
import type { ExtensionPublishingApi, ExtensionPublishingSession } from '../../src/shared/extensionPublishing';

it('isolates sessions when the publishing connection changes during a read', async () => {
  let resolveOld!: (session: ExtensionPublishingSession) => void;
  const oldApi = { session: vi.fn(() => new Promise(resolve => { resolveOld = resolve; })), mine: vi.fn(async () => []) } as unknown as ExtensionPublishingApi;
  const newApi = { session: vi.fn(async () => ({ available: true, login: 'new', reviewer: false })), mine: vi.fn(async () => []) } as unknown as ExtensionPublishingApi;
  function View({ api }: { api: ExtensionPublishingApi }) {
    const { session } = useExtensionPublishing(api);
    return <output>{session?.login ?? 'none'}</output>;
  }
  const view = render(<View api={oldApi}/>);
  view.rerender(<View api={newApi}/>);
  await screen.findByText('new');
  await act(async () => resolveOld({ available: true, login: 'old', reviewer: false }));
  expect(screen.getByText('new')).toBeTruthy();
  expect(oldApi.mine).not.toHaveBeenCalled();
  await waitFor(() => expect(newApi.mine).toHaveBeenCalledOnce());
});
