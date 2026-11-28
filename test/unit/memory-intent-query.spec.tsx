import React from 'react';
import { renderWithAppTips as render, findAppTip } from './helpers/app-tips';
import { IntentTab } from '../../src/renderer/src/components/MemoryIntentTab';
import { currentApiMock } from './helpers/api-mock';

it('reports a failed intent read', async () => {
  currentApiMock().override('memoryCenter.intents', async () => { throw new Error('intent read failed'); });
  render(<IntentTab/>);
  expect((await findAppTip()).textContent).toContain('intent read failed');
});
