import { test, expect, type Page } from './fixtures/electron';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

test.use({ isolatedSandbox: true });

function recordOverviewFrames(page: Page) {
  return page.evaluateHandle(() => {
    const frames: Array<{ backdrop: number; underlay: number; foreground: number; overlap: boolean }> = [];
    const opacity = (element: Element) => Number(getComputedStyle(element).opacity);
    let raf: number;
    const sample = () => {
      const overview = document.querySelector('.scheduler-overview');
      const backdrop = overview?.querySelector('.scheduler-overview-backdrop');
      if (backdrop) {
        const underlay = getComputedStyle(document.body, '::before');
        const foreground = overview!.querySelectorAll(
          '.scheduler-overview-card, .scheduler-stage-thumbnail, .scheduler-overview-tools, .scheduler-overview-empty'
        );
        const columns = Array.from(overview!.querySelectorAll(
          '.scheduler-overview-track:not([data-stage-manager]) > .scheduler-overview-slot:not([hidden]) .scheduler-overview-card'
        ), card => card.getBoundingClientRect());
        frames.push({
          backdrop: opacity(backdrop),
          underlay: underlay.content === 'none' ? 1 : Number(underlay.opacity),
          foreground: Math.max(0, ...Array.from(foreground, opacity)),
          overlap: columns.some((column, index) => index > 0 && column.left < columns[index - 1].right)
        });
      }
      raf = requestAnimationFrame(sample);
    };
    sample();
    return { stop: () => { cancelAnimationFrame(raf); return frames; } };
  });
}

async function expectCenteredOverviewTools(page: Page): Promise<void> {
  const { center, buttons } = await page.locator('.scheduler-overview-sheet').evaluate(sheet => {
    const content = sheet.querySelector('.scheduler-overview-scroller')!.getBoundingClientRect();
    const railCenter = (content.right + sheet.getBoundingClientRect().right) / 2;
    const buttons = Array.from(sheet.querySelectorAll('.scheduler-overview-modes > button, .scheduler-overview-tools > button, .scheduler-status-filter-trigger'), button => {
      const bounds = button.getBoundingClientRect();
      return bounds.left + bounds.width / 2;
    });
    return { center: railCenter, buttons };
  });
  expect(buttons).toHaveLength(4);
  for (const button of buttons) expect(button).toBeCloseTo(center, 0);
}

