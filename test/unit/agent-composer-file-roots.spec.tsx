import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { StoreProvider } from '../../src/renderer/src/store';
import { currentApiMock } from './helpers/api-mock';
import type { WorkspaceInfo, WorkspaceFileEntry } from '../../src/shared/types';
import { composerObjectReferences, encodeComposerObjectReference } from '../../src/shared/composerObjectReferences';
import { applyLocaleSetting } from '../../src/shared/i18n';
import { replaceDraft } from '../../src/renderer/src/composerDrafts';

const ws: WorkspaceInfo = { id: 'files-ws', name: 'Files', path: 'E:/roots-a', openedAt: 1,
  defaultRootId: 'a', controlRoot: 'E:/roots-a', rootsRevision: 0,
  roots: [{ id: 'a', path: 'E:/roots-a', label: 'Alpha' }, { id: 'b', path: 'E:/roots-b', label: 'Beta' }] };
const entries: WorkspaceFileEntry[] = ['a', 'b'].map(rootId => ({ path: 'same.ts', absolutePath: `E:/roots-${rootId}/same.ts`,
  fileRef: { workspaceId: ws.id, rootId, relativePath: 'same.ts' } }));
function props(surfaceKind: 'gui-session' | 'dispatch' = 'gui-session') { return { workspaceId: ws.id, busy: false, surfaceKind,
  onSend: vi.fn(async (_text: string) => true), onClear: vi.fn(async () => undefined) }; }
function type(text: string): void {
  const editor = screen.getByRole('textbox'); editor.focus(); editor.textContent = text;
  const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  fireEvent.input(editor);
}
async function mount(componentProps: React.ComponentProps<typeof AgentComposer> = props()) {
  const mock = currentApiMock();
  mock.override('workspaces.list', async () => ({ workspaces: [ws], activeWorkspaceId: ws.id }));
  mock.override('config.get', async () => ({ workspaces: [ws], activeWorkspaceId: ws.id, locale: 'zh-CN' }));
  mock.override('fs.cancelQuery', async () => ({ cancelled: true }));
  Element.prototype.scrollIntoView = () => {};
  document.execCommand = () => false;
  render(<StoreProvider><AgentComposer {...componentProps} /></StoreProvider>);
  await act(async () => { await Promise.resolve(); });
  return mock;
}

