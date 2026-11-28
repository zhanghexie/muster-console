import { act, renderHook } from '@testing-library/react';
import { composerAttachmentDraft, notifyAttachmentDraft, clearAttachmentDraft } from '../../src/renderer/src/composerAttachmentDrafts';
import { useComposerAttachmentSnapshot } from '../../src/renderer/src/hooks/useComposerAttachmentSnapshot';

it('unsubscribes from the old attachment draft when the bucket changes', () => {
  const first = composerAttachmentDraft('attachment-a'), second = composerAttachmentDraft('attachment-b');
  const hook = renderHook(({ scope }) => useComposerAttachmentSnapshot(scope, true, undefined), { initialProps: { scope: 'attachment-a' } });
  expect(first.listeners.size).toBe(1);
  hook.rerender({ scope: 'attachment-b' });
  expect(first.listeners.size).toBe(0); expect(second.listeners.size).toBe(1);
  act(() => { first.pending = 1; notifyAttachmentDraft(first); });
  expect(hook.result.current.loading).toBe(false);
  act(() => { second.pending = 1; notifyAttachmentDraft(second); });
  expect(hook.result.current.loading).toBe(true);
  hook.unmount(); clearAttachmentDraft('attachment-a'); clearAttachmentDraft('attachment-b');
});
