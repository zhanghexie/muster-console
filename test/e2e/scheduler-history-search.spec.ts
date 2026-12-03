import { test, expect, _electron } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { loadSchedulerHistoryRange, SchedulerSessionAdapter } from '../../src/main/runtimeKernel/schedulerSession';
import type { ChatMessage } from '../../src/shared/types';

test('调度 Ctrl+F 找回热会话的未加载正文，隐藏消息不占跳转位置', async ({}, info) => {
  const project = path.resolve(__dirname, '../..');
  const ws = 'scheduler-find';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', activeWorkspaceId: ws, workspaces: [{ id: ws, name: '查找验收', path: root }],
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  const query = '长历史检索样本';
  const display: ChatMessage[] = Array.from({ length: 1500 }, (_, i) => ({
    id: 'find-' + i, role: 'user', createdAt: Date.now() - 1500 + i,
    content: i === 10 || i === 241 ? query : '普通消息 ' + i,
    ...(i % 10 === 0 ? { host: true } : {}),
    ...(i === 242 ? { queued: true, content: '待发旧正文' } : {})
  }));
  new SchedulerSessionAdapter(userData, ws, { display, api: [] }).close();
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: `scheduler-find-${process.pid}` } as Record<string, string>;
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  const app = await _electron.launch({ executablePath: require('electron'), args: [project, '--disable-gpu'], cwd: info.outputDir, env });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const search = (text = query) => win.evaluate(({ ws, text }) => window.api.chat.search(ws, text, ws, crypto.randomUUID()), { ws, text });
    const cold = await search();
    expect(cold.hits).toMatchObject([{ messageId: 'find-241', messageIndex: 216 }]);
    // Materialize the execution bucket without submitting a model turn.
    expect(await win.evaluate(ws => window.api.chat.recallAborted('absent', ws), ws)).toMatchObject({ ok: false });
    expect(await search()).toEqual(cold);
    await win.locator('.agent-ws-stack-item.is-active .agent-notify-chat').click();
    const panel = win.locator('.agent-float-anchor > .agent-float-panel');
    const row = panel.locator('[data-mid="find-241"]');
    await panel.locator('[data-mid="find-1499"]').click();
    await expect(row).toHaveCount(0);
    await win.keyboard.press('Control+f');
    const input = panel.getByRole('searchbox');
    await input.fill(query);
    await expect(row.locator('mark.chat-find-hit')).toHaveText(query);
    await expect(row).toBeInViewport();
    await input.press('Escape');
    await expect(input).toHaveCount(0);
    expect(await win.evaluate(ws => window.api.chat.editQueued('find-242', '待发新正文', ws), ws)).toBe(true);
    expect((await search('待发新正文')).hits).toMatchObject([{ messageId: 'find-242', messageIndex: 217 }]);
    expect((await search('待发旧正文')).hits).toHaveLength(0);
  } finally {
    await app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 0); }).catch(() => {});
    await app.close();
  }
  expect(loadSchedulerHistoryRange(userData, ws, undefined, 1, 'find-242').messages).toMatchObject([{
    id: 'find-242', queued: true, content: '待发新正文', parts: [{ kind: 'text', text: '待发新正文' }]
  }]);
});
