/**
 * 看板动作、交付证据与人类验收边界。
 */
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StoreProvider } from '../../src/renderer/src/store';
import { BoardCard } from '../../src/renderer/src/panels/BoardCard';
import { BoardPanel } from '../../src/renderer/src/panels/BoardPanel';
import { setBoardFilterPanelIds, setBoardFilterWorkspaceIds, setFilterActiveWorkspace, setFreeViewMode } from '../../src/renderer/src/panels/freeViewStore';
import { markNeedsRead, retainNeedsRead } from '../../src/renderer/src/panels/needsReadStore';
import { currentApiMock } from './helpers/api-mock';
import type { SessionMeta } from '../../src/shared/types';

const WS = [{ id: 'ws-a', path: 'E:/demo/a', name: 'Alpha', openedAt: 1 }];
const delivery = { assignmentId: 'worker:s', deliveryRef: 'round-2-v3', round: 2 };

function sess(partial: Partial<SessionMeta> & Pick<SessionMeta, 'id' | 'name'>): SessionMeta {
  return {
    type: 'terminal',
    createdAt: 1,
    lastUsedAt: 1,
    launchKind: 'agent',
    runtime: 'cursor',
    workspaceId: 'ws-a',
    status: 'running',
    lifecycle: 'idle',
    phase: { value: 'needs_you', source: 'model', ts: 1 },
    ...partial
  };
}

function seed(sessions: SessionMeta[]): void {
  const mock = currentApiMock();
  mock.override('workspaces.list', () =>
    Promise.resolve({ workspaces: WS, activeWorkspaceId: 'ws-a' })
  );
  mock.override('config.get', () =>
    Promise.resolve({ workspaces: WS, activeWorkspaceId: 'ws-a', locale: 'zh-CN' })
  );
  mock.override('sessions.list', () =>
    Promise.resolve({ sessions, activeId: sessions[0]?.id ?? null })
  );
}

beforeEach(() => {
  retainNeedsRead([]);
  setFilterActiveWorkspace(false);
  setBoardFilterWorkspaceIds(null);
  setBoardFilterPanelIds(null);
  setFreeViewMode('status');
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false
      })) as typeof window.matchMedia;
  }
});

