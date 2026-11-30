import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WorkspaceFileRef, WorkspaceInfo } from '../../src/shared/types';
import { createApiMock } from './helpers/api-mock';

const state = vi.hoisted(() => ({ workspaces: [] as WorkspaceInfo[] }));
vi.mock('../../src/renderer/src/store', () => ({ useWorkspaceStore: () => ({ workspaces: state.workspaces }) }));
import { FileEditor } from '../../src/renderer/src/components/FileEditor';

/** 用户实证样本：预览里的绝对本地路径链接（`D:/…/x.py`）点击无动作。
 *  md 预览的链接解析（resolveDocLink）把盘符 `D:` 当协议丢弃后静默 return，既不预览也不提示。 */
const ABSOLUTE = 'D:/partymaker-main/partymaker-ai-agent/tests/agent/capabilities/test_public_browser_routing.py';

const CONTENT = [
  '# 路由说明',
  '',
  `[本地绝对路径](${ABSOLUTE})`,
  '',
  '[相对链接](./target.md)',
  '',
  '[外部链接](https://example.com/x)',
  '',
  '[危险协议](javascript:alert(1))',
  ''
].join('\n');

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  state.workspaces = [{ id: 'ws', name: 'Workspace', path: 'E:/A', openedAt: 0, rootsRevision: 0, defaultRootId: 'a', controlRoot: 'E:/A', roots: [{ id: 'a', path: 'E:/A' }] }];
  const api = createApiMock(); window.api = api.api;
  api.override('fs.readTextRef', async (ref: WorkspaceFileRef) => ({ ok: true, content: CONTENT, mtimeMs: 1, ...ref }));
});
afterEach(() => vi.unstubAllGlobals());

function renderPreview(onOpenPath = vi.fn()) {
  const view = render(<FileEditor
    workspaceId="ws"
    rootId="a"
    path="docs/source.md"
    findBarOpen={false}
    onFindBarClose={() => {}}
    onOpenPath={onOpenPath}
  />);
  return { view, onOpenPath };
}

it('点击绝对本地路径链接把完整路径交给面板闸口，而不是静默丢弃', async () => {
  const { view, onOpenPath } = renderPreview();
  await waitFor(() => expect(view.container.querySelector('.md-body h1')?.textContent).toBe('路由说明'));
  fireEvent.click(screen.getByRole('link', { name: /本地绝对路径/ }));
  expect(onOpenPath).toHaveBeenCalledWith(ABSOLUTE.replace(/\//g, '\\'));
});

it('相对链接仍按当前文档目录解析', async () => {
  const { view, onOpenPath } = renderPreview();
  await waitFor(() => expect(view.container.querySelector('.md-body h1')).not.toBeNull());
  fireEvent.click(screen.getByRole('link', { name: /相对链接/ }));
  expect(onOpenPath).toHaveBeenCalledWith('docs/target.md');
});

it('外链保留原生新窗口锚点、不进文件路由', async () => {
  const { view, onOpenPath } = renderPreview();
  await waitFor(() => expect(view.container.querySelector('.md-body h1')).not.toBeNull());
  const link = screen.getByRole('link', { name: /外部链接/ });
  expect(link.getAttribute('href')).toBe('https://example.com/x');
  expect(link.getAttribute('target')).toBe('_blank');
  fireEvent.click(link);
  expect(onOpenPath).not.toHaveBeenCalled();
});

it('javascript: 之类非文件协议不产生可操作链接，也不进文件路由', async () => {
  const { view, onOpenPath } = renderPreview();
  await waitFor(() => expect(view.container.querySelector('.md-body h1')).not.toBeNull());
  expect(screen.queryByRole('link', { name: /危险协议/ })).toBeNull();
  fireEvent.click(screen.getAllByText('危险协议')[0]!);
  expect(onOpenPath).not.toHaveBeenCalled();
});