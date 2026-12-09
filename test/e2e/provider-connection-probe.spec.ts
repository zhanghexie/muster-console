import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { test, expect } from './fixtures/electron';

test.use({ isolatedSandbox: true, isolateUserHome: true });

for (const [themeId, width] of [['dark', 1200], ['light', 1100]] as const) {
  test(`connection probes use the draft and preserve upstream errors (${themeId})`, async ({ appCtx }, info) => {
    const fixtureToken = randomUUID();
    const allowedModel = 'fixture-available';
    const deniedModel = 'fixture-denied';
    const errorBody = JSON.stringify({
      error: { message: 'The model does not exist or you do not have access to it.', type: 'invalid_request_error', code: 'model_not_found' }
    }, null, 2);
    const unsupportedCap = JSON.stringify({
      error: { message: 'Use max_completion_tokens instead.', code: 'unsupported_parameter', param: 'max_tokens' }
    });
    const rejectedRetry = JSON.stringify({ error: { message: 'The changed parameter was also rejected.', code: 'invalid_value' } });
    let rejectRetry = false;
    const requests: Array<{
      method?: string; url?: string; model?: string; authenticated: boolean; cap?: number; hasLegacyCap?: true;
    }> = [];
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const payload = body ? JSON.parse(body) as { model?: string; max_completion_tokens?: number; max_tokens?: number } : {};
      const { model, max_completion_tokens: cap } = payload;
      const authenticated = req.headers.authorization === `Bearer ${fixtureToken}`;
      requests.push({ method: req.method, url: req.url, model, authenticated, cap, hasLegacyCap: 'max_tokens' in payload ? true : undefined });
      res.setHeader('Content-Type', 'application/json');
      if (!authenticated) { res.writeHead(401).end(); return; }
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: allowedModel }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && model === allowedModel) {
        if (cap === undefined) { res.writeHead(400).end(unsupportedCap); return; }
        if (rejectRetry) { res.writeHead(400).end(rejectedRetry); return; }
        res.end('{}');
        return;
      }
      res.writeHead(404).end(errorBody);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
    try {
      const { app, win } = appCtx;
      await win.evaluate(async ({ baseUrl, themeId }) => {
        await window.api.config.update({
          locale: 'zh-CN', themeId,
          llm: { activeProviderId: 'probe-fixture', activeModelId: '', providers: [
            { id: 'probe-fixture', name: 'Probe fixture', baseUrl, apiKey: '', models: [] }
          ] }
        });
      }, { baseUrl, themeId });
      await win.reload();
      await expect(win.locator('html')).toHaveAttribute('data-theme', themeId);
      const browserWindow = await app.browserWindow(win);
      const contentWidth = await browserWindow.evaluate((window, width) => {
        const actual = Math.max(width, window.getMinimumSize()[0]);
        window.setContentSize(actual, 880);
        return actual;
      }, width);
      await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(contentWidth);
      await win.getByRole('button', { name: '设置', exact: true }).first().click();
      await win.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name: '模型与输入', exact: true }).click();
      const provider = win.getByRole('region', { name: 'Probe fixture' });
      await provider.locator('[data-settings-item="agent-api-key"] input').fill(fixtureToken);
      const probe = provider.getByRole('button', { name: '测试连通性', exact: true });

      await probe.click();
      await expect(provider.getByRole('status')).toContainText('模型列表可访问');
      expect(requests).toEqual([{ method: 'GET', url: '/v1/models', authenticated: true }]);

      for (const model of [allowedModel, deniedModel]) {
        await provider.getByRole('button', { name: '＋ 添加模型', exact: true }).click();
        const editor = win.locator('.llm-model-dialog');
        await editor.getByPlaceholder('例如: mimo-v2.5-pro / gpt-4o').fill(model);
        await editor.getByRole('button', { name: '保存', exact: true }).click();
        await expect(editor).toBeHidden();
      }
      const modelRow = (id: string) => provider.locator('.llm-model-row-item').filter({ hasText: id });
      await modelRow(deniedModel).getByTitle('设为此供应商默认模型').click();
      await probe.click();
      const tip = win.locator('.app-tip.is-error').filter({ hasText: 'model_not_found' });
      await expect(tip).toContainText('供应商不接受该模型。请在模型列表选择或添加可用模型后重试。');
      await expect(tip).toContainText(`HTTP 404: ${errorBody}`);
      expect(requests.at(-1)).toEqual({ method: 'POST', url: '/v1/chat/completions', model: deniedModel, authenticated: true });
      await win.screenshot({ path: info.outputPath(`model-not-found-${themeId}.png`), animations: 'disabled' });

      await modelRow(allowedModel).getByTitle('设为此供应商默认模型').click();
      await probe.click();
      await expect(provider.getByRole('status')).toContainText('连通测试成功');
      await expect(tip).toBeHidden();
      const allowedRequest = { method: 'POST', url: '/v1/chat/completions', model: allowedModel, authenticated: true };
      expect(requests.slice(2)).toEqual([allowedRequest, { ...allowedRequest, cap: 1 }]);

      rejectRetry = true;
      await probe.click();
      const failed = win.locator('.app-tip.is-error').filter({ hasText: 'The changed parameter was also rejected.' });
      await expect(failed).toContainText(`HTTP 400: ${unsupportedCap}`);
      await expect(failed).toContainText(`HTTP 400: ${rejectedRetry}`);
      await expect(failed).toContainText('请核对供应商地址及模型支持的 API 格式后重试。');
      expect(requests.slice(4)).toEqual([allowedRequest, { ...allowedRequest, cap: 1 }]);
      await win.screenshot({ path: info.outputPath(`token-limit-${themeId}.png`), animations: 'disabled' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}
