import { renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { setDraft } from '../../src/renderer/src/composerDrafts';
import { useComposerDraftBinding } from '../../src/renderer/src/hooks/useComposerDraftBinding';
import type { ComposerEditableHandle } from '../../src/renderer/src/components/ComposerEditable';

it('restores each draft bucket into the editor after switching', () => {
  setDraft('binding-a', 'draft a'); setDraft('binding-b', 'draft b');
  const setText = vi.fn();
  const editor = { setText } as unknown as ComposerEditableHandle;
  const hook = renderHook(({ bucket }) => {
    const ref = useRef<ComposerEditableHandle | null>(editor);
    return useComposerDraftBinding(bucket, undefined, ref);
  }, { initialProps: { bucket: 'binding-a' } });
  expect(hook.result.current.value).toBe('draft a');
  hook.rerender({ bucket: 'binding-b' });
  expect(hook.result.current.value).toBe('draft b');
  expect(setText).toHaveBeenLastCalledWith('draft b');
});
