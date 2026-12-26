import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { GlobalBoard } from '../../src/renderer/src/panels/GlobalBoard';
import { emptyFreeViewLayout } from '../../src/renderer/src/panels/freeViewGeom';
import { getFreeViewLayout, setFreeViewLayout } from '../../src/renderer/src/panels/freeViewStore';
import { StoreProvider } from '../../src/renderer/src/store';
import type { SessionMeta } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';

const session: SessionMeta = {
  id: 'session-1',
  name: '待改名会话',
  type: 'terminal',
  launchKind: 'agent',
  runtime: 'pi',
  status: 'running',
  lifecycle: 'idle',
  createdAt: 1
};
const otherSession = { ...session, id: 'session-2', name: '另一个会话' };

function renderBoard(board = <BoardPanel />): void {
  currentApiMock().override('sessions.list', async () => ({
    sessions: [session, otherSession],
    activeId: session.id
  }));
  render(<StoreProvider>{board}</StoreProvider>);
}

async function openFreeBoard(board?: React.JSX.Element) {
  renderBoard(board);
  fireEvent.click(screen.getByRole('tab', { name: '自由' }));
  const firstName = await screen.findByText(session.name, { selector: '.fc-node .board-card-name' });
  const otherName = screen.getByText(otherSession.name, { selector: '.fc-node .board-card-name' });
  const firstCard = firstName.closest<HTMLElement>('[data-cnode]')!;
  const otherCard = otherName.closest<HTMLElement>('[data-cnode]')!;
  return { firstCard, otherCard, viewport: firstCard.closest<HTMLElement>('.fc-viewport')! };
}

async function startRename(card: HTMLElement): Promise<HTMLInputElement> {
  fireEvent.contextMenu(card);
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '重命名' }));
  return within(card).getByRole<HTMLInputElement>('textbox');
}

beforeEach(() => {
  setFreeViewLayout(emptyFreeViewLayout());
});

afterEach(() => vi.unstubAllGlobals());

it('自由视图右键重命名会聚焦输入框并全选原名称', async () => {
  const { firstCard } = await openFreeBoard();
  const input = await startRename(firstCard);

  expect(input.classList.contains('session-rename-input')).toBe(true);
  expect(input.value).toBe(session.name);
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, session.name.length]);
  expect(document.querySelectorAll('.session-rename-input')).toHaveLength(1);
});

it('在自由视图按 Enter 提交会话名一次', async () => {
  const { firstCard } = await openFreeBoard();
  const input = await startRename(firstCard);
  fireEvent.change(input, { target: { value: '  新的会话名  ' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  const rename = currentApiMock().mockOf('sessions.rename');
  expect(rename).toHaveBeenCalledTimes(1);
  expect(rename).toHaveBeenCalledWith(session.id, '新的会话名');
  expect(within(firstCard).queryByRole('textbox')).toBeNull();
});

it('在自由视图按 Escape 取消并恢复原名称', async () => {
  const { firstCard } = await openFreeBoard();
  const input = await startRename(firstCard);
  fireEvent.change(input, { target: { value: '不应保存的名字' } });
  fireEvent.keyDown(input, { key: 'Escape' });

  expect(currentApiMock().mockOf('sessions.rename')).not.toHaveBeenCalled();
  expect(within(firstCard).queryByRole('textbox')).toBeNull();
  expect(within(firstCard).getByText(session.name)).toBeTruthy();
});

it('全局快捷键优先取消画布重命名，下一次 Escape 才关闭看板', async () => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  }));
  const closeBoard = vi.fn();
  const { firstCard } = await openFreeBoard(
    <KeybindingProvider>
      <GlobalBoard open onOpen={vi.fn()} onClose={closeBoard} />
    </KeybindingProvider>
  );
  const input = await startRename(firstCard);
  fireEvent.change(input, { target: { value: '不应保存的名字' } });

  fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
  expect(document.activeElement).toBe(input);
  expect(closeBoard).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(closeBoard).not.toHaveBeenCalled();
  expect(within(firstCard).queryByRole('textbox')).toBeNull();
  expect(currentApiMock().mockOf('sessions.rename')).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(closeBoard).toHaveBeenCalledOnce();
});

