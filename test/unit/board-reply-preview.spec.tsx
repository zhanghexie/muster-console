import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BoardCard } from '../../src/renderer/src/panels/BoardCard';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { StoreProvider } from '../../src/renderer/src/store';
import { setFilterActiveWorkspace, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { currentApiMock } from './helpers/api-mock';

const props = { sessionId: 'reply', name: '会话', runtimeLabel: 'Codex', status: 'idle' as const,
  relTimeTs: Date.now(), isActive: false, onSelect: vi.fn(), onContextMenu: vi.fn() };

it('直接展示元数据预览并随属性更新，无需读取历史', () => {
  const view = render(<BoardCard {...props} replyPreview="旧的最后一句。" />);
  expect(screen.getByText('旧的最后一句。')).toBeTruthy();
  view.rerender(<BoardCard {...props} replyPreview="新的最后一句。" />);
  expect(screen.getByText('新的最后一句。')).toBeTruthy();
  expect(screen.queryByText('旧的最后一句。')).toBeNull();
  view.rerender(<BoardCard {...props} />);
  expect(view.container.querySelector('.board-card-output')).toBeNull();
});

it('卡片保留中文强调与代码，链接、图片和任务清单不生成第二个操作入口', () => {
  const onSelect = vi.fn();
  const text = '**已完成。**请按 `Esc`，~~撤销~~ [查看](https://example.org) ![截图](https://example.org/p.png)\n\n- [x] *验证*\n- [ ] 复核';
  const view = render(<BoardCard {...props} name="检查 **键盘**" replyPreview={text} onSelect={onSelect} />);
  const output = view.container.querySelector('.board-card-output')!;
  expect(output.querySelector('strong')?.textContent).toBe('已完成。');
  expect(output.querySelector('code')?.textContent).toBe('Esc');
  expect(output.querySelector('del')?.textContent).toBe('撤销');
  expect(output.querySelector('em')?.textContent).toBe('验证');
  expect(output.textContent).toContain('查看 截图');
  expect(output.textContent).toContain('☑ 验证\n☐ 复核');
  expect(output.querySelector('a,img,button,input,iframe,ul,p,pre')).toBeNull();
  expect(output.textContent).not.toMatch(/https|\u200b/);
  fireEvent.click(output.querySelector('code')!);
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith('reply');
  fireEvent.click(screen.getByRole('button', { name: '检查 键盘' }).querySelector('strong')!);
  expect(onSelect).toHaveBeenCalledTimes(2);
});

it('类似标签的会话名仍可按原文找到，不能渲染为 HTML 元素', () => {
  const onSelect = vi.fn();
  render(<BoardCard {...props} name="<release>" replyPreview="只显示 `<b>`" onSelect={onSelect} />);
  const title = screen.getByRole('button', { name: '<release>' });
  expect(title.querySelector('release')).toBeNull();
  fireEvent.click(title);
  expect(onSelect).toHaveBeenCalledWith('reply');
});

it('标题、表格和围栏折成紧凑预览，不执行原始 HTML，长任务限制解析长度', () => {
  const text = '## 检查结果\n\n| 项目 | 结果 |\n| --- | --- |\n| 构建 | **通过** |\n\n```mermaid\nA-->B\n```\n\n<img src=x onerror=alert(1)>';
  const view = render(<BoardCard {...props} replyPreview={text} />);
  const output = view.container.querySelector('.board-card-output')!;
  expect(output.querySelector('strong')?.textContent).toBe('检查结果');
  expect(output.textContent).toContain('构建 · 通过');
  expect(output.querySelector('code')?.textContent).toBe('A-->B');
  expect(output.querySelector('table,h2,pre,img,svg,iframe')).toBeNull();
  view.rerender(<BoardCard {...props} replyPreview={'**开头**' + '🤖'.repeat(100000)} />);
  expect(output.querySelector('strong')?.textContent).toBe('开头');
  expect(output.textContent!.length).toBeLessThanOrEqual(2049);
  expect(output.textContent).toMatch(/🤖…$/);
});

it('看板从会话元数据展示预览，旧会话无预览时正常显示', async () => {
  setFreeViewMode('status'); setFilterActiveWorkspace(false);
  const api = currentApiMock();
  const ws = [{ id: 'w', name: '工作区', path: 'E:/fixture', openedAt: 1 }];
  const base = { type: 'terminal', launchKind: 'agent', workspaceId: 'w', createdAt: 1, status: 'running', lifecycle: 'idle' };
  api.override('workspaces.list', async () => ({ workspaces: ws, activeWorkspaceId: 'w' }));
  api.override('config.get', async () => ({ workspaces: ws, activeWorkspaceId: 'w', locale: 'zh-CN' }));
  api.override('sessions.list', async () => ({ sessions: [
    { ...base, id: 'gui', name: 'GUI 会话', runtime: 'pi', boardReply: { id: 'reply', finishedAt: Date.now() }, boardReplyPreview: '最后一句。' },
    { ...base, id: 'cli', name: 'CLI 会话', runtime: 'codex', lifecycle: 'working' }
  ], activeId: null }));
  render(<StoreProvider><BoardPanel active /></StoreProvider>);
  expect(await screen.findByText('最后一句。')).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'CLI 会话' })).toBeTruthy();
  act(() => api.emit('sessions:changed', { sessions: [
    { ...base, id: 'gui', name: 'GUI 会话', runtime: 'pi', boardReply: { id: 'reply', finishedAt: Date.now() }, boardReplyPreview: '更新后的最后一句。' },
    { ...base, id: 'cli', name: 'CLI 会话', runtime: 'codex', lifecycle: 'working' }
  ], activeId: null }));
  expect(await screen.findByText('更新后的最后一句。')).toBeTruthy();
  expect(screen.queryByText('最后一句。')).toBeNull();
});