describe('按下一步分组', () => {
  const now = Date.now();
  const version = { ...delivery, revision: 3, requirementsRef: 'q', review: 'pending' as const,
    origin: { inputId: 'in', requestId: 'req' } };
  const current = () => within(document.querySelector<HTMLElement>('.board-page.is-shown')!);
  const open = async (id: string) => {
    const button = document.querySelector<HTMLElement>('[data-scope="' + id + '"]')!;
    await userEvent.click(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
  };

  it('概览只出现三列，已读不销项，结果可展开，异常、其他和归档可追溯', async () => {
    const user = userEvent.setup();
    const ask = sess({ id: 'ask', name: '保留期限', phase: undefined,
      boardRequests: [{ id: '2', kind: 'approval', deadlineAt: now + 160_000 },
        { id: '1', kind: 'question', prompt: '保留多少天？', deadlineAt: now + 90_000 }] });
    const rows = [ask, sess({ id: 'quiet', name: '等待后台输出', lifecycle: 'quiet', phase: undefined }),
      sess({ id: 'stale', name: '尝试连接', lifecycle: 'starting', phase: undefined }),
      sess({ id: 'new', name: '等我输入', phase: undefined }),
      sess({ id: 'closed', name: '已验收报告', archived: true, phase: undefined,
        acceptanceLog: [{ at: now, actor: 'human', decision: 'passed' }] }),
      ...Array.from({ length: 5 }, (_, i) => sess({ id: 'r' + i, name: '答复' + i, phase: undefined,
        boardReply: { id: 'reply' + i, finishedAt: now - 1000 - i } }))];
    seed(rows);
    currentApiMock().override('sessions.list', async () => ({ sessions: rows, activeId: null,
      boardQueues: [{ workspaceId: 'ws-a', queued: 2, starting: 1, since: now }] }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    await screen.findByText('保留多少天？');
    expect(Array.from(document.querySelectorAll('.board-grid [data-zone]'), n => n.getAttribute('data-zone')))
      .toEqual(['needsYou', 'working', 'done']);
    expect(current().getByText('另有 1 项')).toBeTruthy();
    expect(current().getByText(/2 项排队中.*1 项启动中/)).toBeTruthy();
    expect(current().queryByRole('button', { name: '答复4' })).toBeNull();
    expect(current().queryByRole('button', { name: '等我输入' })).toBeNull();
    await user.click(current().getByRole('button', { name: /查看全部 6 项结果/ }));
    expect(current().getByRole('button', { name: '答复4' })).toBeTruthy();
    await user.click(current().getByRole('button', { name: '收起结果' }));
    await user.click(screen.getByRole('button', { name: /只看等你/ }));
    act(() => markNeedsRead('ask'));
    expect(current().getByRole('button', { name: '回答问题' }).closest('.board-card')?.getAttribute('data-needs')).toBe('read');
    expect(current().queryByRole('button', { name: '等待后台输出' })).toBeNull();
    await open('overview');
    await user.click(current().getByRole('button', { name: /逐项查看/ }));
    expect(current().getByText('暂无信号')).toBeTruthy();
    await open('other');
    expect(current().getByRole('button', { name: '等我输入' })).toBeTruthy();
    await open('archived');
    expect(current().getByRole('button', { name: '已验收报告' })).toBeTruthy();
    expect(currentApiMock().mockOf('sessions.archive')).not.toHaveBeenCalled();
  });

  it('待调度卡片保留工作区，按标题直接进入会话，不读取交付详情', async () => {
    const api = currentApiMock();
    const mail = { messageId: 'mail-2', mailboxWorkspaceId: 'ws-a', storedAt: now };
    seed([sess({ id: 's', name: '整理快捷键文档', meta: { workerCompletionNotice: 'enabled' },
      phase: { value: 'done', source: 'model', ts: now }, workerDelivery: { ...version, mail } })]);
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '整理快捷键文档' });
    const card = title.closest<HTMLElement>('.board-card')!;
    expect(card.closest('[data-zone]')?.getAttribute('data-zone')).toBe('working');
    expect(card.textContent).toContain('待调度处理');
    expect(card.textContent).not.toMatch(/查看依据|交付信|交付邮件|已存信/);
    expect(card.querySelector('.board-card-source')?.textContent).toBe('Alpha');
    expect(card.querySelector('.board-card-action')).toBeNull();
    title.focus();
    await userEvent.keyboard('{Enter}');
    expect(api.mockOf('sessions.select')).toHaveBeenCalledWith('s');
    expect(api.mockOf('sessions.deliveryPreview')).not.toHaveBeenCalled();
    expect(api.mockOf('sessions.readWorkerDeliveryReport')).not.toHaveBeenCalled();
    expect(api.mockOf('sessions.review')).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('检查未通过直接展示对应的失败原因，未核验项和旧的成功摘要不能抢占', async () => {
    const api = currentApiMock();
    const checks = [
      { id: 'pending', required: true, status: 'unchecked' as const, reason: 'check-timeout' },
      { id: 'c', required: true, status: 'fail' as const, reason: 'literal-missing' }
    ];
    seed([sess({ id: 's', name: '兼容性报告', meta: { workerCompletionNotice: 'enabled' },
      liveStatus: { label: '已完成', kind: 'done', ts: now },
      phase: { value: 'done', source: 'model', ts: now }, workerDelivery: { ...version, checks } })]);
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const card = (await screen.findByRole('button', { name: '兼容性报告' })).closest<HTMLElement>('.board-card')!;
    expect(card.closest('[data-zone]')?.getAttribute('data-zone')).toBe('working');
    expect(card.textContent).toContain('检查未通过');
    expect(card.textContent).toContain('1 项必需检查未通过 · 缺少要求的文字');
    expect(card.textContent).not.toMatch(/已完成|查看依据|检查超时/);
    expect(card.querySelector('.board-card-action')).toBeNull();
    await userEvent.click(card);
    expect(api.mockOf('sessions.select')).toHaveBeenCalledWith('s');
    expect(api.mockOf('sessions.deliveryPreview')).not.toHaveBeenCalled();
    expect(api.mockOf('sessions.review')).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('只有进入验收才读取本版逐项检查，取消不会通过或打回', async () => {
    const api = currentApiMock();
    seed([sess({ id: 's', name: '核对快捷键文档', meta: { workerCompletionNotice: 'enabled' }, workerDelivery: version })]);
    api.override('sessions.deliveryPreview', async () => ({
      ok: true, round: 2, deliveryRef: delivery.deliveryRef, checks: [{ id: 'tab', required: true, status: 'pass' }],
      criteria: [{ id: 'tab', description: '已记录 Tab 顺序', kind: 'contains', required: true }], evidence: ['mail-2']
    }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const accept = await screen.findByRole('button', { name: '查看交付' });
    expect(api.mockOf('sessions.deliveryPreview')).not.toHaveBeenCalled();
    await userEvent.click(accept);
    const dialog = within(await screen.findByRole('dialog', { name: /验收「核对快捷键文档」/ }));
    expect(await dialog.findByText('已记录 Tab 顺序')).toBeTruthy();
    expect(dialog.getByText(/必需项 · 检查通过/)).toBeTruthy();
    expect(dialog.getByRole('button', { name: '打回重做' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: '验收并归档' })).toBeTruthy();
    expect(api.mockOf('sessions.deliveryPreview')).toHaveBeenCalledWith({ sessionId: 's', deliveryRef: delivery.deliveryRef });
    await userEvent.click(dialog.getByRole('button', { name: '取消' }));
    expect(api.mockOf('sessions.review')).not.toHaveBeenCalled();
  });

  it('稍后验收只作用于当前交付，搁置后从其他会话继续，新的提问仍会置顶', async () => {
    const api = currentApiMock();
    const user = userEvent.setup();
    const row = sess({ id: 's', name: '验收报告', meta: { workerCompletionNotice: 'enabled' }, workerDelivery: version });
    seed([row]);
    api.override('sessions.review', async () => ({ ok: true }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const action = await screen.findByRole('button', { name: '查看交付' });
    await user.pointer({ keys: '[MouseRight]', target: action.closest('.board-card')! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '稍后验收' }));
    expect(api.mockOf('sessions.review')).toHaveBeenCalledWith({ sessionId: 's', deliveryRef: delivery.deliveryRef, decision: 'deferred' });
    const held = { ...row, reviewDeferred: true, workerDelivery: { ...version, review: 'deferred', deliveryRef: 'next' } };
    await act(async () => api.emit('sessions:changed', { sessions: [held], activeId: null }));
    await open('other');
    expect(current().getByRole('button', { name: '查看交付' })).toBeTruthy();
    await act(async () => api.emit('sessions:changed', { sessions: [{ ...held, boardRequests: [{ id: 'ask', kind: 'question' }] }], activeId: null }));
    await open('overview');
    expect(current().getByRole('button', { name: '回答问题' })).toBeTruthy();
  });
});

describe('看板待验收（P12/R4）', () => {
  it('静默任务显示等待输出状态，不能归入空闲', async () => {
    seed([sess({ id: 'quiet', name: '静默长命令', phase: undefined, lifecycle: 'quiet' })]);
    setFilterActiveWorkspace(true);
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '静默长命令' });
    const card = title.closest('.board-card')!;
    expect(card.querySelector('.session-rail-status')?.textContent).toBe('等待输出');
    expect(card.querySelector('.session-rail-status')?.textContent).not.toBe('空闲');
  });
  it('审批/问题/无信号/退出点击卡片进入会话', async () => {
    const user = userEvent.setup();
    seed([
      sess({ id: 'review', name: '真实交付' }),
      sess({ id: 'approval', name: '等待授权', activity: { kind: 'blocked', ts: Date.now() } }),
      sess({ id: 'question', name: '需要回答', activity: { kind: 'waiting_input', ts: Date.now() } }),
      sess({ id: 'signal', name: '没有信号', phase: undefined, lifecycle: 'starting' }),
      sess({ id: 'exit', name: '异常退出', lifecycle: 'exited', status: 'exited' })
    ]);
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    await screen.findByRole('button', { name: '需要回答' });
    for (const label of ['打开审批', '通过', '打回', '搁置', '查看会话', '继续对话', '更多']) expect(screen.queryByRole('button', { name: label })).toBeNull();
    await user.click(screen.getByRole('button', { name: '需要回答' }));
    expect(currentApiMock().mockOf('sessions.select')).toHaveBeenCalledWith('question');
  });
  it('需要你列排除归档但包含未闭环退出', async () => {
    seed([
      sess({ id: 's-live', name: '等验收活的' }),
      sess({ id: 's-arch', name: '已归档还挂 needs_you', archived: true }),
      sess({ id: 's-exit', name: '进程已退出', lifecycle: 'exited', status: 'exited' })
    ]);
    render(
      <StoreProvider>
        <BoardPanel />
      </StoreProvider>
    );
    await screen.findByText('等验收活的', { selector: '.board-grid .board-card-name' });
    const col = document.querySelector('.board-column[data-zone="needsYou"]');
    expect(col?.textContent).toContain('等验收活的');
    expect(col?.textContent).not.toContain('已归档还挂 needs_you');
    expect(col?.textContent).toContain('进程已退出');
    for (const label of ['通过', '打回', '搁置']) expect(screen.queryByRole('button', { name: label })).toBeNull();
    expect(screen.queryByRole('button', { name: '标记完成并归档' })).toBeNull();
  });

  it('卡片不再出现标记已处理；右键菜单仍可走 sessions.markProcessed', async () => {
    const user = userEvent.setup();
    seed([sess({ id: 's-proc', name: '待处理会话' })]);
    render(
      <StoreProvider>
        <BoardPanel />
      </StoreProvider>
    );
    await screen.findByRole('button', { name: '待处理会话' });
    expect(screen.queryByRole('button', { name: '标记完成并归档' })).toBeNull();
    const card = document.querySelector('.board-card');
    expect(card).toBeTruthy();
    await user.pointer({ keys: '[MouseRight]', target: card! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '标记完成并归档' }));
    expect(currentApiMock().mockOf('sessions.markProcessed')).toHaveBeenCalledWith('s-proc');
  });

  it('合入同时绑定菜单交付版本、预览仓库和逐项人工判断', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    seed([sess({ id: 's', name: '多仓验收', worktreePath: 'tree', worktreeBranch: 'feat', workerDelivery: delivery })]);
    mock.override('sessions.deliveryPreview', async () => ({
      ok: true, round: 2, deliveryRef: delivery.deliveryRef, previewRef: 'git-v1',
      candidate: ['engine', 'plugin'].map(name => ({ repository: name, name, source: 'feat',
        sourceCommit: name + '-src', target: 'release', targetCommit: name + '-dst' })),
      criteria: [{ id: 'a', description: '包含操作记录', kind: 'review', required: true }],
      checks: [{ id: 'a', manual: true, required: true, status: 'unchecked' },
        { id: 'b', required: false, status: 'fail', reason: 'literal-missing' }],
      evidence: ['mail-one', 'mail-two']
    }));
    mock.override('sessions.review', async () => ({ ok: true }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '多仓验收' });
    await user.pointer({ keys: '[MouseRight]', target: title.closest('.board-card')! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '验收并合入' }));
    const dialog = await screen.findByRole('dialog', { name: /第 2 轮交付/ });
    expect(mock.mockOf('sessions.deliveryPreview')).toHaveBeenCalledWith({ sessionId: 's', deliveryRef: delivery.deliveryRef });
    expect(dialog.textContent).toContain('feat@engine-src → release@engine-dst');
    expect(dialog.textContent).toContain('feat@plugin-src → release@plugin-dst');
    expect(dialog.textContent).toContain('建议项 · 检查未通过 · 缺少要求的文字');
    expect(dialog.textContent).toContain('包含操作记录');
    const accept = within(dialog).getByRole('button', { name: '验收并合入' });
    await user.click(accept);
    expect(mock.mockOf('sessions.review')).not.toHaveBeenCalled();
    await user.click(within(dialog).getByLabelText('判断依据'));
    await user.click(await screen.findByRole('option', { name: 'mail-two' }));
    await user.type(within(dialog).getByLabelText('通过理由（必填）'), '记录完整');
    await user.click(accept);
    expect(mock.mockOf('sessions.review')).toHaveBeenCalledWith({
      sessionId: 's', decision: 'passed', deliveryRef: 'round-2-v3', previewRef: 'git-v1',
      judgments: [{ id: 'a', evidence: 'mail-two', reason: '记录完整' }]
    });
  });

  it.each([
    [{ deliveryRef: 'another-version' }, '交付版本已变化'],
    [{ checks: [{ id: 'required', required: true, status: 'unchecked' }] }, '必需检查尚未全部通过'],
    [{ canPass: false, block: 'candidate-changed' }, '交付版本已变化']
  ] as const)('版本漂移或必需项未核实阻止提交 %o', async (override, message) => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    seed([sess({ id: 's', name: '版本漂移', workerDelivery: delivery })]);
    mock.override('sessions.deliveryPreview', async () => ({
      ok: true, round: 2, deliveryRef: delivery.deliveryRef, checks: [], evidence: [], ...override
    }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '版本漂移' });
    await user.pointer({ keys: '[MouseRight]', target: title.closest('.board-card')! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '验收并归档' }));
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    const accept = screen.getByRole('button', { name: '验收并归档' });
    expect(accept.hasAttribute('disabled')).toBe(true);
    await user.click(accept);
    expect(mock.mockOf('sessions.review')).not.toHaveBeenCalled();
  });

  it('处理会话的二次中断确认沿用原始交付版本', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    seed([sess({ id: 's', name: '已有交付', workerDelivery: delivery })]);
    mock.override('sessions.markProcessed', async () => ({ archiveConfirmation: ['active-child'] }));
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '已有交付' });
    await user.pointer({ keys: '[MouseRight]', target: title.closest('.board-card')! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '标记完成并归档' }));
    await user.click(await screen.findByRole('button', { name: '停止并归档' }));
    await waitFor(() => expect(mock.mockOf('sessions.markProcessed').mock.calls).toEqual([
      ['s', undefined, delivery.deliveryRef], ['s', ['active-child'], delivery.deliveryRef]
    ]));
  });

  it('取消预览后迟到的响应不能重新打开确认或提交已失效的判断', async () => {
    const user = userEvent.setup();
    const mock = currentApiMock();
    seed([sess({ id: 's', name: '取消预览', workerDelivery: delivery })]);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mock.override('sessions.deliveryPreview', async () => {
      await pending;
      return { ok: true, round: 2, deliveryRef: delivery.deliveryRef, checks: [], evidence: [] };
    });
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    const title = await screen.findByRole('button', { name: '取消预览' });
    await user.pointer({ keys: '[MouseRight]', target: title.closest('.board-card')! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '验收并归档' }));
    const dialog = await screen.findByRole('dialog', { name: '验收「取消预览」' });
    expect(within(dialog).getByRole('button', { name: '验收并归档' }).hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await act(async () => { release(); await pending; });
    expect(screen.queryByRole('dialog', { name: /取消预览/ })).toBeNull();
    expect(mock.mockOf('sessions.review')).not.toHaveBeenCalled();
  });

});

