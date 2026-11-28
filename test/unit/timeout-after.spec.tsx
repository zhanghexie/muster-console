import React from 'react';
import { act, render } from '@testing-library/react';
import { useTimeoutAfter } from '../../src/renderer/src/hooks/useTimeoutAfter';

it('keeps the deadline while using the committed callback and cancels when disabled', () => {
  vi.useFakeTimers();
  const callback = vi.fn();
  function Fixture({ value, enabled }: { value: string; enabled: boolean }) {
    useTimeoutAfter(enabled ? 100 : null, () => callback(value));
    return null;
  }
  const view = render(<Fixture value="old" enabled />);
  act(() => vi.advanceTimersByTime(50));
  view.rerender(<Fixture value="new" enabled />);
  act(() => vi.advanceTimersByTime(50));
  expect(callback).toHaveBeenCalledOnce();
  expect(callback).toHaveBeenCalledWith('new');
  view.rerender(<Fixture value="new" enabled={false} />);
  act(() => vi.advanceTimersByTime(200));
  expect(callback).toHaveBeenCalledOnce();
  view.unmount();
  vi.useRealTimers();
});

it('restarts when the phase changes even if the delays match', () => {
  vi.useFakeTimers();
  const callback = vi.fn();
  function Fixture({ phase }: { phase: string }) {
    useTimeoutAfter(100, () => callback(phase), phase);
    return null;
  }
  const view = render(<Fixture phase="initial"/>);
  act(() => vi.advanceTimersByTime(80));
  view.rerender(<Fixture phase="probe"/>);
  act(() => vi.advanceTimersByTime(20));
  expect(callback).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(80));
  expect(callback).toHaveBeenCalledWith('probe');
  view.unmount();
  vi.useRealTimers();
});
