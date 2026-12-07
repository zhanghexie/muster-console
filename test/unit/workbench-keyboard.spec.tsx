import React, { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { KeybindingProvider, useOverlayDismiss } from '../../src/renderer/src/keybindings/KeybindingHost';
import { focusWorkbenchComposer, useWorkbenchKeyboard } from '../../src/renderer/src/hooks/useWorkbenchKeyboard';

function Workbench({ overlay, close, navigate, scheduler = false }: {
  overlay?: boolean; close: () => void; navigate: (page: string) => boolean; scheduler?: boolean;
}): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null), sink = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlay === true, close);
  useWorkbenchKeyboard({ sink, switchPage: navigate, focusComposer: () => focusWorkbenchComposer(root.current!, 'terminal') });
  return <div ref={root}>
    <div ref={sink} className="app-key-sink" role="group" aria-label="工作台键盘导航" tabIndex={-1} />
    <section data-h-page="terminal"><div className="agent-composer"><textarea aria-label="会话输入" /></div></section>
    {scheduler && <section className="agent-float-panel is-open"><div className="agent-composer"><textarea aria-label="调度输入" /></div></section>}
  </div>;
}

it('让浮层优先处理 Esc，再退回根焦点。只有根焦点接管方向键和斜杠', async () => {
  const close = vi.fn(), navigate = vi.fn(() => true);
  const tree = (overlay: boolean) => <KeybindingProvider><Workbench overlay={overlay} close={close} navigate={navigate} /></KeybindingProvider>;
  const view = render(tree(true));
  await act(async () => {});
  const editor = screen.getByRole('textbox', { name: '会话输入' });
  const root = screen.getByRole('group', { name: '工作台键盘导航' });
  editor.focus();
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(editor);
  view.rerender(tree(false));
  fireEvent.keyDown(editor, { key: 'Escape', isComposing: true });
  fireEvent.keyDown(editor, { key: 'ArrowRight' });
  expect(navigate).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(editor);
  fireEvent.keyDown(editor, { key: 'Escape' });
  expect(document.activeElement).toBe(root);
  fireEvent.keyDown(root, { key: 'ArrowRight' });
  fireEvent.keyDown(root, { key: 'ArrowLeft' });
  expect(navigate.mock.calls).toEqual([['git'], ['terminal']]);
  fireEvent.keyDown(root, { key: '/' });
  expect(document.activeElement).toBe(editor);
});

it('斜杠先聚焦可见的调度输入', async () => {
  render(<KeybindingProvider><Workbench scheduler close={vi.fn()} navigate={vi.fn(() => true)} /></KeybindingProvider>);
  await act(async () => {});
  const root = screen.getByRole('group', { name: '工作台键盘导航' });
  root.focus();
  fireEvent.keyDown(root, { key: '/' });
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '调度输入' }));
});