const cardBase = {
  sessionId: 's1',
  name: '卡',
  runtimeLabel: 'pi',
  relTimeTs: Date.now(),
  isActive: false,
  onSelect: () => {},
  onContextMenu: () => {}
};

describe('BoardCard 待验收行', () => {
  it('待验收状态不重复展示默认等验收胶囊', () => {
    const { container } = render(<BoardCard {...cardBase} status="waiting" liveLabel="等验收" reviewable />);
    expect(container.querySelector('.session-rail-status')?.textContent).toBe('待验收');
    expect(container.querySelector('.board-card-capsule')).toBeNull();
  });
  it('状态 label 不冒充测试证据，标题可用键盘打开，说明有完整 title', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const { container } = render(<BoardCard {...cardBase} status="blocked" liveLabel="等待 API key" reviewSessionId="s1" reviewItem={cardBase.name} reviewSummary="完整说明" onSelect={onSelect} />);
    expect(container.textContent).not.toContain('测试证据');
    expect(container.querySelectorAll('.board-card-name')).toHaveLength(1);
    expect(screen.getByTitle('完整说明')).toBeTruthy();
    screen.getByRole('button', { name: cardBase.name }).focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('s1');
  });
  it('普通 memo 卡片的相对更新时间持续刷新', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_800_000_000_000);
      const { container, unmount } = render(<BoardCard {...cardBase} relTimeTs={Date.now() - 120_000} status="working" />);
      expect(container.querySelector('.session-reltime')?.textContent).toBe('2m');
      act(() => vi.advanceTimersByTime(65_000));
      expect(container.querySelector('.session-reltime')?.textContent).toBe('3m');
      unmount();
    } finally { vi.useRealTimers(); }
  });
  it('只展示有内容的条目、说明和风险，不重复标识与分支', () => {
    const { container } = render(
      <BoardCard
        {...cardBase}
        status="waiting"
        reviewSessionId="aaaaaaaa"
        reviewItem="t-12"
        reviewSummary="vitest 绿"
        reviewRisks="脏主仓"
      />
    );
    const block = container.querySelector('.board-card-review');
    expect(block?.textContent).not.toContain('aaaaaaaa');
    expect(block?.textContent).toContain('t-12');
    expect(block?.textContent).not.toContain('ao/aaaaaaaa');
    expect(block?.textContent).not.toContain('测试证据');
    expect(block?.textContent).toContain('说明');
    expect(block?.textContent).toContain('vitest 绿');
    expect(block?.textContent).toContain('脏主仓');
  });
});

