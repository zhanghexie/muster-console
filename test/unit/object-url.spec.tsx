import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useObjectUrl } from '../../src/renderer/src/hooks/useObjectUrl';

it('revokes replaced and detached URLs while returning a fresh URL when reopening a blob', () => {
  let counter = 0;
  const createObjectURL = vi.fn(() => `blob:test-${++counter}`);
  const revokeObjectURL = vi.fn();
  const OriginalURL = globalThis.URL;
  class MockURL extends OriginalURL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  }
  vi.stubGlobal('URL', MockURL);
  try {
    const blob = new Blob(['preview']);
    const view = renderHook(({ file }) => useObjectUrl(file), { initialProps: { file: blob as Blob | null } });
    expect(view.result.current).toBe('blob:test-1');
    view.rerender({ file: null });
    expect(view.result.current).toBeNull();
    expect(revokeObjectURL.mock.calls).toEqual([['blob:test-1']]);
    view.rerender({ file: blob });
    expect(view.result.current).toBe('blob:test-2');
    view.unmount();
    expect(revokeObjectURL.mock.calls).toEqual([['blob:test-1'], ['blob:test-2']]);
  } finally {
    vi.unstubAllGlobals();
  }
});
