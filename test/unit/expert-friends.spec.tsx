import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ExpertFriendSummary } from '../../src/shared/expertFriends';
import { ExpertFriendsPicker, ExpertFriendSheet, useExpertFriends } from '../../src/renderer/src/panels/ExpertFriends';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';

const dialogPrototype = HTMLDialogElement.prototype;
const showModal = Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal');
const closeDialog = Object.getOwnPropertyDescriptor(dialogPrototype, 'close');
beforeAll(() => {
  Object.defineProperties(dialogPrototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } }
  });
});
afterAll(() => {
  if (showModal) Object.defineProperty(dialogPrototype, 'showModal', showModal);
  else Reflect.deleteProperty(dialogPrototype, 'showModal');
  if (closeDialog) Object.defineProperty(dialogPrototype, 'close', closeDialog);
  else Reflect.deleteProperty(dialogPrototype, 'close');
});

const friends: ExpertFriendSummary[] = [
  { id: 'ui-1', workspaceId: 'alpha', name: '前端',
    createdAt: 1, avatarId: 'pixel', state: 'active' },
  { id: 'test-1', workspaceId: 'alpha', name: '验收',
    createdAt: 2, avatarId: 'bubble', state: 'paused' }
];

function Header({ workspaceId }: { workspaceId: string }) {
  const view = useExpertFriends(workspaceId, true);
  return <><ExpertFriendsPicker view={view} /><ExpertFriendSheet view={view} /></>;
}

function workbench(workspaceId: string) {
  return <StoreProvider><KeybindingProvider><Header workspaceId={workspaceId} /></KeybindingProvider></StoreProvider>;
}

it('opens a vertical named roster on hover and switches with the up and down keys', async () => {
  const mock = currentApiMock();
  mock.override('expertFriends.list', () => Promise.resolve(friends));
  mock.override('expertFriends.detail', (_workspaceId, id) => Promise.resolve({
    expert: friends.find(item => item.id === id), workers: [], automations: []
  }));
  render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  const toolbar = screen.getByRole('toolbar', { name: '切换专家朋友' });
  await within(toolbar).findByRole('button', { name: '前端' });
  expect(toolbar.getAttribute('aria-orientation')).toBe('vertical');
  expect(mock.mockOf('expertFriends.detail')).not.toHaveBeenCalled();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
  const first = within(toolbar).getByRole('button', { name: '前端' });
  const second = within(toolbar).getByRole('button', { name: /^验收/ });
  expect(within(first).getByText('前端')).toBeTruthy();
  expect(within(second).getByText('验收')).toBeTruthy();
  act(() => first.focus());
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(second);
  fireEvent.keyDown(second, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(first);
  await act(async () => { fireEvent.click(first); });
  expect(within(screen.getByRole('dialog', { name: '前端' })).getByRole('textbox').getAttribute('contenteditable')).toBe('true');
  await act(async () => { fireEvent.click(second); });
  const sheet = screen.getByRole('dialog', { name: '验收' });
  expect(within(sheet).getByText('这位专家朋友已暂停，请通过调度恢复后再发消息。')).toBeTruthy();
  expect(within(sheet).getByRole('textbox').getAttribute('aria-disabled')).toBe('true');
  expect(mock.mockOf('expertFriends.detail')).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByRole('dialog', { name: '验收' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '验收' })).toBeNull();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
});

it('pins without opening, restores workspace shortcuts and opens the matching chat directly', async () => {
  const mock = currentApiMock();
  mock.override('expertFriends.list', workspaceId => Promise.resolve(friends.map(item => ({ ...item, workspaceId }))));
  const first = render(workbench('alpha'));
  fireEvent.click(screen.getByRole('button', { name: '专家朋友' }));
  const name = await screen.findByRole('button', { name: '前端' });
  const pin = screen.getByRole('button', { name: '固定专家 前端' });
  fireEvent.keyDown(name, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(pin);
  fireEvent.click(pin);
  expect(pin.getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(pin, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(name);
  first.unmount();
  const second = render(workbench('beta'));
  fireEvent.click(screen.getByRole('button', { name: '专家朋友' }));
  await screen.findByRole('button', { name: '前端' });
  expect(screen.queryByRole('button', { name: '打开专家 前端' })).toBeNull();
  second.rerender(workbench('alpha'));
  const shortcut = await screen.findByRole('button', { name: '打开专家 前端' });
  await act(async () => { fireEvent.click(shortcut); });
  expect(screen.getByRole('dialog', { name: '前端' })).toBeTruthy();
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: '固定专家 前端' }));
  expect(screen.queryByRole('button', { name: '打开专家 前端' })).toBeNull();
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
});

