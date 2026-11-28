import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useHistoryFavorites } from '../../src/renderer/src/chatSurface/useHistoryFavorites';

it('shares changes between instances while keeping histories isolated', () => {
  function View({ history, name }: { history: string; name: string }) {
    const { favoriteIds, setFavorite } = useHistoryFavorites(history);
    return <button onClick={() => setFavorite({ id: 'item', ts: 1, prompt: 'hello' }, true)}>{name}:{favoriteIds.has('item') ? 'yes' : 'no'}</button>;
  }
  localStorage.clear();
  render(<><View history="one" name="a"/><View history="one" name="b"/><View history="two" name="c"/></>);
  fireEvent.click(screen.getByText('a:no'));
  expect(screen.getByText('a:yes')).toBeTruthy();
  expect(screen.getByText('b:yes')).toBeTruthy();
  expect(screen.getByText('c:no')).toBeTruthy();
});