test('布局模式独立保留宽高，磨砂与面板分阶段开合', async ({ appCtx }, info) => {
  const { win, app } = appCtx;
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setMinimumSize(640, 600);
    window.setSize(1200, 780);
  });
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  const stack = win.locator('.left-ws-slot .agent-ws-stack');
  const trigger = stack.locator('.agent-ws-overview-btn');
  const overview = win.locator('.scheduler-overview');
  const track = overview.locator('.scheduler-overview-track');
  const mode = overview.locator('.scheduler-overview-modes button');
  const split = mode.nth(0);
  const stage = mode.nth(1);
  const close = overview.locator('.scheduler-overview-tools > button');
  const visibleCards = overview.locator('.scheduler-overview-slot:not([hidden]) .scheduler-overview-card');
  const thumbnail = overview.locator('.scheduler-stage-thumbnail').first();
  const slot = (id: string) => track.locator(`[data-scheduler-workspace="${id}"]`);
  const main = track.locator('[data-stage-panel="main"]');
  const resizer = (id: string) => slot(id).locator('.scheduler-overview-resizer');
  const box = async (id: string) => (await slot(id).boundingBox())!;
  const checkSequence = async (recording: Awaited<ReturnType<typeof recordOverviewFrames>>, phase: string) => {
    const frames = await recording.evaluate(value => value.stop());
    await recording.dispose();
    expect(frames.some(frame => frame.foreground > 0.99), phase).toBe(true);
    expect(frames.some(frame => frame.backdrop > 0.05 && frame.backdrop < 0.95 && frame.foreground === 0), phase).toBe(true);
    expect(frames.filter(frame => frame.foreground > 0.01 && (frame.backdrop < 0.99 || frame.underlay < 0.99)), phase).toEqual([]);
    expect(frames.filter(frame => frame.overlap), phase).toEqual([]);
  };
  const openAndSample = async (phase: string) => {
    await stack.locator('.agent-ws-stack-label').hover();
    const recording = await recordOverviewFrames(win);
    await trigger.click();
    await expect(visibleCards.last()).toHaveCSS('opacity', '1');
    await checkSequence(recording, phase);
    // 核对浏览器实际应用的时长，避开机器负载对逐帧计时的干扰。
    const timing = await overview.evaluate(root => {
      const backdrop = getComputedStyle(root.querySelector('.scheduler-overview-backdrop')!);
      const cards = Array.from(root.querySelectorAll('.scheduler-overview-slot:not([hidden]) .scheduler-overview-card'),
        card => getComputedStyle(card));
      const seconds = (value: string) => parseFloat(value) / (value.endsWith('ms') ? 1000 : 1);
      return {
        cover: seconds(backdrop.transitionDuration),
        last: Math.max(...cards.map(card => seconds(card.transitionDuration) + seconds(card.transitionDelay))),
        micro: seconds(backdrop.getPropertyValue('--dur-micro')),
        panel: seconds(backdrop.getPropertyValue('--dur-panel'))
      };
    });
    expect(timing.cover, phase).toBeLessThanOrEqual(timing.micro);
    expect(timing.last, phase).toBeLessThan(timing.panel);
  };
  const closeAndSample = async (phase: string) => {
    const recording = await recordOverviewFrames(win);
    await close.click();
    await expect(overview).toHaveCount(0);
    await checkSequence(recording, phase);
  };

  await openAndSample('并排入场');
  await expectCenteredOverviewTools(win);
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expect(stage).toHaveAttribute('aria-pressed', 'false');
  const firstId = (await track.locator('[data-scheduler-workspace]').first().getAttribute('data-scheduler-workspace'))!;
  const splitDefault = (await box(firstId)).width;
  await resizer(firstId).press('ArrowRight');
  const splitWidth = (await box(firstId)).width;
  expect(splitWidth).toBeGreaterThan(splitDefault);

  await stage.click();
  await expect(split).toHaveAttribute('aria-pressed', 'false');
  await expect(stage).toHaveAttribute('aria-pressed', 'true');
  await expect(track).not.toHaveAttribute('data-stage-motion');
  await expect(main).toHaveAttribute('data-scheduler-workspace', firstId);
  const firstDefault = await box(firstId);
  const grip = (await resizer(firstId).boundingBox())!;
  const gripX = grip.x + grip.width / 2;
  const gripY = grip.y + grip.height / 2;
  await win.mouse.move(gripX, gripY);
  await win.mouse.down();
  await win.mouse.move(gripX - 90, gripY + 80, { steps: 6 });
  await expect(slot(firstId)).toHaveAttribute('data-resizing', '');
  await win.mouse.up();
  const firstSized = await box(firstId);
  expect(firstSized.width).toBeCloseTo(firstDefault.width - 90, 0);
  expect(firstSized.height).toBeCloseTo(firstDefault.height - 80, 0);
  expect(firstSized.y + firstSized.height).toBeCloseTo(firstDefault.y + firstDefault.height, 0);
  await win.screenshot({ path: info.outputPath('stage-dark-resized.png') });

  const secondId = await thumbnail.evaluate(element => element.closest<HTMLElement>('[data-scheduler-workspace]')!.dataset.schedulerWorkspace!);
  await thumbnail.click();
  await expect(main).toHaveAttribute('data-scheduler-workspace', secondId);
  await expect(track).not.toHaveAttribute('data-stage-motion');
  const secondDefault = (await box(secondId)).width;
  await resizer(secondId).press('ArrowLeft');
  const secondSized = (await box(secondId)).width;
  expect(secondSized).toBeLessThan(secondDefault);

  await split.click();
  await expect(track).not.toHaveAttribute('data-stage-motion');
  expect((await box(firstId)).width).toBeCloseTo(splitWidth, 0);
  await closeAndSample('并排退场');
  await openAndSample('并排再次入场');
  expect((await box(firstId)).width).toBeCloseTo(splitWidth, 0);
  await resizer(secondId).focus();
  await stage.click();
  await expect(main).toHaveAttribute('data-scheduler-workspace', secondId);
  await expect(track).not.toHaveAttribute('data-stage-motion');
  expect((await box(secondId)).width).toBeCloseTo(secondSized, 0);

  await closeAndSample('台前退场');
  await openAndSample('台前入场');
  await expect(stage).toHaveAttribute('aria-pressed', 'true');
  await stage.click();
  await expect(track).not.toHaveAttribute('data-stage-motion');
  await expect(stage).toHaveAttribute('aria-pressed', 'true');
  for (const id of [firstId, secondId]) {
    await expect(slot(id)).not.toHaveAttribute('style', /--scheduler-panel-[wh]/);
  }
  await split.click();
  await expect(track).not.toHaveAttribute('data-stage-motion');
  expect((await box(firstId)).width).toBeCloseTo(splitWidth, 0);
  await split.click();
  await expect(track).not.toHaveAttribute('data-arranging');
  expect((await box(firstId)).width).toBeCloseTo(splitDefault, 0);

  await stage.click();
  await expect(track).not.toHaveAttribute('data-stage-motion');
  const previews = overview.locator('.scheduler-stage-thumbnail');
  const previewViews = overview.locator('[data-stage-panel="thumbnail"] .scheduler-overview-panel-view');
  const previewIds = await previews.evaluateAll(elements => elements.map(element =>
    element.closest<HTMLElement>('[data-scheduler-workspace]')!.dataset.schedulerWorkspace!));
  const sampleReplies = [
    '已核对窄窗里的输入框、左侧预览和面板切换，长内容能正常换行，拖动面板以后也会保留原有草稿。',
    '上一轮的检查记录已完成，当前可以从工作区预览切换到完整会话，继续核对剩余的界面和操作。'
  ];
  await app.evaluate(({ BrowserWindow }, previews) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setSize(1840, 940);
    const createdAt = Date.now();
    for (const { workspaceId, content } of previews) {
      const message = { id: `stage-preview-${workspaceId}`, role: 'assistant', content,
        parts: [{ kind: 'text', text: content }], createdAt };
      window.webContents.send('agent:message', { ...message, workspaceId });
      window.webContents.send('agent:done', { workspaceId, message });
    }
  }, previewIds.map((workspaceId, index) => ({ workspaceId, content: sampleReplies[index] })));
  for (const [index, content] of sampleReplies.entries()) await expect(previewViews.nth(index).getByText(content)).toBeVisible();
  await expect(previewViews.first().locator('.chat-input-shell')).toBeVisible();
  const widePreview = (await previews.first().boundingBox())!;
  const wideMain = (await main.boundingBox())!;
  expect(widePreview.width).toBeCloseTo(336, 0);
  expect(wideMain.width).toBeLessThanOrEqual(1240);
  expect(wideMain.x - widePreview.x - widePreview.width).toBeGreaterThanOrEqual(24);
  expect(widePreview.y).toBeCloseTo(wideMain.y, 0);
  const badge = (await previews.first().locator('.scheduler-stage-thumbnail-icon').boundingBox())!;
  expect(badge.width).toBeCloseTo(28, 0);
  expect(badge.x).toBeCloseTo(widePreview.x, 0);
  const name = (await previews.first().locator('.scheduler-stage-thumbnail-name').boundingBox())!;
  expect(name.x).toBeGreaterThan(badge.x + badge.width);
  const scale = await previewViews.first().evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return { x: matrix.a, y: matrix.d };
  });
  expect(scale.x).toBeGreaterThan(0.25);
  expect(scale.x).toBeCloseTo(scale.y, 5);
  expect(await previews.first().evaluate(element => getComputedStyle(element, '::before').boxShadow)).not.toBe('none');
  await win.screenshot({ path: info.outputPath('stage-dark-wide.png') });

  const workspaceName = await win.evaluate(async id =>
    (await window.api.workspaces.list()).workspaces.find(workspace => workspace.id === id)!.name, previewIds[0]);
  await previews.first().click();
  await expect(main).toHaveAttribute('data-scheduler-workspace', previewIds[0]);
  await expect(track).not.toHaveAttribute('data-stage-motion');
  const mainHeader = main.locator('.agent-panel-title-row');
  await expect(mainHeader.locator('.agent-panel-main-actions button')).toHaveCount(3);
  await mainHeader.getByRole('button', { name: '打开记忆子系统' }).click();
  await expect(main.getByRole('dialog', { name: '记忆子系统' })).toBeVisible();
  await mainHeader.getByRole('button', { name: '打开手机应用' }).click();
  const phone = win.getByRole('region', { name: `${workspaceName}的手机` });
  await expect(phone).toBeVisible();
  await expect(main.getByRole('dialog', { name: '记忆子系统' })).toHaveCount(0);
  await mainHeader.getByRole('button', { name: '收起手机应用' }).click();
  await expect(win.locator('.agent-phone-panel')).toHaveCount(0);

  await win.evaluate(() => window.api.themes.activate('light'));
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
  await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) {
      await new Promise<void>(resolve => {
        window.once('unmaximize', () => resolve());
        window.unmaximize();
      });
    }
    window.setContentSize(780, 650);
  });
  await expect.poll(() => win.evaluate(() => innerWidth)).toBe(780);
  await expect(win.locator('html')).toHaveClass(/is-narrow/);
  const narrowPreview = (await previews.first().boundingBox())!;
  const narrowMain = (await main.boundingBox())!;
  expect(narrowPreview.width).toBeGreaterThan(130);
  expect(narrowMain.x - narrowPreview.x - narrowPreview.width).toBeGreaterThanOrEqual(16);
  await expect(main.locator('.scheduler-overview-resizer')).toBeVisible();
  await win.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await win.screenshot({ path: info.outputPath('stage-light-narrow.png') });
  await closeAndSample('台前窄窗退场');
});

