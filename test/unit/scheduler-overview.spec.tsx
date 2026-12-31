import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { closeTopOverlay } from '../../src/renderer/src/keybindings/overlayStack';
import { AgentFloat } from '../../src/renderer/src/panels/AgentFloat';
import { StoreProvider, useUiActionsStore } from '../../src/renderer/src/store';
import { getDraft } from '../../src/renderer/src/composerDrafts';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';
import { resetOrchestratorListenersForTest } from '../../src/renderer/src/chatSurface/orchestratorSurface';
import { currentApiMock } from './helpers/api-mock';
import { installNativeDialogMock } from './helpers/native-dialog';
import type { WorkspaceInfo } from '../../src/shared/types';
import { workspaceIconValue } from '../../src/shared/workspaceIcons';
import { WORKSPACE_SORT_HOLD_MS } from '../../src/renderer/src/hooks/useWorkspaceReorder';
import { MOTION } from '../../src/renderer/src/components/motion';

installNativeDialogMock();

const ALPHA: WorkspaceInfo = { id: 'overview-alpha', name: 'Alpha', path: '/example/alpha', openedAt: 1 };
const BETA: WorkspaceInfo = { id: 'overview-beta', name: 'Beta', path: '/example/beta', openedAt: 2 };
const GAMMA: WorkspaceInfo = { id: 'overview-gamma', name: 'Gamma', path: '/example/gamma', openedAt: 3 };

function TestWorkbench({ inline }: { inline: boolean }): React.JSX.Element {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const { requestComposerInsert } = useUiActionsStore();
  return (
    <>
      <div ref={setSlot} className="left-ws-slot" />
      <AgentFloat stackInline={inline} wsStackSlot={slot} />
      <button type="button" onClick={() => requestComposerInsert('划词内容')}>插入选区</button>
    </>
  );
}

async function renderWorkbench(workspaces = [ALPHA, BETA], inline = false): Promise<HTMLElement> {
  resetOrchestratorListenersForTest();
  const mock = currentApiMock();
  const initial = { workspaces, activeWorkspaceId: workspaces[0].id };
  mock.override('workspaces.list', () => Promise.resolve(initial));
  mock.override('config.get', () => Promise.resolve({ ...initial, locale: 'zh-CN' }));
  mock.override('chat.send', () => Promise.resolve({ accepted: true }));
  await act(async () => {
    render(<StoreProvider><KeybindingProvider><TestWorkbench inline={inline} /></KeybindingProvider></StoreProvider>);
  });
  return screen.findByRole('button', { name: '展开并排对话' });
}

function columns(): HTMLElement[] {
  return within(screen.getByRole('dialog', { name: '工作区对话' })).getAllByRole('region', { name: /^(Alpha|Beta)$/ });
}

function editor(parent: ParentNode): HTMLElement {
  const element = parent.querySelector<HTMLElement>('[contenteditable="true"]');
  expect(element).toBeTruthy();
  return element!;
}

function type(editor: HTMLElement, value: string): void {
  editor.textContent = value;
  fireEvent.input(editor);
}

function expandedOverview() {
  const dialog = screen.getByRole('dialog', { name: '工作区对话' });
  const button = within(dialog).getByRole('button', { name: '台前调度' });
  return {
    dialog,
    button,
    split: within(dialog).getByRole('button', { name: '并排模式' }),
    thumbnail: (name: string) => within(dialog).getByRole('button', { name: `聚焦 ${name} 面板` }),
    panel: (name: string) => within(dialog).getByRole('region', { name })
  };
}

function deferredTransition() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function panelOrder(track: Element): string[] {
  return Array.from(track.querySelectorAll<HTMLElement>(':scope > [data-scheduler-workspace]'),
    slot => slot.dataset.schedulerWorkspace!);
}

function pointer(target: Element | Window, name: string, x: number, y: number, pointerId = 1): void {
  fireEvent(target, Object.assign(new MouseEvent(name, { clientX: x, clientY: y, bubbles: true, cancelable: true }),
    { pointerId, isPrimary: true, pointerType: 'mouse' }));
}

function mockPanelRects(track: HTMLElement): void {
  const viewport = new DOMRect(0, 76, 800, 600);
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(viewport);
  vi.spyOn(track.parentElement!, 'getBoundingClientRect').mockReturnValue(viewport);
  for (const slot of track.querySelectorAll<HTMLElement>('[data-scheduler-workspace]')) {
    vi.spyOn(slot, 'getBoundingClientRect').mockImplementation(() => {
      const slots = Array.from(track.querySelectorAll<HTMLElement>('[data-scheduler-workspace]:not([hidden])'));
      if (!track.hasAttribute('data-stage-manager')) return new DOMRect(24 + 252 * slots.indexOf(slot), 80, 240, 560);
      if (slot.dataset.stagePanel === 'main') return new DOMRect(150, 80, 620, 560);
      const thumbnails = slots.filter(item => item.dataset.stagePanel === 'thumbnail');
      const index = thumbnails.indexOf(slot);
      const columns = Number(track.style.getPropertyValue('--scheduler-stage-columns')) || 1;
      return new DOMRect(24 + 120 * (index % columns), 80 + 124 * Math.floor(index / columns), 105, 95);
    });
  }
}

