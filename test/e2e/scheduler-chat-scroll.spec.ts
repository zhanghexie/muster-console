import { _electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { encodeWorkerModelMention } from '../../src/shared/workerModelMention';

test('调度单窗通过真实 Electron 打开尾部并恢复滚轮阅读位置', async ({}, info) => {
  const workspaceId = 'scheduler-scroll';
  const targetRef = `wr1.${'a'.repeat(32)}`;
  const modelLabel = 'Muster Core · GUI · 审阅模型';
  const routedPrompt = `请使用 ${encodeWorkerModelMention({ targetRef, label: modelLabel })} 审阅改动。`;
  const project = path.resolve(__dirname, '../..');
  const workspace = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: '调度滚动验收', path: workspace }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `scheduler-scroll-${process.pid}` } as Record<string, string>;
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_NO_SANDBOX', 'MUSTER_WEB_PORT']) delete env[key];
  const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env });
  try {
    const page = await app.firstWindow();
    await page.locator('.app-shell').waitFor();
    const open = page.locator('.agent-ws-stack-item.is-active .agent-notify-chat');
    const panel = page.locator('.agent-float-anchor > .agent-float-panel');
    const list = panel.locator('.chat-list');
    await open.click();
    await expect(list).toBeVisible();
    // Controlled history over the same main→preload event used by the scheduler.
    await app.evaluate(({ BrowserWindow }, { workspaceId, routedPrompt }) => {
      const messages = Array.from({ length: 120 }, (_, i) => ({
        id: `scheduler-scroll-${i}`, role: i % 2 === 0 ? 'user' : 'assistant', createdAt: Date.now() - (120 - i) * 1000,
        content: i === 118 ? routedPrompt : i % 2 === 0 ? `问题 ${i}` : `## 回复 ${i}\n\n` + Array.from({ length: 7 }, (_, j) =>
          `第 ${j + 1} 段，验证调度会话的历史显示和真实滚轮滚动。`).join('\n\n')
      }));
      BrowserWindow.getAllWindows()[0].webContents.send('agent:history', {
        workspaceId, messages, before: 480, total: 600, hasEarlier: true
      });
    }, { workspaceId, routedPrompt });
    await expect(list.locator('[data-mid="scheduler-scroll-119"]')).toBeVisible();
    const bottomGap = () => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(bottomGap).toBeLessThan(2);
    await list.hover();
    for (let i = 0; i < 16; i += 1) {
      await page.mouse.wheel(0, -90);
      await page.waitForTimeout(35);
    }
    await expect.poll(bottomGap).toBeGreaterThan(60);
    // Let the native wheel settle, then let the reading-position observer store
    // the visible anchor. Closing during input exercises the absolute fallback.
    await page.waitForTimeout(550);

    const readingPosition = () => list.evaluate(el => {
      const viewport = el.getBoundingClientRect();
      const x = viewport.left + viewport.width / 2;
      for (const inset of [8, 24, 48]) {
        const row = document.elementFromPoint(x, viewport.top + inset)?.closest<HTMLElement>('[data-mid]');
        if (row && el.contains(row)) return { id: row.dataset.mid, offset: row.getBoundingClientRect().top - viewport.top };
      }
      return null;
    });
    const before = await readingPosition();
    expect(before?.id).toBeTruthy();
    await panel.getByRole('button', { name: '收起', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await open.click();
    await expect(list).toBeVisible();
    await expect.poll(async () => {
      const restored = await readingPosition();
      return restored && before ? { id: restored.id, offset: Math.round(restored.offset) } : null;
    }).toEqual({ id: before?.id, offset: Math.round(before?.offset ?? 0) });
    await page.waitForTimeout(350);
    const settled = await readingPosition();
    expect(settled?.id).toBe(before?.id);
    expect(Math.abs((settled?.offset ?? Infinity) - (before?.offset ?? 0))).toBeLessThan(2);
    await panel.screenshot({ path: info.outputPath('scheduler-restored-history.png') });
    await panel.getByRole('button', { name: '滚动到底部' }).click();
    await expect.poll(bottomGap).toBeLessThan(2);

    // An active turn also hides this button on surfaces that support forking.
    expect(await page.evaluate(id => window.api.chat.state(id), workspaceId)).toMatchObject({ busy: false });
    for (const id of ['scheduler-scroll-118', 'scheduler-scroll-119']) {
      const row = list.locator(`[data-mid="${id}"]`);
      const copy = row.getByRole('button', { name: '复制内容', exact: true });
      await copy.focus();
      await expect(copy).toBeFocused();
      await expect(row.locator('.chat-hoverbar')).toHaveCSS('opacity', '1');
      await expect(row.getByRole('button', { name: '分叉会话', exact: true, includeHidden: true })).toHaveCount(0);
    }
    await panel.screenshot({ path: info.outputPath('scheduler-no-message-fork.png') });

    const routedMessage = list.locator('[data-mid="scheduler-scroll-118"]');
    await expect(routedMessage.getByText(`请使用 @${modelLabel} 审阅改动。`, { exact: true })).toBeVisible();
    await expect(routedMessage.locator('details, summary')).toHaveCount(0);
    await expect(routedMessage).not.toContainText(targetRef);
    await routedMessage.screenshot({ path: info.outputPath('scheduler-model-reference.png') });
  } finally {
    await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
    await app.close();
  }
});