it('自由视图重命名输入框失焦时提交', async () => {
  const { firstCard } = await openFreeBoard();
  const input = await startRename(firstCard);
  fireEvent.change(input, { target: { value: '失焦保存的名字' } });
  act(() => screen.getByRole('tab', { name: '自由' }).focus());

  expect(currentApiMock().mockOf('sessions.rename')).toHaveBeenCalledWith(session.id, '失焦保存的名字');
  expect(within(firstCard).queryByRole('textbox')).toBeNull();
});

it.each([
  ['原生组合状态', { isComposing: true }],
  ['兼容键码', { keyCode: 229 }]
] as const)('输入法候选使用%s时，Enter 和 Escape 保留重命名编辑', async (_label, keyboardEvent) => {
  const { firstCard } = await openFreeBoard();
  const input = await startRename(firstCard);
  fireEvent.change(input, { target: { value: '候选名称' } });
  fireEvent.keyDown(input, { key: 'Enter', ...keyboardEvent });
  fireEvent.keyDown(input, { key: 'Escape', ...keyboardEvent });

  const rename = currentApiMock().mockOf('sessions.rename');
  expect(rename).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(rename).toHaveBeenCalledWith(session.id, '候选名称');
});

it('在重命名输入框中点击、拖选和输入时保留画布的多选与节点位置', async () => {
  const { firstCard, otherCard, viewport } = await openFreeBoard();
  const setPointerCapture = vi.fn();
  Object.assign(viewport, { setPointerCapture, hasPointerCapture: () => false });
  const press = { button: 0, pointerId: 1, clientX: 20, clientY: 20 };
  fireEvent.pointerDown(firstCard, press);
  fireEvent.pointerUp(viewport, press);
  fireEvent.pointerDown(otherCard, { ...press, ctrlKey: true });
  fireEvent.pointerUp(viewport, { ...press, ctrlKey: true });
  expect(firstCard.classList.contains('is-selected')).toBe(true);
  expect(otherCard.classList.contains('is-selected')).toBe(true);
  expect(setPointerCapture).toHaveBeenCalledTimes(2);

  const input = await startRename(firstCard);
  const positions = getFreeViewLayout().nodes;
  setPointerCapture.mockClear();
  const bubbled = vi.fn();
  const listeners = new window.AbortController();
  for (const eventName of ['pointerdown', 'click', 'dblclick']) {
    window.addEventListener(eventName, bubbled, { signal: listeners.signal });
  }
  try {
    const drag = { ...press, clientX: 100, clientY: 40 };
    fireEvent.pointerDown(input, press);
    fireEvent.pointerMove(input, drag);
    fireEvent.pointerUp(input, drag);
    fireEvent.click(input);
    fireEvent.doubleClick(input);
    fireEvent.keyDown(input, { key: ' ', code: 'Space' });
    fireEvent.change(input, { target: { value: '输入 新名称' } });
  } finally {
    listeners.abort();
  }

  expect(bubbled).not.toHaveBeenCalled();
  expect(setPointerCapture).not.toHaveBeenCalled();
  expect(getFreeViewLayout().nodes).toEqual(positions);
  expect(firstCard.classList.contains('is-selected')).toBe(true);
  expect(otherCard.classList.contains('is-selected')).toBe(true);
  expect(viewport.classList.contains('is-space')).toBe(false);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('输入 新名称');
  expect(currentApiMock().mockOf('sessions.select')).not.toHaveBeenCalled();
  expect(currentApiMock().mockOf('sessions.rename')).not.toHaveBeenCalled();
});

it('状态视图仍使用原来的右键重命名流程', async () => {
  renderBoard();
  fireEvent.click(await screen.findByRole('button', { name: /^其他会话/ }));
  const name = await screen.findByRole('button', { name: session.name });
  const input = await startRename(name.closest<HTMLElement>('.board-card')!);

  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, session.name.length]);
  expect(document.querySelectorAll('.session-rename-input')).toHaveLength(1);
  fireEvent.change(input, { target: { value: '状态视图新名称' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(currentApiMock().mockOf('sessions.rename')).toHaveBeenCalledWith(session.id, '状态视图新名称');
});
