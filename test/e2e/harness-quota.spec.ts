import { expect, test } from './fixtures/electron';
import fs from 'node:fs';
import path from 'node:path';

test.use({ isolatedSandbox: true });

test('usage quota page lists installed Harnesses and refreshes one row through desktop IPC', async ({ appCtx }, info) => {
  const { win } = appCtx;
  const name = 'Harness Quota Fixture';
  const executable = info.outputPath(process.platform === 'win32' ? 'quota-fixture.cmd' : 'quota-fixture');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const registered = win.evaluate(manifest => window.api.runtimes.register(manifest), {
    id: 'harness-quota-fixture', label: name, terminal: { command: executable }
  });
  await win.getByTestId('confirm-mask').getByRole('button', { name: '确认执行', exact: true }).click();
  expect((await registered).ok).toBe(true);
  const backdrop = win.locator('[data-agent-backdrop-interactive="true"]');
  if (await backdrop.isVisible()) await backdrop.click({ position: { x: 12, y: 12 } });
  await expect(backdrop).toHaveCount(0);

  await win.locator('.utility-feature-item').filter({ hasText: '使用统计' }).click();
  await win.getByRole('tab', { name: '额度', exact: true }).click();
  const panel = win.getByRole('tabpanel', { name: '额度' });
  await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Muster Core', exact: true })).toBeVisible();
  await expect(panel.getByRole('meter')).toHaveCount(0);
  const firstTab = win.getByRole('tab', { name: '统计概览' });
  const tabStart = await firstTab.evaluate(tab => {
    const label = document.createRange();
    label.selectNodeContents(tab);
    return label.getBoundingClientRect().left;
  });
  const rowStart = await panel.getByRole('list', { name: 'Harness 额度状态' }).evaluate(list => list.getBoundingClientRect().left);
  expect(Math.abs(tabStart - rowStart)).toBeLessThan(1);

  const setEnabled = (enabled: boolean) => win.evaluate(enabled => window.api.runtimes.update({ id: 'harness-quota-fixture', enabled }), enabled);
  expect((await setEnabled(false)).ok).toBe(true);
  await expect(panel.getByRole('heading', { name, exact: true })).toHaveCount(0);
  expect((await setEnabled(true)).ok).toBe(true);
  await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();

  fs.unlinkSync(executable);
  await panel.getByRole('button', { name: `刷新 ${name} 额度`, exact: true }).press('Enter');
  await expect(panel.getByRole('heading', { name, exact: true })).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Muster Core', exact: true })).toBeVisible();
  await win.getByRole('tab', { name: '统计概览' }).click();
  await expect(win.getByRole('tabpanel', { name: '统计概览' })).toBeVisible();
});