describe('BoardCard 标题行', () => {
  it('待验收、已完成和归档均不出现看板专属快捷操作', () => {
    for (const status of ['waiting', 'done', 'exited'] as const) {
      const view = render(<BoardCard {...cardBase} status={status} reviewable onArchive={() => {}} />);
      expect(view.container.querySelector('.board-card-toolbar, .board-card-actions, .board-card-more-btn')).toBeNull();
      expect(view.container.querySelector('.session-archive-btn')).toBeTruthy();
      view.unmount();
    }
  });
});

describe('看板卡片动作区（BoardPanel 接线）', () => {
  it('手动标记与进行中卡片只展示查看入口，保留原有归档能力', async () => {
    seed([
      sess({
        id: 's-done',
        name: '用户已完成',
        phase: { value: 'done', source: 'user', ts: Date.now() }
      }),
      sess({
        id: 's-work',
        name: '干活中',
        phase: undefined,
        lifecycle: 'working'
      })
    ]);
    render(
      <StoreProvider>
        <BoardPanel />
      </StoreProvider>
    );
    await screen.findByRole('button', { name: '用户已完成' });
    const doneCol = document.querySelector('.board-column[data-zone="done"]');
    expect(doneCol?.textContent).toContain('用户已完成');
    expect(doneCol?.textContent).toContain('手动标记');
    expect(doneCol?.querySelector('.st-done')).toBeNull();
    expect(doneCol?.querySelector('.board-card-action')?.textContent).toBe('查看结果');
    expect(doneCol?.querySelector('.board-card-actions')).toBeNull();
    expect(doneCol?.querySelector('.session-archive-btn')).toBeTruthy();
    const workCol = document.querySelector('.board-column[data-zone="working"]');
    expect(workCol?.textContent).toContain('干活中');
    expect(workCol?.querySelector('.board-card-actions')).toBeNull();
    expect(screen.queryByRole('button', { name: '标记完成' })).toBeNull();
    expect(screen.queryByRole('button', { name: '标记完成并归档' })).toBeNull();
  });

  it('归档卡片沿用会话行的恢复按钮，右键仍有取消归档与删除', async () => {
    const user = userEvent.setup();
    seed([
      sess({
        id: 's-arch',
        name: '归档会话',
        archived: true,
        lifecycle: 'exited',
        status: 'exited'
      })
    ]);
    render(
      <StoreProvider>
        <BoardPanel />
      </StoreProvider>
    );
    await user.click(await screen.findByRole('button', { name: '过滤' }));
    const filter = await screen.findByRole('dialog', { name: '过滤' });
    const filterRows = within(filter);
    for (const label of ['代办', '进行中', '等你处理', '最近结果', '其他会话', '需核对']) {
      await user.click(filterRows.getByRole('checkbox', { name: label }));
    }
    await screen.findByText('归档会话');
    const archCol = document.querySelector('.board-column[data-zone="archived"]');
    expect(archCol?.querySelector('.session-archive-btn')?.getAttribute('aria-label')).toBe('取消归档');
    expect(archCol?.querySelector('.board-card-actions')).toBeNull();
    const card = archCol?.querySelector('.board-card');
    expect(card).toBeTruthy();
    await user.pointer({ keys: '[MouseRight]', target: card! });
    expect(await screen.findByRole('menuitemcheckbox', { name: '取消归档' })).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: '永久删除' })).toBeTruthy();
    expect(screen.queryByRole('menuitemcheckbox', { name: '标记完成' })).toBeNull();
  });

  it('需要你列右键仍有标记完成 / 归档 / 标记已处理', async () => {
    const user = userEvent.setup();
    seed([sess({ id: 's-need', name: '等验收会话' })]);
    render(
      <StoreProvider>
        <BoardPanel />
      </StoreProvider>
    );
    await screen.findByRole('button', { name: '等验收会话' });
    const card = document.querySelector('.board-column[data-zone="needsYou"] .board-card');
    expect(card).toBeTruthy();
    await user.pointer({ keys: '[MouseRight]', target: card! });
    expect(await screen.findByRole('menuitemcheckbox', { name: '标记完成' })).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: '归档' })).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: '标记完成并归档' })).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: '验收并归档' })).toBeTruthy();
  });

  it('确认验收并合入后，按正常验收路径提交', async () => {
    const user = userEvent.setup();
    seed([sess({ id: 'merge', name: '隔离交付', worktreePath: 'E:/task', worktreeBranch: 'ao/task' })]);
    render(<StoreProvider><BoardPanel /></StoreProvider>);
    await screen.findByRole('button', { name: '隔离交付' });
    const card = document.querySelector('.board-column[data-zone="needsYou"] .board-card');
    await user.pointer({ keys: '[MouseRight]', target: card! });
    await user.click(await screen.findByRole('menuitemcheckbox', { name: '验收并合入' }));
    const dialog = await screen.findByRole('dialog', { name: '验收「隔离交付」' });
    expect(within(dialog).getByText(/ao\/task/)).toBeTruthy();
    expect(currentApiMock().mockOf('sessions.review')).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: '验收并合入' }));
    expect(currentApiMock().mockOf('sessions.review')).toHaveBeenCalledWith({ sessionId: 'merge', decision: 'passed' });
  });
});