it('loads the selected conversation, isolates its draft, and sends only to that expert', async () => {
  const mock = currentApiMock();
  const roster = friends.map(friend => ({ ...friend, state: 'active' as const, assignment: {
    id: 'old-assignment', goal: '内部验收委派原文', acceptance: '条件', instructions: '', createdAt: 1,
    phase: 'completed' as const, report: { text: '内部验收报告原文', at: 2 }
  } }));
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
  expect(ui.queryByText('内部验收委派原文')).toBeNull();
  expect(ui.queryByText('内部验收报告原文')).toBeNull();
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

it('drops a late roster after the workspace changes and offers creation in an empty workspace', async () => {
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
  expect(await screen.findByRole('button', { name: '新建专家' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^前端/ })).toBeNull();
});

it.each([0, 1, 7])('keeps the same button icon with %i experts and displays avatars inside the roster', async count => {
  currentApiMock().override('expertFriends.list', () => Promise.resolve(Array.from({ length: count }, (_, index) => ({
    ...friends[0], id: 'expert-' + index, name: '专家 ' + index
  }))));
  render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  const icon = trigger.querySelector('svg');
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  fireEvent.click(trigger);
  const roster = screen.getByRole('toolbar', { name: '切换专家朋友' });
  const toolbar = within(roster);
  await waitFor(() => {
    expect(toolbar.queryAllByRole('button', { name: /^固定专家/ })).toHaveLength(count);
    expect(toolbar.getByRole('button', { name: '新建专家' }).getAttribute('aria-disabled')).toBe(count === 7 ? 'true' : null);
  });
  expect(trigger.querySelector('svg')).toBe(icon);
  expect(trigger.querySelector('img')).toBeNull();
  expect(roster.querySelectorAll('img')).toHaveLength(count);
});

it('creates an expert with an avatar and instructions and opens the new conversation', async () => {
  const mock = currentApiMock();
  let roster = friends.slice();
  mock.override('expertFriends.list', async () => roster);
  mock.override('expertFriends.create', async (_workspaceId, input) => {
    const saved = { ...friends[0], ...input, id: 'new-expert' };
    roster = [...roster, saved];
    return saved;
  });
  render(workbench('alpha'));
  const trigger = screen.getByRole('button', { name: '专家朋友' });
  fireEvent.click(trigger);
  const create = await screen.findByRole('button', { name: '新建专家' });
  await waitFor(() => expect(create.hasAttribute('aria-disabled')).toBe(false));
  fireEvent.click(create);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  const editor = within(screen.getByRole('dialog', { name: '新建专家' }));
  expect(editor.queryByRole('button', { name: '删除专家' })).toBeNull();
  expect(editor.getByRole('textbox', { name: '名称' })).toHaveProperty('required', true);
  fireEvent.change(editor.getByRole('textbox', { name: '名称' }), { target: { value: ' 系统设计 ' } });
  const instructions = editor.getByRole('textbox', { name: '专家设定' });
  expect(instructions).toHaveProperty('required', false);
  fireEvent.change(instructions, { target: { value: ' 说明设计建议。\n列出验证结果。 ' } });
  fireEvent.click(editor.getByRole('option', { name: '榫卯' }));
  fireEvent.click(editor.getByRole('button', { name: /^创建$/ }));
  expect(await screen.findByRole('dialog', { name: '系统设计' })).toBeTruthy();
  expect(mock.mockOf('expertFriends.create')).toHaveBeenCalledExactlyOnceWith('alpha', {
    name: '系统设计', avatarId: 'joinery', instructions: '说明设计建议。\n列出验证结果。'
  });
  expect(mock.mockOf('agentSession.send')).not.toHaveBeenCalled();
});

it('edits an existing expert in place, shows a save error, and preserves the chat', async () => {
  const mock = currentApiMock();
  let roster = [{ ...friends[0], instructions: '原设定' }, friends[1]];
  mock.override('expertFriends.list', async () => roster);
  mock.override('expertFriends.update', async (_workspaceId, _id, input) => {
    if (input.name === '验收') throw new Error('An expert friend with this name already exists.');
    roster = [{ ...roster[0], ...input }, roster[1]];
    return roster[0];
  });
  mock.override('agentSession.historyRange', async () => ({
    messages: [{ id: 'old-message', role: 'assistant', parts: [{ kind: 'text', text: '原对话记录' }], ts: 100 }],
    before: 0, total: 1, hasEarlier: false, busy: false, mode: 'standard'
  }));
  render(workbench('alpha'));
  fireEvent.click(screen.getByRole('button', { name: '专家朋友' }));
  fireEvent.click(await screen.findByRole('button', { name: /^前端/ }));
  const existing = within(screen.getByRole('dialog', { name: '前端' }));
  expect(await existing.findByText('原对话记录')).toBeTruthy();
  fireEvent.click(existing.getByRole('button', { name: '编辑专家资料' }));
  const editor = within(screen.getByRole('dialog', { name: '编辑专家资料' }));
  expect(editor.getByRole('option', { name: '像素' }).getAttribute('aria-selected')).toBe('true');
  const name = editor.getByRole('textbox', { name: '名称' });
  const instructions = editor.getByRole('textbox', { name: '专家设定' });
  const save = editor.getByRole('button', { name: /^保存$/ });
  expect(name).toHaveProperty('value', '前端');
  expect(instructions).toHaveProperty('value', '原设定');
  fireEvent.change(name, { target: { value: '验收' } });
  fireEvent.click(save);
  expect((await editor.findByRole('alert')).textContent).toContain('already exists');
  fireEvent.change(name, { target: { value: '前端交互' } });
  fireEvent.change(instructions, { target: { value: '优先核对键盘交互。' } });
  fireEvent.click(editor.getByRole('option', { name: '量子' }));
  fireEvent.click(save);
  const renamed = await screen.findByRole('dialog', { name: '前端交互' });
  expect(within(renamed).getByText('原对话记录')).toBeTruthy();
  expect(mock.mockOf('expertFriends.update')).toHaveBeenLastCalledWith('alpha', 'ui-1', {
    name: '前端交互', avatarId: 'quantum', instructions: '优先核对键盘交互。'
  });
});


it('keeps the draft on rejected or blocked deletion and clears the shortcut only on success', async () => {
  const mock = currentApiMock();
  let roster = friends;
  mock.override('expertFriends.list', async () => roster);
  let attempt = 0;
  mock.override('expertFriends.delete', async (_workspaceId, id) => {
    attempt++;
    if (attempt === 1) return false;
    if (attempt === 2) throw new Error('请先接管任务');
    roster = roster.filter(item => item.id !== id);
    return true;
  });
  render(workbench('alpha'));
  fireEvent.click(screen.getByRole('button', { name: '专家朋友' }));
  fireEvent.click(await screen.findByRole('button', { name: '固定专家 前端' }));
  fireEvent.click(screen.getByRole('button', { name: '打开专家 前端' }));
  fireEvent.click(await screen.findByRole('button', { name: '编辑专家资料' }));
  const name = screen.getByRole('textbox', { name: '名称' });
  fireEvent.change(name, { target: { value: '未保存名称' } });
  const remove = () => fireEvent.click(screen.getByRole('button', { name: '删除专家' }));
  remove();
  expect(await screen.findByRole('textbox', { name: '名称' })).toHaveProperty('value', '未保存名称');
  expect(mock.mockOf('expertFriends.delete')).toHaveBeenCalledWith('alpha', 'ui-1');
  remove();
  expect((await screen.findByRole('alert')).textContent).toBe('请先接管任务');
  expect(screen.getByRole('button', { name: '打开专家 前端' })).toBeTruthy();
  remove();
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '前端' })).toBeNull());
  expect(screen.queryByRole('dialog', { name: '编辑专家资料' })).toBeNull();
  expect(screen.queryByRole('button', { name: '打开专家 前端' })).toBeNull();
  expect(localStorage.getItem('muster.pinnedExperts.v1:alpha')).toBeNull();
  expect(mock.mockOf('expertFriends.update')).not.toHaveBeenCalled();
});