test('并排列可同时打开不同工作区的手机，模型标签显示完整字高', async ({ appCtx }, info) => {
  const { win, app } = appCtx;
  await win.evaluate(() => window.api.themes.activate('dark'));
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setContentSize(1500, 860);
  });
  await expect.poll(() => win.evaluate(() => innerWidth)).toBe(1500);
  await win.emulateMedia({ reducedMotion: 'reduce' });
  const stack = win.locator('.left-ws-slot .agent-ws-stack');
  await stack.locator('.agent-ws-stack-label').hover();
  await stack.locator('.agent-ws-overview-btn').click();
  const overview = win.locator('.scheduler-overview');
  const split = overview.locator('.scheduler-overview-modes button').first();
  if (await split.getAttribute('aria-pressed') === 'false') await split.click();
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  const slots = overview.locator('.scheduler-overview-slot');
  const first = slots.nth(0);
  const second = slots.nth(1);
  const modelLabel = first.locator('.agent-composer-model-trigger .agent-model-text');
  await expect(modelLabel).toBeVisible();
  const workspaceId = (await first.getAttribute('data-scheduler-workspace'))!;
  await app.evaluate(({ BrowserWindow }, workspaceId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('agent:context', {
      workspaceId, modelId: 'glm-5.4', modelName: 'glm-5.4', tokens: null, contextWindow: null, percent: null
    });
  }, workspaceId);
  await expect(modelLabel).toHaveText('glm-5.4');
  const clipping = await modelLabel.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { top: box.top - text.top, bottom: text.bottom - box.bottom };
  });
  expect(clipping.bottom).toBeLessThan(0.5);
  expect(clipping.top).toBeLessThan(0.5);
  await first.locator('.chat-input-shell').screenshot({ path: info.outputPath('model-label.png') });

  const memory = (column: typeof first) => column.getByRole('dialog', { name: /记忆子系统|Memory subsystem/i });
  const phone = (column: typeof first) => column.locator('.agent-phone-panel.is-embedded');
  const openMemory = (column: typeof first) => column.getByRole('button', { name: /打开记忆子系统|Open memory subsystem/i }).click();
  const openPhone = (column: typeof first) => column.getByRole('button', { name: /打开手机应用|Open phone apps/i }).click();
  await openMemory(first);
  await expect(memory(first)).toBeVisible();
  await openPhone(second);
  await expect(memory(first)).toBeVisible();
  await openPhone(first);
  await expect(memory(first)).toHaveCount(0);
  for (const column of [first, second]) {
    await expect(phone(column).getByRole('heading', { name: '我的应用' })).toBeVisible();
    const frameBox = (await phone(column).locator('.ap-frame').boundingBox())!;
    const columnBox = (await column.boundingBox())!;
    expect(frameBox.width).toBeGreaterThan(300);
    expect(frameBox.x).toBeGreaterThan(columnBox.x);
    expect(frameBox.x + frameBox.width).toBeLessThan(columnBox.x + columnBox.width);
  }
  await win.screenshot({ path: info.outputPath('split-phones.png') });
  await phone(first).getByRole('button', { name: '待办', exact: true }).click();
  await expect(phone(first).getByRole('heading', { name: '待办', exact: true })).toBeVisible();
  await expect(phone(second).getByRole('heading', { name: '我的应用' })).toBeVisible();
  await openMemory(first);
  await expect(memory(first)).toBeVisible();
  await expect(phone(first)).toHaveCount(0);
  await expect(phone(second)).toBeVisible();
  await second.getByRole('button', { name: /收起手机应用|Close phone apps/i }).click();
  await expect(phone(second)).toHaveCount(0);
  await expect(memory(first)).toBeVisible();
  await overview.locator('.scheduler-overview-tools > button').click();
  await expect(overview).toHaveCount(0);
});

