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
  expect(within(screen.getByRole('dialog', { name: '前端' })).getByRole('textbox').getAttribute('contenteditable')).toBe('true');
  await act(async () => { fireEvent.click(second); });
  const sheet = screen.getByRole('dialog', { name: '验收' });
  expect(within(sheet).getByText('已暂停')).toBeTruthy();
  expect(within(sheet).getByRole('textbox').getAttribute('aria-disabled')).toBe('true');
  expect(mock.mockOf('expertFriends.detail')).toHaveBeenLastCalledWith('alpha', 'test-1');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('dialog', { name: '验收' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '验收' })).toBeNull();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
});

it('loads the selected conversation, isolates its draft, and sends only to that expert', async () => {
  const mock = currentApiMock();
  const roster = friends.map(friend => ({ ...friend, state: 'active' }));
  mock.override('expertFriends.list', async () => roster);
  mock.override('expertFriends.detail', async (_workspaceId, id) => ({
    expert: roster.find(item => item.id === id), workers: [], automations: []
  }));
  mock.override('agentSession.historyRange', async id => ({
    messages: [{ id: `${id}-old`, role: 'assistant', parts: [{ kind: 'text', text: `保存的回复 ${id}` }], ts: 100 }],
    before: 0, total: 1, hasEarlier: false, busy: false, mode: 'standard'
  }));
  mock.override('agentSession.send', async () => ({ ok: true }));
  render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  async function open(name: RegExp) {
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
    const avatar = await screen.findByRole('button', { name });
    await act(async () => { fireEvent.click(avatar); });
    return within(screen.getByRole('dialog', { name }));
  }
  let ui = await open(/^前端/);
  expect(await ui.findByText('保存的回复 ui-1')).toBeTruthy();
  const editor = ui.getByRole('textbox');
  editor.textContent = '帮我看一下调度面板';
  fireEvent.input(editor, { inputType: 'insertText' });
  fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();

  const qa = await open(/^验收/);
  expect(await qa.findByText('保存的回复 test-1')).toBeTruthy();
  expect(qa.queryByText('保存的回复 ui-1')).toBeNull();
  expect(qa.getByRole('textbox').textContent).toBe('');
  ui = await open(/^前端/);
  const restored = ui.getByRole('textbox');
  await waitFor(() => expect(restored.textContent).toBe('帮我看一下调度面板'));
  fireEvent.keyDown(restored, { key: 'Enter' });
  await waitFor(() => expect(mock.mockOf('agentSession.send')).toHaveBeenCalledExactlyOnceWith('ui-1', '帮我看一下调度面板', undefined, { steerOnBusy: false }));
  expect(mock.mockOf('chat.send')).not.toHaveBeenCalled();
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
