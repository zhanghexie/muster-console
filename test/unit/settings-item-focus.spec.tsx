import React, { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { useSettingsItemFocus } from '../../src/renderer/src/hooks/useSettingsItemFocus';

describe('settings item focus', () => {
  it('reveals a delayed item and removes the highlight on unmount', () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    function Probe() {
      const root = useRef<HTMLDivElement>(null);
      useSettingsItemFocus(root, { id: 'target', n: 0 }, 'general', true, undefined);
      return <div ref={root}><details><div data-settings-item="target" /></details></div>;
    }
    const view = render(<Probe />);
    const item = view.container.querySelector<HTMLElement>('[data-settings-item]')!;
    item.scrollIntoView = scroll;
    act(() => vi.advanceTimersByTime(0));
    expect(item.closest('details')!.open).toBe(true);
    expect(item.classList.contains('is-settings-flash')).toBe(true);
    expect(scroll).toHaveBeenCalled();
    view.unmount();
    expect(item.classList.contains('is-settings-flash')).toBe(false);
    vi.useRealTimers();
  });
});