test('台前调度一屏显示 16 个工作区，满额时拒绝新增', async ({ appCtx }, info) => {
  const { win, app } = appCtx;
  const sandbox = await app.evaluate(() => process.cwd());
  const existing = await win.evaluate(async () => (await window.api.workspaces.list()).workspaces.length);
  for (let index = existing; index < 16; index++) {
    const name = `示例项目 ${String(index + 1).padStart(2, '0')}`;
    const workspace = path.join(sandbox, 'stage-grid-projects', `project-${index + 1}`);
    await mkdir(workspace, { recursive: true });
    const result = await win.evaluate(({ name, workspace }) => window.api.workspaces.open({ name, path: workspace }), { name, workspace });
    expect(result.ok, result.message).toBe(true);
  }
  const overflowProject = path.join(sandbox, 'stage-grid-projects', 'project-17');
  await mkdir(overflowProject);
  const message = '最多同时打开 16 个工作区，请先关闭一个工作区';
  const denied = await win.evaluate(project => window.api.workspaces.open(project), overflowProject);
  expect(denied).toMatchObject({ ok: false, message });
  expect(await win.evaluate(async () => (await window.api.workspaces.list()).workspaces.length)).toBe(16);

  const resize = async (width: number, height: number) => {
    await app.evaluate(async ({ BrowserWindow }, { width, height }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isMaximized()) {
        await new Promise<void>(resolve => {
          window.once('unmaximize', () => resolve());
          window.unmaximize();
        });
      }
      window.setMinimumSize(640, 600);
      window.setContentSize(width, height);
    }, { width, height });
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(width);
  };
  const scroller = win.locator('.scheduler-overview-scroller');
  const previews = scroller.locator('.scheduler-stage-thumbnail');
  const main = scroller.locator('[data-stage-panel="main"]');
  const measure = () => scroller.evaluate(element => {
    const viewport = element.getBoundingClientRect();
    const cards = Array.from(element.querySelectorAll('.scheduler-stage-thumbnail'), card => card.getBoundingClientRect());
    return {
      columns: new Set(cards.map(card => Math.round(card.x))).size,
      visible: cards.filter(card => card.top >= viewport.top && card.bottom <= viewport.bottom).length,
      overflows: element.scrollHeight > element.clientHeight + 1
    };
  });

  await win.emulateMedia({ reducedMotion: 'reduce' });
  await resize(1440, 900);
  const stack = win.locator('.left-ws-slot .agent-ws-stack');
  await stack.locator('.agent-ws-stack-label').hover();
  await stack.locator('.agent-ws-overview-btn').click();
  const stage = win.locator('.scheduler-overview-modes button').nth(1);
  if (await stage.getAttribute('aria-pressed') === 'false') await stage.click();
  await expect(previews).toHaveCount(15);
  await expect.poll(measure).toEqual({ columns: 3, visible: 15, overflows: false });
  expect((await main.boundingBox())!.width).toBeGreaterThan(800);
  await win.mouse.move(2, 2);
  await win.screenshot({ path: info.outputPath('stage-16-dark.png') });

  await resize(1366, 768);
  await expect.poll(measure).toEqual({ columns: 3, visible: 15, overflows: false });

  await win.evaluate(() => window.api.themes.activate('light'));
  await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
  await resize(780, 650);
  await expect.poll(measure).toMatchObject({ columns: 2, overflows: true });
  expect((await measure()).visible).toBeGreaterThan(1);
  await expect(previews).toHaveCount(15);
  await expectCenteredOverviewTools(win);
  await win.screenshot({ path: info.outputPath('stage-16-light-narrow.png') });

  const last = previews.last();
  const workspaceId = await last.evaluate(element => element.closest<HTMLElement>('[data-scheduler-workspace]')!.dataset.schedulerWorkspace!);
  const mainTop = (await main.boundingBox())!.y;
  await last.scrollIntoViewIfNeeded();
  expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect((await main.boundingBox())!.y).toBeCloseTo(mainTop, 0);
  await last.click();
  await expect(main).toHaveAttribute('data-scheduler-workspace', workspaceId);

  await win.locator('.scheduler-overview-tools > button').click();
  await expect(scroller).toHaveCount(0);
  await resize(1440, 900);
  await stack.locator('.agent-ws-stack-label').hover();
  const add = stack.getByRole('button', { name: '新建工作区' });
  await expect(add).toHaveAttribute('aria-disabled', 'true');
  await add.press('Enter');
  await expect(win.locator('.app-tip-region')).toContainText(message);
  await expect(win.getByRole('dialog', { name: '新建工作区' })).toHaveCount(0);
});
