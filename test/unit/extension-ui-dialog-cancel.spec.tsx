import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StoreProvider, useUiStore } from '../../src/renderer/src/store';
import { ExtensionUiDialog } from '../../src/renderer/src/components/ExtensionUiDialog';
import { closeTopOverlay } from '../../src/renderer/src/keybindings/overlayStack';
import { currentApiMock } from './helpers/api-mock';
import type { UiDialogRequest } from '../../src/shared/uiDialog';
function Harness({ capture }: { capture?: (id: string, value: string | undefined) => void }) {
  const { dialogs, respondDialog } = useUiStore();
  const request = dialogs[0] ?? null;
  React.useLayoutEffect(() => {
    if (request) capture?.(request.requestId, document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value);
  }, [request, capture]);
  return <ExtensionUiDialog request={request} onRespond={respondDialog} />;
}
async function mount(capture?: (id: string, value: string | undefined) => void) {
  await act(async () => { render(<StoreProvider><Harness capture={capture} /></StoreProvider>); });
}
const prompt = (requestId: string): Extract<UiDialogRequest, { kind: 'prompt' }> => ({ requestId, kind: 'prompt', title: requestId, placeholder: requestId });
const emit = (request: UiDialogRequest) => act(() => currentApiMock().emit('ui:dialog', request));
const close = (requestId: string) => act(() => currentApiMock().emit('ui:dialogClosed', { requestId }));
describe('host cancellation of extension dialogs', () => {
  it('initializes the next queued prompt before it is committed', async () => {
    const capture = vi.fn();
    await mount(capture);
    emit({ ...prompt('first'), defaultValue: 'first value' });
    emit({ ...prompt('second'), defaultValue: 'second value' });
    close('first');
    expect(capture).toHaveBeenLastCalledWith('second', 'second value');
  });
  it('removes only the cancelled queued id and releases Esc as the active dialog exits', async () => {
    await mount(); emit(prompt('active')); emit(prompt('queued'));
    close('queued'); expect(screen.getByRole('dialog').textContent).toContain('active');
    const input = screen.getByPlaceholderText('active');
    close('active');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(closeTopOverlay()).toBe(false);
    expect(currentApiMock().mockOf('dialogRespond')).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('keeps the next dialog after a stale close and responds with its actual request id', async () => {
    const user = userEvent.setup(); await mount(); emit(prompt('first')); emit(prompt('second'));
    close('first'); close('first');
    expect(screen.getByRole('dialog').textContent).toContain('second');
    await user.type(screen.getByPlaceholderText('second'), 'answer');
    await user.click(screen.getByRole('button', { name: '确定' }));
    expect(currentApiMock().mockOf('dialogRespond')).toHaveBeenCalledWith('second', { cancelled: false, value: 'answer' });
  });
});