describe('调度并排对话', () => {
  beforeEach(() => {
    localStorage.removeItem('muster.schedulerOverviewSizes.v1');
    localStorage.removeItem('muster.schedulerOverviewStageSizes.v1');
    localStorage.removeItem('muster.schedulerOverviewStatuses.v1');
    sessionStorage.removeItem('muster.schedulerOverviewStage.v1');
    sessionStorage.removeItem('muster.schedulerOverviewOrder.v1');
  });

  it('长按标题横向换序，原会话与草稿保活，收起再展开仍使用该顺序', async () => {
    const trigger = await renderWorkbench([ALPHA, BETA, GAMMA]);
    const originalSidebar = localStorage.getItem('muster.workspaceOrder.v1');
    fireEvent.click(trigger);
    const { dialog, panel } = expandedOverview();
    const track = dialog.querySelector<HTMLElement>('.scheduler-overview-track')!;
    const alpha = panel('Alpha');
    const composer = editor(alpha);
    const handle = within(alpha).getByRole('group', { name: '调整 Alpha 面板顺序' });
    mockPanelRects(track);
    type(composer, '拖动以后保留');
    vi.useFakeTimers();
    try {
      pointer(handle, 'pointerdown', 80, 96);
      act(() => vi.advanceTimersByTime(WORKSPACE_SORT_HOLD_MS - 1));
      pointer(window, 'pointermove', 700, 96);
      pointer(window, 'pointerup', 700, 96);
      expect(panelOrder(track)).toEqual([ALPHA.id, BETA.id, GAMMA.id]);

      pointer(handle, 'pointerdown', 80, 96);
      act(() => vi.advanceTimersByTime(WORKSPACE_SORT_HOLD_MS));
      pointer(window, 'pointermove', 700, 96);
      act(() => vi.advanceTimersByTime(20));
      expect(panelOrder(track)).toEqual([ALPHA.id, BETA.id, GAMMA.id]);
      expect(track.querySelector('[data-scheduler-dragging]')).toBe(alpha.closest('[data-scheduler-workspace]'));
      pointer(window, 'pointerup', 700, 96);
      expect(panelOrder(track)).toEqual([BETA.id, GAMMA.id, ALPHA.id]);
      expect(panel('Alpha')).toBe(alpha);
      expect(editor(alpha)).toBe(composer);
      expect(composer.textContent).toBe('拖动以后保留');
      expect(localStorage.getItem('muster.workspaceOrder.v1')).toBe(originalSidebar);
      expect(JSON.parse(sessionStorage.getItem('muster.schedulerOverviewOrder.v1')!)).toEqual(panelOrder(track));
    } finally { vi.useRealTimers(); }

    fireEvent.click(within(dialog).getByRole('button', { name: '收起并排对话' }));
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    fireEvent.click(trigger);
    expect(panelOrder(expandedOverview().dialog.querySelector('.scheduler-overview-track')!)).toEqual([BETA.id, GAMMA.id, ALPHA.id]);
    expect(currentApiMock().mockOf('workspaces.switch')).not.toHaveBeenCalled();
  });

  it('缩略图长按纵向排序且松手不换焦，Esc 取消，短按和键盘仍可操作', async () => {
    fireEvent.click(await renderWorkbench([ALPHA, BETA, GAMMA]));
    const { button, dialog, panel, thumbnail } = expandedOverview();
    fireEvent.click(button);
    const alpha = panel('Alpha');
    const beta = thumbnail('Beta');
    const track = dialog.querySelector<HTMLElement>('.scheduler-overview-track')!;
    mockPanelRects(track);
    vi.useFakeTimers();
    try {
      pointer(beta, 'pointerdown', 62, 120);
      expect(fireEvent.keyDown(beta, { key: 'Escape' })).toBe(false);
      pointer(beta, 'pointerup', 62, 120);
      fireEvent.click(beta, { detail: 1 });
      expect(panel('Alpha')).toBe(alpha);

      pointer(beta, 'pointerdown', 62, 120);
      act(() => vi.advanceTimersByTime(WORKSPACE_SORT_HOLD_MS));
      pointer(window, 'pointermove', 62, 280);
      expect(fireEvent.keyDown(beta, { key: 'Escape' })).toBe(false);
      pointer(window, 'pointerup', 62, 280);
      expect(panelOrder(track)).toEqual([ALPHA.id, BETA.id, GAMMA.id]);
      expect(panel('Alpha')).toBe(alpha);

      pointer(beta, 'pointerdown', 62, 120);
      act(() => vi.advanceTimersByTime(WORKSPACE_SORT_HOLD_MS));
      pointer(window, 'pointerup', 62, 280, 2);
      expect(track.querySelector('[data-scheduler-dragging]')).not.toBeNull();
      const betaSlot = beta.closest<HTMLElement>('[data-scheduler-workspace]')!;
      const settling = deferredTransition();
      const cancel = vi.fn();
      Object.defineProperty(betaSlot, 'getAnimations', { value: () => [{ finished: settling.promise, cancel }] });
      pointer(window, 'pointermove', 62, 280);
      pointer(window, 'pointerup', 62, 280);
      fireEvent.click(beta, { detail: 1 });
      expect(panelOrder(track)).toEqual([ALPHA.id, GAMMA.id, BETA.id]);
      expect(panel('Alpha')).toBe(alpha);
      expect(thumbnail('Beta')).toBe(beta);
      expect(track.querySelector('[data-scheduler-drop-settling]')).toBe(betaSlot);
      await act(async () => settling.resolve());
      expect(track.querySelector('[data-scheduler-drop-settling]')).toBeNull();

      act(() => setInteractionPreferences({ motion: 'reduced' }));
      act(() => beta.focus());
      fireEvent.keyDown(beta, { key: 'ArrowUp', shiftKey: true });
      expect(panelOrder(track)).toEqual([ALPHA.id, BETA.id, GAMMA.id]);
      expect(document.activeElement).toBe(beta);
      expect(track.hasAttribute('data-arranging')).toBe(false);
      pointer(beta, 'pointerdown', 62, 120);
      pointer(beta, 'pointerup', 62, 120);
      fireEvent.click(beta, { detail: 1 });
      expect(panel('Beta')).toBeTruthy();
    } finally {
      act(() => setInteractionPreferences({ motion: 'system' }));
      vi.useRealTimers();
    }
  });

  it('多列缩略图可按方向键换序、斜向拖动，保持中央会话和焦点', async () => {
    const extra = Array.from({ length: 5 }, (_, index) => ({ ...GAMMA, id: `grid-${index}`, name: `Grid ${index}` }));
    fireEvent.click(await renderWorkbench([ALPHA, BETA, GAMMA, ...extra]));
    const { button, dialog, panel, thumbnail } = expandedOverview();
    const track = dialog.querySelector<HTMLElement>('.scheduler-overview-track')!;
    Object.defineProperties(track.parentElement!, { clientWidth: { value: 1840 }, clientHeight: { value: 1008 } });
    track.style.padding = '4px 24px 14px';
    track.style.setProperty('--scheduler-overview-gap', '12px');
    track.style.setProperty('--scheduler-stage-label-h', '26px');
    mockPanelRects(track);
    fireEvent.click(button);
    expect(track.style.getPropertyValue('--scheduler-stage-columns')).toBe('2');
    const alpha = panel('Alpha');
    const beta = thumbnail('Beta');
    act(() => beta.focus());
    fireEvent.keyDown(beta, { key: 'ArrowRight', shiftKey: true });
    expect(panelOrder(track).slice(0, 4)).toEqual([ALPHA.id, GAMMA.id, BETA.id, extra[0].id]);
    expect(document.activeElement).toBe(beta);

    vi.useFakeTimers();
    try {
      pointer(beta, 'pointerdown', 196, 127);
      act(() => vi.advanceTimersByTime(WORKSPACE_SORT_HOLD_MS));
      pointer(window, 'pointermove', 76, 251);
      act(() => vi.advanceTimersByTime(20));
      expect(track.dataset.schedulerReorderTarget).toBe('grid');
      pointer(window, 'pointerup', 76, 251);
      expect(panelOrder(track).slice(0, 4)).toEqual([ALPHA.id, GAMMA.id, extra[0].id, BETA.id]);
      expect(panel('Alpha')).toBe(alpha);
      expect(document.activeElement).toBe(beta);
    } finally { vi.useRealTimers(); }
  });

  it('台前调度等比缩放活面板，换焦后保留会话实例和草稿', async () => {
    const trigger = await renderWorkbench([
      { ...ALPHA, avatar: workspaceIconValue('design') }, { ...BETA, avatar: ' 🧪 ' }
    ]);
    const workspaceRow = within(trigger.closest<HTMLElement>('.agent-ws-stack')!).getByRole('button', { name: ALPHA.name })
      .closest('.agent-ws-stack-item');
    const listIcon = workspaceRow?.querySelector('.agent-float-avatar img');
    expect(listIcon?.getAttribute('src')).toContain('/design.webp');
    fireEvent.click(trigger);
    const { button, dialog, split, thumbnail, panel } = expandedOverview();
    const alpha = panel('Alpha');
    const beta = panel('Beta');
    const betaEditor = editor(beta);
    const alphaEditor = editor(alpha);
    type(betaEditor, '保留当前草稿');
    act(() => betaEditor.focus());
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.previousElementSibling).toBe(split);
    expect(split.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(split.getAttribute('aria-pressed')).toBe('false');
    expect(panel('Beta')).toBe(beta);
    expect(within(dialog).queryByRole('region', { name: 'Alpha' })).toBeNull();
    const alphaView = alpha.parentElement!;
    expect(alphaView.hasAttribute('inert')).toBe(true);
    expect(alphaView.style.transform).toMatch(/^scale\([^,]+\)$/);
    expect(beta.parentElement!.style.transform).toBe('');
    const alphaIcon = thumbnail('Alpha').querySelector('[aria-hidden="true"] img');
    expect(alphaIcon?.getAttribute('src')).toBe(listIcon?.getAttribute('src'));
    expect(alphaIcon?.getAttribute('alt')).toBe('');
    expect(alphaIcon?.parentElement?.nextElementSibling?.textContent).toBe(ALPHA.name);

    const mock = currentApiMock();
    await act(async () => {
      const content = '缩略图实时回复';
      const message = { id: 'stage-live-reply', role: 'assistant', content,
        parts: [{ kind: 'text', text: content }], createdAt: Date.now() };
      mock.emit('agent:message', { ...message, workspaceId: ALPHA.id });
      mock.emit('agent:done', { workspaceId: ALPHA.id, message });
    });
    expect(await within(alpha).findByText('缩略图实时回复')).toBeTruthy();
    fireEvent.click(alphaIcon!);
    expect(panel('Alpha')).toBe(alpha);
    expect(document.activeElement).toBe(alpha);
    expect(editor(alpha)).toBe(alphaEditor);
    expect(beta.querySelector('[contenteditable]')).toBe(betaEditor);
    expect(betaEditor.textContent).toBe('保留当前草稿');
    expect(thumbnail('Beta').querySelector('[aria-hidden="true"]')?.textContent).toBe('🧪');
    fireEvent.click(split);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(columns()).toEqual([alpha, beta]);
    expect(mock.mockOf('workspaces.switch')).not.toHaveBeenCalled();
    expect(mock.mockOf('chat.send')).not.toHaveBeenCalled();
  });

  it('缩起并重新展开仍使用台前调度，过滤掉焦点时提升一块可见面板', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    let overview = expandedOverview();
    fireEvent.click(within(overview.panel('Alpha')).getByRole('button', { name: '更改面板状态（未标记）' }));
    fireEvent.click(within(overview.panel('Alpha')).getByRole('button', { name: '进行中' }));
    fireEvent.click(overview.button);
    fireEvent.click(within(overview.dialog).getByRole('button', { name: '收起并排对话' }));
    await waitFor(() => expect(overview.dialog.isConnected).toBe(false));

    fireEvent.click(trigger);
    overview = expandedOverview();
    expect(overview.button.getAttribute('aria-pressed')).toBe('true');
    const alpha = overview.panel('Alpha');
    expect(overview.thumbnail('Beta')).toBeTruthy();
    const filter = within(overview.dialog).getByRole('button', { name: '按状态筛选' });
    fireEvent.click(filter);
    fireEvent.click(within(overview.dialog).getByRole('checkbox', { name: '进行中' }));
    expect(overview.panel('Beta')).toBeTruthy();
    expect(alpha.isConnected).toBe(true);
    expect(within(overview.dialog).queryByRole('button', { name: /^聚焦 .* 面板$/ })).toBeNull();
  });

  it('减少动态效果时直接提交布局与焦点，不读取动画起点', async () => {
    setInteractionPreferences({ motion: 'reduced' });
    try {
      fireEvent.click(await renderWorkbench());
      const { dialog, button, split, thumbnail, panel } = expandedOverview();
      const track = dialog.querySelector<HTMLElement>('.scheduler-overview-track')!;
      const geometry = vi.spyOn(panel('Alpha').closest('.scheduler-overview-panel-motion')!, 'getBoundingClientRect');
      fireEvent.click(button);
      fireEvent.click(thumbnail('Beta'));
      expect(panel('Beta')).toBeTruthy();
      expect(geometry).not.toHaveBeenCalled();
      expect(track.hasAttribute('data-stage-motion')).toBe(false);
      fireEvent.click(split);
      expect(columns()).toHaveLength(2);
    } finally {
      act(() => setInteractionPreferences({ motion: 'system' }));
    }
  });

  it('连点从当前绘制矩形继续，上一轮过渡结束不会清理下一轮', async () => {
    fireEvent.click(await renderWorkbench([ALPHA, BETA, GAMMA]));
    const { dialog, button, thumbnail, panel } = expandedOverview();
    fireEvent.click(button);
    const track = dialog.querySelector<HTMLElement>('.scheduler-overview-track')!;
    const layers = Array.from(track.querySelectorAll<HTMLElement>('.scheduler-overview-panel-motion'));
    expect(layers).toHaveLength(3);
    let paintedAlpha: DOMRect | undefined;
    const first = deferredTransition();
    const second = deferredTransition();
    const cancelFirst = vi.fn(() => { paintedAlpha = undefined; });
    let animation = first;
    for (const [index, layer] of layers.entries()) {
      const slot = layer.parentElement!;
      const bounds = () => slot.dataset.stagePanel === 'thumbnail'
        ? new DOMRect(24, 56 + index * 160, 102, 136) : new DOMRect(180, 56, 600, 800);
      vi.spyOn(slot, 'getBoundingClientRect').mockImplementation(bounds);
      vi.spyOn(layer, 'getBoundingClientRect').mockImplementation(() => index === 0 && paintedAlpha ? paintedAlpha : bounds());
      Object.defineProperty(layer, 'getAnimations', { value: () => [{
        finished: animation.promise, cancel: animation === first ? cancelFirst : vi.fn()
      }] });
    }
    const preparedAlpha: string[] = [];
    Object.defineProperty(track, 'offsetWidth', { get: () => {
      preparedAlpha.push(layers[0].style.getPropertyValue('--scheduler-stage-invert'));
      return 804;
    } });

    fireEvent.click(thumbnail('Beta'));
    expect(panel('Beta')).toBeTruthy();
    expect(track.dataset.stageMotion).toBe('play');
    expect(layers[0].hasAttribute('data-stage-moving')).toBe(true);
    expect(layers[2].hasAttribute('data-stage-moving')).toBe(false);
    paintedAlpha = new DOMRect(93, 80, 360, 480);
    animation = second;
    fireEvent.click(thumbnail('Alpha'));
    expect(panel('Alpha')).toBeTruthy();
    expect(cancelFirst).toHaveBeenCalled();
    expect(preparedAlpha).toEqual([
      `translate(156px, 0px) scale(${600 / 102}, ${800 / 136})`,
      'translate(-87px, 24px) scale(0.6, 0.6)'
    ]);
    await act(async () => first.resolve());
    expect(track.dataset.stageMotion).toBe('play');
    await act(async () => second.resolve());
    expect(track.hasAttribute('data-stage-motion')).toBe(false);
    expect(track.querySelector('[data-stage-moving]')).toBeNull();
  });

  it('快捷键开关调度单窗和并排，并沿用单窗草稿和会话', async () => {
    const trigger = await renderWorkbench();
    const press = (key: string, target: Element = document.body) => fireEvent.keyDown(target, { key, ctrlKey: true, shiftKey: true });
    const single = () => document.querySelector('.agent-float-anchor > .agent-float-panel.is-open');
    expect(press('D')).toBe(false);
    await waitFor(() => expect(single()).not.toBeNull());
    press('O', editor(single()!));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    press('O', editor(columns()[0]));
    await waitFor(() => expect(single()).not.toBeNull());
    press('D', editor(single()!));
    await waitFor(() => expect(single()).toBeNull());
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(currentApiMock().mockOf('chat.send')).not.toHaveBeenCalled();
  });

  it('展开只按筛选后的列错峰，台前主面板无需等待前面的缩略图', async () => {
    const trigger = await renderWorkbench([ALPHA, BETA, GAMMA]);
    fireEvent.click(trigger);
    const { dialog, panel, button, thumbnail } = expandedOverview();
    const steps = () => Array.from(dialog.querySelectorAll<HTMLElement>('.scheduler-overview-slot:not([hidden])'),
      slot => slot.style.getPropertyValue('--scheduler-stagger'));
    expect(steps()).toEqual(['0', '1', '2']);
    fireEvent.click(within(panel('Alpha')).getByRole('button', { name: '更改面板状态（未标记）' }));
    fireEvent.click(within(panel('Alpha')).getByRole('button', { name: '进行中' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '按状态筛选' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '进行中' }));
    expect(steps()).toEqual(['0', '1']);
    await act(async () => { fireEvent.click(button); });
    await act(async () => { fireEvent.click(thumbnail('Gamma')); });
    expect(steps()).toEqual(['0', '0']);
  });

  it('悬停选状态，按颜色筛选并保留被隐藏列的草稿和编辑器', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const overview = screen.getByRole('dialog', { name: '工作区对话' });
    const [alpha, beta] = columns();
    const betaEditor = editor(beta);
    type(betaEditor, '过滤时保留的草稿');
    const status = within(alpha).getByRole('button', { name: '更改面板状态（未标记）' });
    fireEvent.pointerEnter(status, { pointerType: 'mouse' });
    const palette = within(alpha).getByRole('group', { name: '选择面板状态' });
    fireEvent.click(within(palette).getByRole('button', { name: '进行中' }));
    expect(within(alpha).getByRole('button', { name: '更改面板状态（进行中）' })).toBe(status);

    const filter = within(overview).getByRole('button', { name: '按状态筛选' });
    fireEvent.click(filter);
    const menu = within(overview).getByRole('group', { name: '按状态筛选' });
    fireEvent.click(within(menu).getByRole('checkbox', { name: '未标记' }));
    expect(columns()).toEqual([alpha]);
    fireEvent.click(within(menu).getByRole('checkbox', { name: '进行中' }));
    expect(within(overview).getByText('没有符合筛选条件的面板')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('checkbox', { name: '显示全部状态' }));
    expect(columns()).toEqual([alpha, beta]);
    expect(editor(beta)).toBe(betaEditor);
    expect(betaEditor.textContent).toBe('过滤时保留的草稿');

    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(filter.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(filter);
    expect(screen.getByRole('dialog', { name: '工作区对话' })).toBe(overview);
  });

  it('在筛选弹层直接添加、重命名、删除状态，按工作区记住选中的状态', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const dialog = () => screen.getByRole('dialog', { name: '工作区对话' });
    const filter = () => within(dialog()).getByRole('button', { name: '按状态筛选' });
    fireEvent.click(filter());
    fireEvent.click(within(dialog()).getByRole('button', { name: '新增状态' }));
    fireEvent.change(within(dialog()).getByRole('textbox', { name: '状态名称' }), { target: { value: '等待评审' } });
    fireEvent.click(within(dialog()).getByRole('radio', { name: '紫色' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: '保存' }));
    expect(within(dialog()).getByRole('checkbox', { name: '等待评审' })).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole('button', { name: '编辑状态 等待评审' }));
    fireEvent.change(within(dialog()).getByRole('textbox', { name: '状态名称' }), { target: { value: '评审中' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: '保存' }));
    fireEvent.click(filter());

    const [alpha] = columns();
    fireEvent.click(within(alpha).getByRole('button', { name: '更改面板状态（未标记）' }));
    fireEvent.click(within(alpha).getByRole('button', { name: '评审中' }));
    const persisted = JSON.parse(localStorage.getItem('muster.schedulerOverviewStatuses.v1')!);
    expect(persisted.kinds.find((kind: { name?: string }) => kind.name === '评审中')?.id).toBe(persisted.assignments[ALPHA.id]);
    const oldDialog = dialog();
    fireEvent.click(within(oldDialog).getByRole('button', { name: '收起并排对话' }));
    await waitFor(() => expect(oldDialog.isConnected).toBe(false));
    fireEvent.click(trigger);
    expect(within(columns()[0]).getByRole('button', { name: '更改面板状态（评审中）' })).toBeTruthy();

    fireEvent.click(filter());
    fireEvent.click(within(dialog()).getByRole('button', { name: '编辑状态 评审中' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: '删除状态' }));
    expect(within(dialog()).queryByRole('checkbox', { name: '评审中' })).toBeNull();
    expect(within(columns()[0]).getByRole('button', { name: '更改面板状态（未标记）' })).toBeTruthy();
  });

  it('从停靠栈头展开全部工作区，退场中可反转，Esc 保持展开且按钮收起后归还焦点', async () => {
    const trigger = await renderWorkbench();
    const stack = trigger.closest('.agent-ws-stack')!;
    expect(trigger.nextElementSibling?.getAttribute('title')).toBe('新建工作区');
    fireEvent.click(stack.querySelector('.agent-ws-collapse-btn')!);
    expect(stack.classList.contains('is-collapsed')).toBe(true);
    fireEvent.click(trigger);
    const overview = screen.getByRole('dialog', { name: '工作区对话' });
    expect(columns().map(column => column.getAttribute('aria-label'))).toEqual(['Alpha', 'Beta']);
    expect(columns().every(column => column.matches('.mp-panel[data-mp-stage="in"]'))).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(overview.id);
    expect(currentApiMock().mockOf('chat.send')).not.toHaveBeenCalled();
    expect(currentApiMock().mockOf('workspaces.switch')).not.toHaveBeenCalled();

    const collapse = within(overview).getByRole('button', { name: '收起并排对话' });
    expect(document.activeElement).toBe(collapse);
    const betaEditor = editor(columns()[1]);
    fireEvent.click(collapse);
    expect(overview.getAttribute('data-mp-stage')).toBe('out');
    expect(betaEditor.closest('.mp-panel')?.getAttribute('data-mp-stage')).toBe('out');
    expect(overview.parentElement?.hasAttribute('inert')).toBe(true);
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: '工作区对话' })).toBe(overview);
    expect(editor(columns()[1])).toBe(betaEditor);

    expect(fireEvent.keyDown(collapse, { key: 'Escape' })).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog', { name: '工作区对话' })).toBe(overview);
    fireEvent.click(collapse);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(overview.isConnected).toBe(false));
    expect(document.activeElement).toBe(trigger);
  });

  it('等待磨砂到位才显示面板，面板退完才撤掉磨砂，反转时继续等待正确的一轮', async () => {
    const trigger = await renderWorkbench();
    const entrance = deferredTransition();
    const reentry = deferredTransition();
    let transition = entrance;
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
    Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true,
      value(this: Element) {
        return this.matches('.scheduler-overview-backdrop') ? [{ finished: transition.promise }] : [];
      }
    });
    vi.useFakeTimers();
    try {
      fireEvent.click(trigger);
      const root = document.querySelector('.scheduler-overview')!;
      const backdrop = root.querySelector('.scheduler-overview-backdrop')!;
      const card = root.querySelector('.scheduler-overview-card')!;
      expect(backdrop.getAttribute('data-mp-stage')).toBe('in');
      expect(card.getAttribute('data-mp-stage')).toBe('enter');
      expect(root.hasAttribute('inert')).toBe(true);
      await act(async () => entrance.resolve());
      await act(async () => { fireEvent.click(expandedOverview().button); });
      expect(root.querySelector('.scheduler-stage-thumbnail')?.getAttribute('data-mp-stage')).toBe('in');

      fireEvent.click(within(expandedOverview().dialog).getByRole('button', { name: '收起并排对话' }));
      expect(card.getAttribute('data-mp-stage')).toBe('out');
      expect(root.querySelector('.scheduler-stage-thumbnail')?.getAttribute('data-mp-stage')).toBe('out');
      expect(backdrop.getAttribute('data-mp-stage')).toBe('in');
      act(() => vi.advanceTimersByTime(MOTION.exitMs - 1));
      expect(backdrop.getAttribute('data-mp-stage')).toBe('in');
      act(() => vi.advanceTimersByTime(81));
      expect(backdrop.getAttribute('data-mp-stage')).toBe('out');

      transition = reentry;
      fireEvent.click(trigger);
      expect(backdrop.getAttribute('data-mp-stage')).toBe('in');
      expect(card.getAttribute('data-mp-stage')).toBe('enter');
      await act(async () => reentry.resolve());
      expect(card.getAttribute('data-mp-stage')).toBe('in');
      expect(card.isConnected).toBe(true);
    } finally {
      vi.useRealTimers();
      if (original) Object.defineProperty(Element.prototype, 'getAnimations', original);
      else Reflect.deleteProperty(Element.prototype, 'getAnimations');
    }
  });

  it('台前调度中 Esc 关闭确认框并保留视图，关闭当前窗口命令仍可收起', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const { dialog, button, panel } = expandedOverview();
    fireEvent.click(button);
    const alpha = panel('Alpha');
    const reset = within(alpha).getByRole('button', { name: '重置' });
    fireEvent.click(reset);
    const confirmation = screen.getByRole('dialog', { name: '重置调度会话？' });
    expect(fireEvent.keyDown(confirmation, { key: 'Escape' })).toBe(false);
    expect(confirmation.getAttribute('data-mp-stage')).toBe('out');
    expect(currentApiMock().mockOf('chat.clear')).not.toHaveBeenCalled();

    const input = editor(alpha);
    act(() => input.focus());
    expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('dialog', { name: '工作区对话' })).toBe(dialog);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    act(() => { expect(closeTopOverlay()).toBe(true); });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('仅点击空白处收起，面板内交互、拖出面板和取消手势保持展开', async () => {
    const trigger = await renderWorkbench();
    await act(async () => { fireEvent.click(trigger); });
    const overview = screen.getByRole('dialog', { name: '工作区对话' });
    const track = overview.querySelector('.scheduler-overview-track')!;
    const card = columns()[0];
    const pointer = { button: 0, isPrimary: true };

    fireEvent.pointerDown(card, pointer);
    fireEvent.pointerUp(card, pointer);
    fireEvent.click(card);
    fireEvent.pointerDown(card, pointer);
    fireEvent.pointerUp(track, pointer);
    fireEvent.click(track);
    fireEvent.pointerDown(track, pointer);
    fireEvent.pointerUp(card, pointer);
    fireEvent.click(track);
    fireEvent.pointerDown(track, pointer);
    fireEvent.pointerCancel(track);
    fireEvent.click(track);
    expect(overview.getAttribute('data-mp-stage')).toBe('in');

    fireEvent.pointerDown(track, pointer);
    fireEvent.pointerUp(track, pointer);
    fireEvent.click(track);
    expect(overview.getAttribute('data-mp-stage')).toBe('out');
    await waitFor(() => expect(overview.isConnected).toBe(false));
    expect(document.activeElement).toBe(trigger);
  });

  it('两列同时编辑、投递与接收，各动作使用对应工作区', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const [alpha, beta] = columns();
    const alphaEditor = editor(alpha);
    const betaEditor = editor(beta);
    type(alphaEditor, 'Alpha 草稿');
    type(betaEditor, 'Beta 草稿');

    fireEvent.click(screen.getByRole('button', { name: '插入选区' }));
    await waitFor(() => expect(getDraft(ALPHA.id)).toBe('Alpha 草稿\n划词内容'));
    expect(getDraft(BETA.id)).toBe('Beta 草稿');

    fireEvent.keyDown(betaEditor, { key: 'Enter' });
    fireEvent.keyDown(alphaEditor, { key: 'Enter' });
    const mock = currentApiMock();
    await waitFor(() => expect(mock.mockOf('chat.send').mock.calls).toEqual([
      ['Beta 草稿', BETA.id, undefined],
      ['Alpha 草稿\n划词内容', ALPHA.id, undefined]
    ]));
    expect(mock.mockOf('workspaces.switch')).not.toHaveBeenCalled();

    await act(async () => {
      for (const workspace of [ALPHA, BETA]) {
        const content = `${workspace.name} 的消息`;
        const message = { id: `${workspace.id}-reply`, role: 'assistant',
          content, parts: [{ kind: 'text', text: content }], createdAt: Date.now() };
        mock.emit('agent:message', { ...message, workspaceId: workspace.id });
        mock.emit('agent:done', { workspaceId: workspace.id, message });
      }
    });
    expect(await within(alpha).findByText('Alpha 的消息')).toBeTruthy();
    expect(await within(beta).findByText('Beta 的消息')).toBeTruthy();
    expect(within(alpha).queryByText('Beta 的消息')).toBeNull();
  });

  it('收起恢复先前单窗及其草稿，另一列草稿可从原工作区入口打开', async () => {
    const trigger = await renderWorkbench([ALPHA, BETA], true);
    const bubbles = document.querySelectorAll('.agent-notify-chat');
    fireEvent.click(bubbles[0]);
    const previousPanel = document.querySelector('.agent-float-panel')!;
    type(editor(previousPanel), '切换保留的草稿');

    fireEvent.click(trigger);
    expect(previousPanel.isConnected).toBe(false);
    expect(editor(columns()[0]).textContent).toBe('切换保留的草稿');
    type(editor(columns()[1]), '另一列草稿');
    expect(screen.queryByRole('button', { name: '打开单独对话' })).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog', { name: '工作区对话' })).getByRole('button', { name: '收起并排对话' }));

    const singlePanel = () => document.querySelector('.agent-float-anchor > .agent-float-panel');
    await waitFor(() => expect(singlePanel()).not.toBeNull());
    expect(editor(singlePanel()!).textContent).toBe('切换保留的草稿');

    fireEvent.click(bubbles[1]);
    await waitFor(() => expect(within(singlePanel() as HTMLElement).getByText('Beta')).toBeTruthy());
    expect(editor(singlePanel()!).textContent).toBe('另一列草稿');
  });

  it('独立调整一列的宽高，整理后两列恢复默认且保持编辑器实例', async () => {
    const trigger = await renderWorkbench();
    await act(async () => { fireEvent.click(trigger); });
    const overview = screen.getByRole('dialog', { name: '工作区对话' });
    const [alpha, beta] = columns();
    const alphaSlot = alpha.closest<HTMLElement>('[data-scheduler-workspace]')!;
    const betaSlot = beta.closest<HTMLElement>('[data-scheduler-workspace]')!;
    const alphaEditor = editor(alpha);
    // jsdom 不做布局，模拟读取当前生效的像素尺寸。真实拖拽与裁边由 Electron 验收。
    Object.defineProperties(alphaSlot, {
      offsetWidth: { get: () => parseFloat(alphaSlot.style.getPropertyValue('--scheduler-resize-w') ||
        alphaSlot.style.getPropertyValue('--scheduler-panel-w')) || 448 },
      offsetHeight: { get: () => parseFloat(alphaSlot.style.getPropertyValue('--scheduler-resize-h') ||
        alphaSlot.style.getPropertyValue('--scheduler-panel-h')) || 660 }
    });
    const handle = within(alpha).getByRole('button', { name: /调整 Alpha 面板大小/ });
    const arrange = within(overview).getByRole<HTMLButtonElement>('button', { name: '并排模式' });
    expect(arrange.textContent).toBe('');
    expect(arrange.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(arrange.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(alphaSlot.offsetWidth).toBeGreaterThan(448);
    expect(alphaSlot.offsetHeight).toBeLessThan(660);
    expect(betaSlot.style.getPropertyValue('--scheduler-panel-w')).toBe('');
    expect(betaSlot.style.getPropertyValue('--scheduler-panel-h')).toBe('');
    fireEvent.click(arrange);
    expect(alphaSlot.offsetWidth).toBe(448);
    expect(alphaSlot.offsetHeight).toBe(660);
    expect(editor(alpha)).toBe(alphaEditor);
    expect(arrange.getAttribute('aria-pressed')).toBe('true');
  });

  it('重新展开时按工作区恢复各自尺寸，只改过宽度的列仍使用默认高度', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    let overview = screen.getByRole('dialog', { name: '工作区对话' });
    const [alpha] = columns();
    const alphaSlot = alpha.closest<HTMLElement>('[data-scheduler-workspace]')!;
    Object.defineProperty(alphaSlot, 'offsetWidth', {
      get: () => parseFloat(alphaSlot.style.getPropertyValue('--scheduler-resize-w')) || 448
    });
    fireEvent.keyDown(within(alpha).getByRole('button', { name: /调整 Alpha 面板大小/ }), { key: 'ArrowRight' });
    fireEvent.click(within(overview).getByRole('button', { name: '收起并排对话' }));
    await waitFor(() => expect(overview.isConnected).toBe(false));

    fireEvent.click(trigger);
    overview = screen.getByRole('dialog', { name: '工作区对话' });
    const [reopenedAlpha, reopenedBeta] = columns().map(column => column.closest<HTMLElement>('[data-scheduler-workspace]')!);
    expect(reopenedAlpha.style.getPropertyValue('--scheduler-panel-w')).toBe('464px');
    expect(reopenedAlpha.style.getPropertyValue('--scheduler-panel-h')).toBe('');
    expect(reopenedBeta.style.getPropertyValue('--scheduler-panel-w')).toBe('');
    fireEvent.click(within(overview).getByRole('button', { name: '并排模式' }));
    expect(localStorage.getItem('muster.schedulerOverviewSizes.v1')).toBeNull();
  });

  it('每种模式独立记忆尺寸，换焦后的中央面板可调，再按当前模式只复位该模式', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const { button: stage, split, thumbnail, panel } = expandedOverview();
    const alpha = panel('Alpha');
    const beta = panel('Beta');
    const slotOf = (card: HTMLElement) => card.closest<HTMLElement>('[data-scheduler-workspace]')!;
    for (const card of [alpha, beta]) {
      const slot = slotOf(card);
      const size = (axis: 'w' | 'h') => parseFloat(slot.style.getPropertyValue(`--scheduler-resize-${axis}`)
        || slot.style.getPropertyValue(`--scheduler-panel-${axis}`));
      Object.defineProperties(slot, {
        offsetWidth: { get: () => size('w') || (slot.dataset.stagePanel === 'main' ? 700 : 448) },
        offsetHeight: { get: () => size('h') || 660 }
      });
    }
    const grip = (card: HTMLElement, name: string) => within(card).getByRole<HTMLButtonElement>('button', { name: `调整 ${name} 面板大小` });
    fireEvent.keyDown(grip(alpha, 'Alpha'), { key: 'ArrowRight' });
    fireEvent.click(stage);
    expect(slotOf(alpha).offsetWidth).toBe(700);
    expect(grip(alpha, 'Alpha').disabled).toBe(false);
    fireEvent.keyDown(grip(alpha, 'Alpha'), { key: 'ArrowLeft' });
    expect(slotOf(alpha).offsetWidth).toBe(684);
    fireEvent.click(thumbnail('Beta'));
    expect(grip(beta, 'Beta').disabled).toBe(false);
    fireEvent.keyDown(grip(beta, 'Beta'), { key: 'ArrowDown' });
    expect(slotOf(beta).offsetHeight).toBe(644);
    fireEvent.click(thumbnail('Alpha'));
    expect(slotOf(alpha).offsetWidth).toBe(684);

    fireEvent.click(split);
    expect(slotOf(alpha).offsetWidth).toBe(464);
    expect(slotOf(beta).offsetHeight).toBe(660);
    fireEvent.click(stage);
    expect(slotOf(alpha).offsetWidth).toBe(684);
    expect(slotOf(beta).style.getPropertyValue('--scheduler-panel-h')).toBe('644px');
    fireEvent.click(stage);
    expect(stage.getAttribute('aria-pressed')).toBe('true');
    expect(slotOf(alpha).offsetWidth).toBe(700);
    expect(slotOf(beta).style.getPropertyValue('--scheduler-panel-h')).toBe('');
    expect(localStorage.getItem('muster.schedulerOverviewStageSizes.v1')).toBeNull();
    fireEvent.click(split);
    expect(slotOf(alpha).offsetWidth).toBe(464);
    fireEvent.click(split);
    expect(split.getAttribute('aria-pressed')).toBe('true');
    expect(slotOf(alpha).offsetWidth).toBe(448);
  });

  it('仅有一个工作区时也能打开并排视图', async () => {
    const trigger = await renderWorkbench([ALPHA]);
    await act(async () => { fireEvent.click(trigger); });
    expect(columns()).toHaveLength(1);
  });

  it('在某列发起重置时只清空该列，并保留并排视图', async () => {
    const trigger = await renderWorkbench();
    await act(async () => { fireEvent.click(trigger); });
    const clear = currentApiMock().mockOf('chat.clear');
    fireEvent.click(within(columns()[1]).getByRole('button', { name: '重置' }));
    const confirmation = screen.getByRole('dialog', { name: '重置调度会话？' });
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole('button', { name: '确认重置' }));
    await waitFor(() => expect(clear).toHaveBeenCalledExactlyOnceWith(BETA.id));
    expect(columns()).toHaveLength(2);
  });

  it('从并排视图管理执行设备时只查询当前列的仓库', async () => {
    const trigger = await renderWorkbench();
    const mock = currentApiMock();
    mock.override('sshWorkspace.list', async () => ({ ok: true, profiles: [{
      id: 'studio', host: 'studio.example', username: 'dev', port: 22, webPort: 7950,
      automatic: true, auth: 'agent', state: 'connected', fingerprint: 'test', hasSavedLink: false
    }] }));
    mock.override('sshWorkspace.overview', async () => ({
      ok: true, overview: { workspace: 'Beta', receive: 0, devices: {} }
    }));
    fireEvent.click(trigger);
    const { panel } = expandedOverview();
    fireEvent.click(within(panel('Beta')).getByRole('button', { name: '执行设备' }));
    await screen.findByRole('dialog', { name: '执行设备' });
    await waitFor(() => expect(mock.mockOf('sshWorkspace.overview')).toHaveBeenCalledExactlyOnceWith(BETA.id));
    expect(mock.mockOf('sshWorkspace.change')).not.toHaveBeenCalled();
  });

  it('展开标头对齐单窗顺序，记忆和手机使用所选工作区', async () => {
    const trigger = await renderWorkbench();
    fireEvent.click(trigger);
    const { button: stage, dialog, panel, thumbnail } = expandedOverview();
    const beta = panel('Beta');
    const header = beta.querySelector('.agent-panel-title-row')!;
    const labels = (selector: string) => Array.from(header.querySelectorAll(`${selector} button`),
      button => button.getAttribute('aria-label'));
    expect(labels('.agent-panel-main-actions')).toEqual(['重置', '打开记忆子系统', '专家朋友']);
    expect(labels('.agent-panel-tools-right')).toEqual(['更改面板状态（未标记）', '执行设备', '打开手机应用']);
    expect(header.children[1].querySelector('.agent-panel-title')?.textContent).toBe('Beta');

    const mock = currentApiMock();
    fireEvent.click(within(beta).getByRole('button', { name: '打开记忆子系统' }));
    expect(await within(beta).findByRole('dialog', { name: '记忆子系统' })).toBeTruthy();
    expect(mock.mockOf('memoryCurator.state')).toHaveBeenCalledWith(BETA.id);
    expect(mock.mockOf('memoryCurator.state')).not.toHaveBeenCalledWith(ALPHA.id);
    fireEvent.click(within(beta).getByRole('button', { name: '打开手机应用' }));
    expect(await within(beta).findByRole('region', { name: 'Beta的手机' })).toBeTruthy();
    expect(mock.mockOf('agentApps.snapshot')).toHaveBeenCalledWith(BETA.id);
    expect(within(beta).queryByRole('dialog', { name: '记忆子系统' })).toBeNull();
    const alpha = panel('Alpha');
    fireEvent.click(within(alpha).getByRole('button', { name: '打开手机应用' }));
    expect(await within(alpha).findByRole('region', { name: 'Alpha的手机' })).toBeTruthy();
    expect(mock.mockOf('agentApps.snapshot')).toHaveBeenCalledWith(ALPHA.id);
    expect(within(beta).getByRole('region', { name: 'Beta的手机' })).toBeTruthy();
    const alphaMemory = within(alpha).getByRole('button', { name: '打开记忆子系统' });
    fireEvent.pointerDown(alphaMemory);
    fireEvent.click(alphaMemory);
    expect(await within(alpha).findByRole('dialog', { name: '记忆子系统' })).toBeTruthy();
    expect(within(alpha).queryByRole('region', { name: 'Alpha的手机' })).toBeNull();
    expect(within(beta).getByRole('region', { name: 'Beta的手机' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '工作区对话' })).toBe(dialog);

    act(() => within(beta).getByRole('button', { name: '收起手机应用' }).focus());
    fireEvent.click(stage);
    expect(panel('Beta')).toBe(beta);
    expect(within(panel('Beta')).getByRole('button', { name: '打开手机应用' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Beta的手机' })).toBeNull();
    fireEvent.click(thumbnail('Alpha'));
    expect(panel('Alpha')).toBeTruthy();
  });
});
