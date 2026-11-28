import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { currentApiMock } from './helpers/api-mock';

vi.mock('../../src/renderer/src/store', () => ({ useWorkspaceStore: () => ({ activeWorkspaceId: 'ws', workspaces: [
  { id: 'ws', name: 'Workspace', path: 'E:/A', controlRoot: 'E:/A', rootsRevision: 0, defaultRootId: 'main', roots: [{ id: 'main', path: 'E:/A' }] }
] }) }));
import { FileTree } from '../../src/renderer/src/components/FileTree';

it('首次挂载先初始化选择状态，随后多选拖拽和右键均可用', async () => {
  const api = currentApiMock();
  const listing = async () => ({ entries: ['a.ts', 'b.ts'].map(name => ({ name, relativePath: name, isDirectory: false })) });
  api.override('fs.listTreeDirRef', listing); api.override('fs.listTreeDir', listing);
  Element.prototype.scrollIntoView = vi.fn();
  render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}}/>);
  const a = await screen.findByTitle('a.ts'), b = await screen.findByTitle('b.ts');
  fireEvent.click(a, { ctrlKey: true }); fireEvent.click(b, { ctrlKey: true });
  expect(a.getAttribute('aria-selected')).toBe('true');
  expect(b.getAttribute('aria-selected')).toBe('true');
  fireEvent.dragStart(a, { dataTransfer: { setData: vi.fn() } });
  expect(api.mockOf('shell.startPathDrag')).toHaveBeenCalledWith(['E:/A/a.ts', 'E:/A/b.ts']);
  fireEvent.contextMenu(a);
  expect(await screen.findByText(/删除\s*2\s*项/)).toBeTruthy();
});

it('源根行左右键可以折叠再展开', async () => {
  const api = currentApiMock();
  const listing = async () => ({ entries: [{ name: 'src', relativePath: 'src', isDirectory: true }] });
  api.override('fs.listTreeDirRef', listing); api.override('fs.listTreeDir', listing);
  Element.prototype.scrollIntoView = vi.fn();
  render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}}/>);
  await screen.findByText('src');
  const tree = screen.getByRole('tree', { name: 'A' });
  const root = () => tree.querySelector<HTMLElement>('[data-file-tree-row=""]')!;
  expect(root().getAttribute('aria-expanded')).toBe('true');
  act(() => { fireEvent.click(root()); });
  expect(root().getAttribute('aria-expanded')).toBe('false');
  act(() => { fireEvent.keyDown(tree, { key: 'ArrowRight' }); });
  expect(root().getAttribute('aria-expanded')).toBe('true');
  act(() => { fireEvent.keyDown(tree, { key: 'ArrowLeft' }); });
  expect(root().getAttribute('aria-expanded')).toBe('false');
});

it('严格模式重新绑定后仍能显示首次目录读取结果', async () => {
  const api = currentApiMock();
  api.override('fs.listTreeDirRef', async () => ({ entries: [{ name: 'strict.ts', relativePath: 'strict.ts', isDirectory: false }] }));
  render(<React.StrictMode><FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} /></React.StrictMode>);
  expect(await screen.findByText('strict.ts')).toBeTruthy();
});

it('定位到延迟加载的文件时将其滚动到视口中央', async () => {
  const api = currentApiMock();
  let resolveChild!: (value: { entries: Array<{ name: string; relativePath: string; isDirectory: boolean }> }) => void;
  api.override('fs.listTreeDirRef', async (ref) => ref.relativePath === 'src'
    ? new Promise(resolve => { resolveChild = resolve; })
    : { entries: [{ name: 'src', relativePath: 'src', isDirectory: true }] });
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} reveal={{ path: 'src/target.ts', isDir: false, nonce: 1 }} />);
  await screen.findByText('src');
  await act(async () => { resolveChild({ entries: [{ name: 'target.ts', relativePath: 'src/target.ts', isDirectory: false }] }); });
  await screen.findByText('target.ts');
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
});

it('目录读取完成后才通知父级加载结束', async () => {
  const api = currentApiMock();
  let finish!: (value: { entries: never[] }) => void;
  api.override('fs.listTreeDirRef', () => new Promise(resolve => { finish = resolve; }));
  const onLoadingChange = vi.fn();
  render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} onLoadingChange={onLoadingChange} />);
  expect(onLoadingChange).toHaveBeenCalledWith('main', true);
  await act(async () => { finish({ entries: [] }); });
  expect(onLoadingChange).toHaveBeenLastCalledWith('main', false);
});

it('树节点挂载期间注册跨源根导航，卸载后注销', async () => {
  const api = currentApiMock();
  api.override('fs.listTreeDirRef', async () => ({ entries: [{ name: 'first.ts', relativePath: 'first.ts', isDirectory: false }] }));
  Element.prototype.scrollIntoView = vi.fn();
  const register = vi.fn();
  const view = render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} onRegisterNav={register} />);
  await screen.findByText('first.ts');
  const navigation = register.mock.calls.find(([, value]) => value)?.[1];
  act(() => navigation.focusEdge('end'));
  expect(screen.getByTitle('first.ts').getAttribute('aria-selected')).toBe('true');
  api.override('fs.refreshWatch', async () => ({ ok: true }));
  act(() => navigation.refresh());
  expect(api.mockOf('fs.refreshWatch')).toHaveBeenCalledWith('ws', 'main');
  view.unmount();
  expect(register).toHaveBeenLastCalledWith('main', null);
});

