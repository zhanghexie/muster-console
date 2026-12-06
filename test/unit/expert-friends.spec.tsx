import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ExpertFriendSummary } from '../../src/shared/expertFriends';
import { ExpertFriendsPicker, ExpertFriendSheet, useExpertFriends } from '../../src/renderer/src/panels/ExpertFriends';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

const friends: ExpertFriendSummary[] = [
  { id: 'ui-1', workspaceId: 'alpha', name: '前端', specialty: '菜单', functions: ['顶栏'], references: [],
    createdAt: 1, avatarId: 'pixel', state: 'active' },
  { id: 'test-1', workspaceId: 'alpha', name: '验收', specialty: '三端测试', functions: [], references: [],
    createdAt: 2, avatarId: 'bubble', state: 'paused' }
];

function Header({ workspaceId }: { workspaceId: string }) {
  const view = useExpertFriends(workspaceId, true);
  return <><ExpertFriendsPicker view={view} onSelect={view.select} /><ExpertFriendSheet view={view} /></>;
}

function workbench(workspaceId: string) {
  return <StoreProvider><KeybindingProvider><Header workspaceId={workspaceId} /></KeybindingProvider></StoreProvider>;
}

it('opens on hover without reading the transcript, switches by avatar, and closes the strip before the detail', async () => {
  const mock = currentApiMock();
  mock.override('expertFriends.list', () => Promise.resolve(friends));
  mock.override('expertFriends.detail', (_workspaceId, id) => Promise.resolve({
    expert: friends.find(item => item.id === id), workers: [], automations: []
  }));
  const { container } = render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  await waitFor(() => expect(container.querySelectorAll('.expert-friends-stack img')).toHaveLength(2));
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  const toolbar = screen.getByRole('toolbar', { name: '切换专家朋友' });
  expect(mock.mockOf('expertFriends.detail')).not.toHaveBeenCalled();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
  const [first, second] = within(toolbar).getAllByRole('button');
  act(() => first.focus());
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(second);
  await act(async () => { fireEvent.click(first); });
  expect(screen.getByRole('dialog', { name: '前端' })).toBeTruthy();
  await act(async () => { fireEvent.click(second); });
  const sheet = screen.getByRole('dialog', { name: '验收' });
  expect(within(sheet).getByText('已暂停')).toBeTruthy();
  expect(within(sheet).queryByRole('textbox')).toBeNull();
  expect(mock.mockOf('expertFriends.detail')).toHaveBeenLastCalledWith('alpha', 'test-1');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('dialog', { name: '验收' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '验收' })).toBeNull();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
});

it('drops a late roster after the workspace changes and opens the empty state by click', async () => {
  const mock = currentApiMock();
  let loadAlpha!: (experts: ExpertFriendSummary[]) => void;
  const old = new Promise<ExpertFriendSummary[]>(resolve => { loadAlpha = resolve; });
  mock.override('expertFriends.list', (workspaceId: string) => workspaceId === 'alpha' ? old : Promise.resolve([]));
  const { rerender } = render(workbench('alpha'));
  await waitFor(() => expect(mock.mockOf('expertFriends.list')).toHaveBeenCalledWith('alpha'));
  rerender(workbench('beta'));
  await waitFor(() => expect(mock.mockOf('expertFriends.list')).toHaveBeenLastCalledWith('beta'));
  await act(async () => loadAlpha(friends));
  fireEvent.click(screen.getByRole('button', { name: '专家朋友' }));
  expect(await screen.findByText('暂无专家朋友，可在调度对话中创建。')).toBeTruthy();
  expect(screen.queryByRole('toolbar')).toBeNull();
});

it.each([1, 7])('shows all %i avatars in the stack and in the horizontal strip', async count => {
  currentApiMock().override('expertFriends.list', () => Promise.resolve(Array.from({ length: count }, (_, index) => ({
    ...friends[0], id: 'expert-' + index, name: '专家 ' + index
  }))));
  const { container } = render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  await waitFor(() => expect(container.querySelectorAll('.expert-friends-stack img')).toHaveLength(count));
  fireEvent.click(trigger);
  expect(within(screen.getByRole('toolbar')).getAllByRole('button')).toHaveLength(count);
});
