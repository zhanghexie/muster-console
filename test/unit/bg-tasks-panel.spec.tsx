/**
 * 后台任务上弹面板：四角圆角由外壳统一裁剪（禁止按角特判）。
 * 回归：子层（列表/详情）是直角填满盒，外壳若不 overflow 裁进 --radius-modal，
 * 底角会露直角并盖住邻近的窗口圆角。
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BgTasksPanel } from '../../src/renderer/src/agentChat/BgTasksPanel';
import { TerminalView } from '../../src/renderer/src/components/TerminalView';
import type { BgTaskRecord } from '../../src/shared/backgroundTasks';
import { currentApiMock } from './helpers/api-mock';

const here = dirname(fileURLToPath(import.meta.url));

vi.mock('../../src/renderer/src/components/TerminalView', () => ({
  TerminalView: vi.fn(({ header, emptyHint, sessionId }: React.ComponentProps<typeof TerminalView>) => (
    <div data-testid={sessionId}>{header}{emptyHint}</div>
  ))
}));

const TIMER: BgTaskRecord = {
  id: 'bg-timer-1',
  parentSessionId: 'sess-1',
  kind: 'timer',
  label: '十分钟后再看',
  detail: '检查部署',
  wakeAt: Date.now() + 60_000,
  status: 'running',
  createdAt: Date.now() - 5_000,
  unread: false,
  pendingDigest: false,
  wake: true
};

const SHELL: BgTaskRecord = {
  ...TIMER, kind: 'shell', id: 'shell-1', label: '开发服务',
  detail: "npm run dev\nprintf 'ready'", cwd: 'E:/project/worktree'
};
const FINISHED: BgTaskRecord = {
  ...SHELL, id: 'shell-2', label: '构建', detail: 'npm run build', cwd: undefined,
  status: 'done', exitCode: 0, summary: '已有的输出摘要'
};

function renderPanel(tasks = [TIMER], onClose = () => undefined) {
  return render(
    <BgTasksPanel
      sessionId="sess-1"
      tasks={tasks}
      messagesByTask={{}}
      open
      stage="in"
      onClose={onClose}
    />
  );
}

describe('后台任务面板', () => {
  it('左右布局没有顶栏，清理入口在左栏最后，Escape 可以关闭', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderPanel([SHELL, FINISHED], onClose);
    const dialog = screen.getByRole('dialog', { name: '后台任务' });
    expect(dialog.className).toMatch(/\bbg-tasks-pop\b/);
    expect(dialog.querySelector('.bg-tasks-head, .bg-task-head')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '关闭面板' })).toBeNull();
    const sidebar = within(dialog).getByRole('complementary');
    const clear = within(sidebar).getByRole('button', { name: '清除已完成' });
    expect(within(sidebar).getAllByRole('button').at(-1)).toBe(clear);

    await user.click(clear);
    expect(currentApiMock().mockOf('bgTasks.clearFinished')).toHaveBeenCalledWith('sess-1');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('任务切换保留各自的命令、实际工作目录和 PTY，旧终端回调不会影响新任务', async () => {
    const user = userEvent.setup();
    renderPanel([SHELL, FINISHED]);
    const terminal = screen.getByTestId('bg-shell-1');
    expect(terminal.querySelector('pre')?.textContent).toBe(SHELL.cwd + '> ' + SHELL.detail);
    expect(vi.mocked(TerminalView).mock.calls.at(-1)?.[0]).toMatchObject({
      sessionId: 'bg-shell-1', cwd: SHELL.cwd, linkSessionId: 'sess-1'
    });
    const first = vi.mocked(TerminalView).mock.calls.at(-1)![0].onOutputStateChange!;
    act(() => first('empty'));
    expect(within(terminal).getByRole('status').textContent).toBe('等待终端输出…');
    act(() => first('ready'));
    expect(within(terminal).queryByRole('status')).toBeNull();

    await user.click(screen.getByRole('button', { name: /构建/ }));
    expect(screen.queryByTestId('bg-shell-1')).toBeNull();
    const next = screen.getByTestId('bg-shell-2');
    expect(next.querySelector('pre')?.textContent).toBe('$ ' + FINISHED.detail);
    act(() => first('ready'));
    expect(within(next).getByRole('status').textContent).toBe('正在读取终端输出…');
    act(() => vi.mocked(TerminalView).mock.calls.at(-1)![0].onOutputStateChange!('empty'));
    expect(within(next).getByRole('status').textContent).toBe('没有可回放的终端输出');
    expect(within(next).getByText('已有的输出摘要')).not.toBeNull();
  });

  it('选择和删除分别使用原生按钮，键盘删除时不切换任务', async () => {
    const user = userEvent.setup();
    renderPanel([SHELL, FINISHED]);
    const running = screen.getByRole('button', { name: /开发服务/ });
    const completed = screen.getByRole('button', { name: /构建/ });
    const remove = screen.getByRole('button', { name: '删除任务' });
    expect(running.getAttribute('aria-pressed')).toBe('true');
    expect(completed.tagName).toBe('BUTTON');
    expect(completed.contains(remove)).toBe(false);
    expect(completed.textContent).toBe(FINISHED.label);
    expect(completed.querySelectorAll('.bg-task-item-state.is-done')).toHaveLength(1);
    expect(completed.getAttribute('aria-description')).toContain('已完成');
    expect(completed.title).toContain('已完成');
    remove.focus();
    await user.keyboard(' ');
    expect(currentApiMock().mockOf('bgTasks.remove')).toHaveBeenCalledWith(FINISHED.id);
    expect(running.getAttribute('aria-pressed')).toBe('true');
    completed.focus();
    await user.keyboard('{Enter}');
    expect(completed.getAttribute('aria-pressed')).toBe('true');
  });

  it('运行中任务点取消走 bgTasks.kill，不按角特判圆角', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: '取消定时' }));
    expect(currentApiMock().mockOf('bgTasks.kill')).toHaveBeenCalledWith('bg-timer-1');
  });

  it('外壳四角同一 --radius-modal 且 overflow 裁子层，阴影走 token', () => {
    const css = readFileSync(resolve(here, '../../src/renderer/src/styles/bgTasks.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const block = stripped.match(/\.bg-tasks-pop\s*\{([^}]+)\}/)?.[1];
    expect(block).toBeTruthy();
    expect(block).toMatch(/border-radius:\s*var\(--radius-modal\)\s*;/);
    expect(block).toMatch(/overflow:\s*hidden\s*;/);
    expect(block).toMatch(/box-shadow:\s*var\(--shadow-pop\)\s*;/);
    // 禁止四值拆角（如 modal modal 0 0）或单角覆盖——那会再把某一角修成直角
    expect(block).not.toMatch(/border-radius:\s*var\(--radius-modal\)\s+var\(--radius-modal\)/);
    expect(stripped).not.toMatch(/\.bg-tasks-pop[^{]*\{[^}]*border-(top|bottom)-(left|right)-radius/);
  });
});