it('外部选择和重复定位保持跨根焦点，并只读取文件的祖先目录', async () => {
  const api = currentApiMock();
  api.override('fs.listTreeDirRef', async (ref) => ({ entries: ref.relativePath === ''
    ? [{ name: 'src', relativePath: 'src', isDirectory: true }]
    : [{ name: 'target.ts', relativePath: 'src/target.ts', isDirectory: false }] }));
  const scroll = vi.fn(); Element.prototype.scrollIntoView = scroll;
  const claim = vi.fn();
  const view = render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} onClaimFocus={claim}
    selectedPath="src/target.ts" reveal={{ path: 'src/target.ts', isDir: false, nonce: 1 }} />);
  const target = await screen.findByTitle('src/target.ts');
  expect(target.getAttribute('aria-selected')).toBe('true');
  expect(claim).toHaveBeenCalledWith('main');
  const centered = () => scroll.mock.calls.filter(([options]) => options?.block === 'center').length;
  expect(centered()).toBe(1);
  view.rerender(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} onClaimFocus={claim}
    selectedPath="src/target.ts" reveal={{ path: 'src/target.ts', isDir: false, nonce: 2 }} />);
  expect(centered()).toBe(2);
  expect(api.mockOf('fs.listTreeDirRef').mock.calls.map(([ref]) => ref.relativePath)).toEqual(['', 'src']);
});

it('监听变更发生在目录读取中时丢弃旧快照并补读，加载状态持续到新结果', async () => {
  const api = currentApiMock();
  const finish: Array<(value: { entries: Array<{ name: string; relativePath: string; isDirectory: boolean }> }) => void> = [];
  api.override('fs.listTreeDirRef', () => new Promise(resolve => { finish.push(resolve); }));
  const loading = vi.fn();
  render(<FileTree workspaceId="ws" rootId="main" onOpenFile={() => {}} onLoadingChange={loading} />);
  expect(finish).toHaveLength(1);
  act(() => api.emit('fs:changed', { workspaceId: 'ws', rootId: 'main', rootsRevision: 0, relativePaths: [''] }));
  await act(async () => { finish[0]({ entries: [{ name: 'stale.ts', relativePath: 'stale.ts', isDirectory: false }] }); });
  expect(finish).toHaveLength(2);
  expect(screen.queryByText('stale.ts')).toBeNull();
  expect(loading).toHaveBeenLastCalledWith('main', true);
  await act(async () => { finish[1]({ entries: [{ name: 'fresh.ts', relativePath: 'fresh.ts', isDirectory: false }] }); });
  expect(await screen.findByText('fresh.ts')).toBeTruthy();
  expect(loading).toHaveBeenLastCalledWith('main', false);
});

it('隐藏时开始的目录读取在重新显示后补读，且旧刷新不会结束新请求的加载状态', async () => {
  const api = currentApiMock();
  const finish: Array<(value: { entries: Array<{ name: string; relativePath: string; isDirectory: boolean }> }) => void> = [];
  api.override('fs.listTreeDirRef', () => new Promise(resolve => { finish.push(resolve); }));
  api.override('fs.refreshWatch', async () => ({ ok: true }));
  const loading = vi.fn(); const register = vi.fn();
  const view = render(<FileTree workspaceId="ws" rootId="main" active={false} onOpenFile={() => {}}
    onLoadingChange={loading} onRegisterNav={register} />);
  view.rerender(<FileTree workspaceId="ws" rootId="main" active onOpenFile={() => {}}
    onLoadingChange={loading} onRegisterNav={register} />);
  await act(async () => { finish[0]({ entries: [{ name: 'hidden.ts', relativePath: 'hidden.ts', isDirectory: false }] }); });
  expect(finish).toHaveLength(2);
  expect(screen.queryByText('hidden.ts')).toBeNull();
  const navigation = register.mock.calls.filter(([, value]) => value).at(-1)?.[1];
  act(() => navigation.refresh());
  expect(finish).toHaveLength(3);
  await act(async () => { finish[1]({ entries: [{ name: 'old.ts', relativePath: 'old.ts', isDirectory: false }] }); });
  expect(screen.queryByText('old.ts')).toBeNull();
  expect(loading).toHaveBeenLastCalledWith('main', true);
  await act(async () => { finish[2]({ entries: [{ name: 'current.ts', relativePath: 'current.ts', isDirectory: false }] }); });
  expect(await screen.findByText('current.ts')).toBeTruthy();
  expect(loading).toHaveBeenLastCalledWith('main', false);
});
