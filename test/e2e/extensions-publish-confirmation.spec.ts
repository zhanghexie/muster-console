import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from './fixtures/electron';

test.use({ isolatedSandbox: true });

test('全局扩展提交等桌面确认，取消后保留草稿', async ({ appCtx: { app, win } }, info) => {
  const sandbox = await app.evaluate(() => process.cwd());
  const workspace = await realpath(await mkdtemp(path.join(sandbox, 'publish-confirmation-')));
  const token = await win.evaluate(async (cwd) => {
    await window.api.config.update({ locale: 'zh-CN' });
    const { ok, activeWorkspaceId: workspaceId, message } = await window.api.workspaces.open(cwd);
    if (!ok || !workspaceId) throw new Error(message || '未能打开测试工作区');
    const worker = await window.api.sessions.create({ cwd, workspaceId, runtime: 'pi', force: true, name: '扩展发布回归' });
    if (!worker.statusToken) throw new Error('扩展创作会话缺少宿主工具凭据');
    return worker.statusToken;
  }, workspace);
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const discovery = path.join(userData, 'shell-api.json');
  await expect.poll(() => existsSync(discovery)).toBe(true);
  const { toolUrl } = JSON.parse(await readFile(discovery, 'utf8')) as { toolUrl: string };
  async function author<T>(action: string, params: Record<string, unknown>): Promise<T> {
    const response = await fetch(toolUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'host.extensions.run', arguments: { action, params } }), signal: AbortSignal.timeout(15_000)
    });
    const receipt = await response.json() as { ok: boolean; result?: T; error?: string };
    if (!response.ok || !receipt.ok || receipt.result === undefined) throw new Error(receipt.error || `${action}: ${response.status}`);
    return receipt.result;
  }

  const id = 'e2e-publish-confirmation';
  const { draftId } = await author<{ draftId: string }>('create', { id, scope: 'global' });
  const manifest = { id, name: '发布确认测试', scope: 'global', surface: { kind: 'sidebar', entry: 'panel.html' },
    domain: { entry: 'domain.mjs', queries: [], commands: [], events: [] }, permissions: [] };
  await author('write', { draftId, path: 'extension.json', text: JSON.stringify(manifest) });
  await author('write', { draftId, path: 'panel.html', text: '<p>Publish confirmation fixture</p>' });
  await author('write', { draftId, path: 'domain.mjs', text: 'export function createDomainRuntime() { return { getSnapshot: async () => ({ version: 1, state: {}, availableCommands: [], capturedAt: new Date().toISOString() }) }; }' });
  const installed = path.join(userData, 'extensions', 'global', id);

  let settled = false;
  const submission = author<{ status: string; fingerprint: string }>('submit', { draftId })
    .finally(() => { settled = true; });
  void submission.catch(() => {});
  const confirmation = win.getByRole('dialog', { name: '发布全局扩展', exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText(id);
  await expect(confirmation).toContainText(/package-extension:[a-f0-9]{64}/);
  const fingerprint = (await confirmation.innerText()).match(/package-extension:[a-f0-9]{64}/)?.[0];
  expect(settled).toBe(false);
  expect(existsSync(installed)).toBe(false);
  await win.screenshot({ path: info.outputPath('global-extension-confirmation.png'), animations: 'disabled' });
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  const refused = await submission;
  expect(refused.status).toBe('cancelled');
  expect(refused.fingerprint).toBe(fingerprint);
  await expect(confirmation).toBeHidden();
  expect(existsSync(installed)).toBe(false);
  expect(await author('list', { scope: 'global', id })).toMatchObject({ total: 0, global: [] });
  expect(await author('write', { draftId, path: 'panel.html', text: '<p>Edited after refusing publication</p>' }))
    .toMatchObject({ draftId, path: 'panel.html' });
});
