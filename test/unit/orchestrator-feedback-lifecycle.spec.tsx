import React from 'react';
import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { reportOrchestratorFeedback, useOrchestratorFeedback } from '../../src/renderer/src/chatSurface/orchestratorFeedback';

it('keeps a surviving surface notification sink after another surface unmounts', () => {
  const notify = vi.fn();
  function Surface() { useOrchestratorFeedback(notify); return null; }
  const first = render(<Surface/>);
  const second = render(<Surface/>);
  second.unmount();
  act(() => reportOrchestratorFeedback('still active'));
  expect(notify).toHaveBeenCalledWith('still active');
  first.unmount();
  act(() => reportOrchestratorFeedback('closed'));
  expect(notify).toHaveBeenCalledTimes(1);
});
