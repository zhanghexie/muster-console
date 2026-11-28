import { act, renderHook } from '@testing-library/react';
import { useDomEvent } from '../../src/renderer/src/hooks/useDomEvent';

test('document events use the committed callback with a stable registration and matching cleanup', () => {
  const add = vi.spyOn(document, 'addEventListener');
  const remove = vi.spyOn(document, 'removeEventListener');
  const oldHandler = vi.fn();
  const newHandler = vi.fn();
  const hook = renderHook(({ active, handler }) => useDomEvent(active ? document : null, 'pointerdown', handler, true),
    { initialProps: { active: true, handler: oldHandler } });
  hook.rerender({ active: true, handler: newHandler });
  const pointer = new Event('pointerdown');
  act(() => { document.dispatchEvent(pointer); });
  expect(oldHandler).not.toHaveBeenCalled();
  expect(newHandler).toHaveBeenCalledWith(pointer);
  const registrations = add.mock.calls.filter(([name]) => name === 'pointerdown');
  expect(registrations).toHaveLength(1);
  expect(registrations[0][2]).toEqual({ capture: true, passive: undefined });

  hook.rerender({ active: false, handler: newHandler });
  expect(remove).toHaveBeenCalledWith('pointerdown', registrations[0][1], true);
  act(() => { document.dispatchEvent(pointer); });
  expect(newHandler).toHaveBeenCalledTimes(1);
  add.mockRestore();
  remove.mockRestore();
});
