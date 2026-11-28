import React from 'react';
import { act, render } from '@testing-library/react';
import { useNativeTabActivation } from '../../src/renderer/src/browser/useNativeTabActivation';
import { currentApiMock } from './helpers/api-mock';

it('reacts to selection changes but does not override a native active update alone', () => {
  const api = currentApiMock();
  function View({ selected, active }: { selected: string; active: string }) {
    useNativeTabActivation(selected, active, true, () => {});
    return null;
  }
  const view = render(<View selected="one" active="one"/>);
  view.rerender(<View selected="one" active="two"/>);
  expect(api.mockOf('browser.activate')).not.toHaveBeenCalled();
  act(() => view.rerender(<View selected="three" active="two"/>));
  expect(api.mockOf('browser.activate')).toHaveBeenCalledWith({ id: 'three' });
});