describe('Composer 多源根文件引用', () => {
  it('未知的新任务接收者沿用可解析的 CLI 文件路径格式，不把草稿对象 token 交给启动提示词', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.listFiles', async () => ({ files: entries, rootsRevision: 0 }));
    const onSend = vi.fn(async () => true);
    await mount({ ...props(), onSend, creation: { initialText: '', attachments: { images: [], loading: false, setImages: vi.fn(), setLoading: vi.fn() },
      label: '任务', placeholder: '任务', submitLabel: '开始任务', submitDisabled: false, allowEmpty: false, cli: true, skillFileReference: true, targetButton: <button>Harness</button> } });
    type('@same');
    const beta = await screen.findByRole('option', { name: /@Beta\/same.ts/ });
    fireEvent.mouseDown(beta); fireEvent.click(beta);
    const editor = screen.getByRole('textbox');
    expect(editor.querySelector('.composer-token')?.getAttribute('data-token')).toBe('[File: "E:/roots-b/same.ts"]');
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('[File: "E:/roots-b/same.ts"]', undefined));
  });
  it('同名候选显示根，药丸显示短路径，向宿主发送第二根的结构化身份', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.listFiles', async () => ({ files: entries, rootsRevision: 0 }));
    const inputProps = props(); await mount(inputProps);
    type('@same');
    expect(await screen.findByRole('option', { name: /@Alpha\/same.ts/ })).toBeTruthy();
    const beta = await screen.findByRole('option', { name: /@Beta\/same.ts/ });
    fireEvent.mouseDown(beta);
    fireEvent.click(beta);
    const editor = screen.getByRole('textbox');
    expect(editor.querySelector('.composer-token-label')?.textContent).toBe('@Beta/same.ts');
    const token = editor.querySelector('.composer-token')!.getAttribute('data-token')!;
    expect(composerObjectReferences(token)[0].reference).toMatchObject({ kind: 'file', workspaceId: ws.id, rootId: 'b', relativePath: 'same.ts', directory: false, format: 'at', rootsRevision: 0 });
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(inputProps.onSend).toHaveBeenCalledTimes(1));
    expect(inputProps.onSend.mock.calls[0][0]).toBe(token);
    expect(mock.mockOf('fs.cancelQuery')).not.toHaveBeenCalled();
  });

  it('目录 Tab 逐级补全，锁定所选根，Enter 在结果就绪前保留草稿', async () => {
    const mock = currentApiMock();
    const folder = (relativePath: string, rootId: string): WorkspaceFileEntry => ({
      path: relativePath, absolutePath: `E:/roots-${rootId}/${relativePath}`, isDirectory: true,
      fileRef: { workspaceId: ws.id, rootId, relativePath }
    });
    const search = vi.fn(async (_workspaceId: string, query: string, _requestId: string, scope?: { rootId?: string }) => ({
      rootsRevision: 0,
      files: query === 'sr' ? [folder('src', 'a'), folder('src', 'b')]
        : query === 'src/' && scope?.rootId === 'b' ? [folder('src/main', 'b')] : [],
      ...(query === 'src/main/' && scope?.rootId === 'b' ? { directory: folder('src/main', 'b') } : {})
    }));
    mock.override('workspaces.listFiles', search);
    const inputProps = props();
    await mount(inputProps);
    type('@sr');
    const editor = screen.getByRole('textbox');
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(inputProps.onSend).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: '@Beta/src/' });
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('@src');
    await waitFor(() => expect(search).toHaveBeenCalledWith(ws.id, 'src', expect.any(String)));
    type('@sr');
    await screen.findByRole('option', { name: '@Beta/src/' });
    fireEvent.keyDown(editor, { key: 'ArrowDown' });
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('@src/');
    await screen.findByRole('option', { name: '@Beta/src/main/' });
    expect(search).toHaveBeenCalledWith(ws.id, 'src/', expect.any(String), { rootId: 'b' });
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('@src/main/');
    await screen.findByRole('option', { name: '引用当前文件夹' });
    fireEvent.click(screen.getByRole('button', { name: '上一级目录' }));
    expect(editor.textContent).toBe('@src/');
    await screen.findByRole('option', { name: '@Beta/src/main/' });
    fireEvent.keyDown(editor, { key: 'Tab' });
    await screen.findByRole('option', { name: '引用当前文件夹' });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(composerObjectReferences(editor.querySelector('.composer-token')!.getAttribute('data-token')!)[0].reference)
      .toMatchObject({ kind: 'file', rootId: 'b', relativePath: 'src/main', directory: true });
    expect(inputProps.onSend).not.toHaveBeenCalled();
  });

  it('恢复已选文件夹仍是带根身份的胶囊，点击按 FileRef 定位而不发送', async () => {
    const reference = { kind: 'file' as const, workspaceId: ws.id, rootId: 'b', relativePath: '产品 资料', title: 'Beta/产品 资料/', directory: true, rootsRevision: 0, format: 'at' as const };
    replaceDraft(ws.id, encodeComposerObjectReference(reference));
    const inputProps = props(); const mock = await mount(inputProps);
    mock.override('fs.statRef', async () => ({ ok: true, isDirectory: true, isFile: false }));
    const label = await screen.findByText('@Beta/产品 资料/');
    expect(label.getAttribute('role')).toBe('button');
    fireEvent.mouseDown(label);
    await waitFor(() => expect(mock.mockOf('fs.statRef')).toHaveBeenCalledWith({ workspaceId: ws.id, rootId: 'b', relativePath: '产品 资料' }));
    expect(inputProps.onSend).not.toHaveBeenCalled();
  });

  it('根版本变更取消旧请求；旧结果和多根裸路径候选不回填', async () => {
    const mock = currentApiMock();
    let completeOld: (value: unknown) => void = () => {};
    let calls = 0;
    mock.override('workspaces.listFiles', () => ++calls === 1 ? new Promise(resolve => { completeOld = resolve; })
      : Promise.resolve({ files: [entries[0], { path: 'unscoped.ts' }], rootsRevision: 1 }));
    await mount(); type('@same');
    await waitFor(() => expect(calls).toBe(1));
    await act(async () => mock.emit('workspaces:changed', { workspaces: [{ ...ws, rootsRevision: 1 }], activeWorkspaceId: ws.id }));
    expect(await screen.findByRole('option', { name: /@Alpha\/same.ts/ })).toBeTruthy();
    await act(async () => completeOld({ files: [entries[1]], rootsRevision: 0 }));
    expect(screen.queryByRole('option', { name: /Beta|unscoped/ })).toBeNull();
    expect(mock.mockOf('fs.cancelQuery')).toHaveBeenCalled();
  });

  it('切到会话筛选后不显示之前的文件请求错误', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.listFiles', async () => { throw new Error('file service unavailable'); });
    await mount(props('dispatch'));
    type('@');
    expect(await screen.findByText(/file service unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^会话$/ }));
    expect(screen.queryByText(/file service unavailable/)).toBeNull();
    expect(screen.getByText('无匹配会话')).toBeTruthy();
  });

  it('英文输入框翻译引用筛选和空状态，筛选前缀仍能往返解析', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.listFiles', async () => ({ files: [], rootsRevision: 0 }));
    await mount(props('dispatch'));
    try {
      act(() => applyLocaleSetting('en'));
      type('@');
      expect(screen.getByRole('button', { name: 'Tabs' })).toBeTruthy();
      const sessionsFilter = screen.getByRole('button', { name: 'Session' });
      fireEvent.click(sessionsFilter);
      expect(sessionsFilter.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByText('No matching sessions')).toBeTruthy();
      expect(screen.getByRole('textbox').textContent).toBe('@会话 ');
    } finally {
      act(() => applyLocaleSetting('zh-CN'));
    }
  });

  it('带正文和路径时仍显示筛选，Shift+Tab 循环，普通 Tab 保留文件档并补全目录', async () => {
    const mock = currentApiMock();
    const folder = { path: 'src/main', absolutePath: 'E:/roots-a/src/main', isDirectory: true,
      fileRef: { workspaceId: ws.id, rootId: 'a', relativePath: 'src/main' } };
    mock.override('workspaces.listFiles', async (_id, query) => ({ files: query === 'src/ma' ? [folder] : [], rootsRevision: 0 }));
    const inputProps = props('dispatch');
    await mount(inputProps);
    type('先看这里 @src/ma');
    const editor = screen.getByRole('textbox');
    const filter = (name: string) => screen.getByRole('button', { name });
    expect(filter('全部').getAttribute('aria-pressed')).toBe('true');
    expect(filter('上一级目录')).toBeTruthy();
    fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
    expect(filter('文件').getAttribute('aria-pressed')).toBe('true');
    await screen.findByRole('option', { name: '@Alpha/src/main/' });
    fireEvent.keyDown(editor, { key: 'Tab' });
    expect(editor.textContent).toBe('先看这里 @文件 src/main/');
    for (const name of ['会话', '页签']) {
      fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
      expect(filter(name).getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByRole('button', { name: '上一级目录' })).toBeNull();
    }
    expect(editor.textContent).toBe('先看这里 @页签 src/main/');
    fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
    expect(filter('全部').getAttribute('aria-pressed')).toBe('true');
    expect(editor.textContent).toBe('先看这里 @src/main/');
    expect(document.activeElement).toBe(editor);
    expect(inputProps.onSend).not.toHaveBeenCalled();
  });

  it('部分根失败保留可用候选并在菜单提示，过期失败不再出现', async () => {
    const mock = currentApiMock();
    mock.override('workspaces.listFiles', async () => ({ files: entries, rootsRevision: 0, roots: [{ rootId: 'b', error: 'offline', truncated: false, timedOut: false }] }));
    await mount(); type('@same');
    expect(await screen.findByText(/部分文件夹搜索失败：Beta/)).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(2);
    type('plain text');
    expect(screen.queryByRole('listbox')).toBeNull();
    let complete: (value: unknown) => void = () => {};
    mock.override('workspaces.listFiles', () => new Promise(resolve => { complete = resolve; }));
    type('@other');
    await waitFor(() => expect(mock.mockOf('workspaces.listFiles')).toHaveBeenCalledTimes(1));
    type('plain again');
    const toastMock = mock.mockOf('notify.toast');
    const before = toastMock.mock.calls.length;
    await act(async () => complete({ files: [], error: 'late error' }));
    // 过期结果的失败被 gen 守卫丢弃：不弹新通知（旧失败不会追着新状态刷屏）
    expect(toastMock.mock.calls.length).toBe(before);
    expect(screen.queryByText('late error')).toBeNull();
  });
});
