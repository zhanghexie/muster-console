/** 连接探针使用真实 fetch 请求本地 HTTP 服务，覆盖协议 URL、认证与最小载荷。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-connection-'));
const compile = createSharedCompiler(root, tmp);
const { testLlmConnection } = await import(pathToFileURL(compile('main/agent/openaiClient.ts')).href);
const { llmHost } = await import(pathToFileURL(compile('main/capabilities/hosts/llm.ts')).href);
const connectionHint = /请先在模型列表中选择或添加一个可用模型/;
const modelError = JSON.stringify({
  error: { message: 'The requested model does not exist or you do not have access to it.', type: 'invalid_request_error', code: 'model_not_found' }
}, null, 2);
const unsupportedLimit = JSON.stringify({
  error: { message: 'Use max_completion_tokens instead.', code: 'unsupported_parameter', param: 'max_tokens' }
});
const rejectedRetry = JSON.stringify({
  error: { message: 'The changed parameter was also rejected.', code: 'unsupported_parameter', param: 'max_tokens' }
});
const requests = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const payload = body ? JSON.parse(body) : undefined;
    requests.push({ url: req.url, method: req.method, headers: req.headers, body: payload });
    if (req.url.startsWith('/relay/v1beta/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload
        ? { usageMetadata: { thoughtsTokenCount: 63, candidatesTokenCount: 15 } }
        : { models: [{ name: 'models/gemini-helium' }] }));
      return;
    }
    if (req.url === '/error/v1/messages') {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('Invalid API key');
      return;
    }
    if (req.url === '/redirect/v1/chat/completions') {
      res.writeHead(307, { Location: '/unexpected/v1/chat/completions' });
      res.end();
      return;
    }
    if (req.url === '/no-list/v1/models') {
      res.writeHead(405).end('model listing unavailable');
      return;
    }
    if (req.url === '/echo/v1/chat/completions') {
      res.writeHead(401).end(`Invalid key ${req.headers['api-key']}`);
      return;
    }
    if (req.url.startsWith('/token-cap-')) {
      const modernLimit = payload?.max_completion_tokens;
      if (req.url.startsWith('/token-cap-unrelated/')) {
        res.writeHead(400).end(JSON.stringify({ error: { code: 'unsupported_parameter', param: 'temperature' } }));
        return;
      }
      if (modernLimit === undefined) { res.writeHead(400).end(unsupportedLimit); return; }
      if (req.url.startsWith('/token-cap-failure/')) { res.writeHead(400).end(rejectedRetry); return; }
    }
    if (req.url.endsWith('/models')) {
      const data = req.url === '/empty/v1/models' ? [] : [{ id: 'fixture-chat' }];
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
      return;
    }
    if (payload?.model === 'denied-model' || !payload?.model || /^(default|undefined|gpt-4o)$/.test(payload.model)) {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(modelError);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
});

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const probe = basePath => testLlmConnection({ baseUrl: origin + basePath, apiKey: 'fixture', model: 'fixture-chat' });
  const log = console.info;
  const retryLogs = [];
  console.info = (...args) => retryLogs.push(args.join(' '));
  try {
    let start = requests.length;
    const recovered = await probe('/token-cap-success');
    assert.equal(recovered.ok, true, 'a gateway rejecting max_tokens must be retried with the current field');
    assert.deepEqual(requests.slice(start).map(({ body }) => body), [
      { model: 'fixture-chat', messages: [{ role: 'user', content: 'hi' }] },
      { model: 'fixture-chat', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1 }
    ]);

    start = requests.length;
    const rejected = await probe('/token-cap-failure');
    assert.equal(rejected.ok, false);
    assert.equal(requests.length - start, 2, 'even an identical rejection cannot start a third request');
    assert.equal(rejected.error, `HTTP 400: ${unsupportedLimit}\nHTTP 400: ${rejectedRetry}`);
    assert.match(rejected.hint ?? '', /请核对.*API 格式/);

    start = requests.length;
    assert.equal((await probe('/token-cap-unrelated')).ok, false);
    assert.equal(requests.length - start, 1);
    assert.equal(retryLogs.length, 2);
    assert.ok(retryLogs.every(line => /unsupported_parameter.*max_tokens.*max_completion_tokens/.test(line)));
  } finally {
    console.info = log;
  }

  for (const trailing of ['', '///', '/v1', '/v1/']) {
    const result = await testLlmConnection({
      api: 'anthropic-messages',
      baseUrl: ` ${origin}/anthropic${trailing} `,
      apiKey: ' fixture-anthropic-key ',
      model: ' mimo-v2-pro '
    });
    assert.equal(result.ok, true);
    assert.equal(typeof result.durationMs, 'number');
    const request = requests.at(-1);
    assert.equal(request.url, '/anthropic/v1/messages', 'Anthropic 使用 SDK 对齐的 /v1/messages 路径');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.equal(request.headers['x-api-key'], 'fixture-anthropic-key');
    assert.equal(request.headers['anthropic-version'], '2023-06-01');
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers['api-key'], undefined);
    assert.deepEqual(request.body, {
      model: 'mimo-v2-pro', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }]
    });
  }

  for (const api of [undefined, 'openai-completions', 'openai-responses']) {
    const result = await testLlmConnection({ baseUrl: `${origin}/v1/`, apiKey: 'fixture-openai-key', api, model: ' fixture-chat ' });
    assert.equal(result.ok, true);
    const request = requests.at(-1);
    assert.equal(request.url, api === 'openai-responses' ? '/v1/responses' : '/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer fixture-openai-key');
    assert.equal(request.headers['api-key'], 'fixture-openai-key');
    assert.equal(request.headers['x-api-key'], undefined);
    assert.deepEqual(request.body, api === 'openai-responses'
      ? { model: 'fixture-chat', input: 'hi', max_output_tokens: 16 }
      : { model: 'fixture-chat', messages: [{ role: 'user', content: 'hi' }] });
  }

  for (const api of [undefined, 'openai-responses']) {
    for (const model of [undefined, '', '  ', ' default ', ' undefined ']) {
      const count = requests.length;
      const result = await testLlmConnection({ baseUrl: `${origin}/gateway`, apiKey: 'fixture-openai-key', api, model });
      const request = requests.at(-1);
      assert.equal(request.method, 'GET', `缺少可用模型时改用列表探测（原请求 model=${JSON.stringify(request.body?.model)}）`);
      assert.equal(request.url, '/gateway/v1/models');
      assert.equal(request.body, undefined, 'GET 不携带 model 或其他请求体');
      assert.equal(request.headers.authorization, 'Bearer fixture-openai-key');
      assert.equal(requests.length, count + 1);
      assert.equal(result.ok, true);
      assert.equal(result.modelList, true);
    }
  }

  const invalidModel = await testLlmConnection({
    baseUrl: origin, apiKey: 'fixture-openai-key', model: 'denied-model'
  });
  assert.equal(invalidModel.ok, false);
  assert.equal(requests.at(-1).body.model, 'denied-model');
  assert.equal(invalidModel.error, `HTTP 404: ${modelError}`, '保留 HTTP 状态和服务商 JSON');
  assert.match(invalidModel.hint ?? '', /请在模型列表选择或添加可用模型后重试/);

  const listMissing = await testLlmConnection({ baseUrl: `${origin}/no-list`, apiKey: 'fixture-openai-key' });
  assert.equal(listMissing.ok, false);
  assert.equal(listMissing.error, 'HTTP 405: model listing unavailable');
  assert.match(listMissing.hint ?? '', connectionHint);
  const listEmpty = await testLlmConnection({ baseUrl: `${origin}/empty`, apiKey: 'fixture-openai-key' });
  assert.equal(listEmpty.ok, false);
  assert.match(listEmpty.hint ?? '', connectionHint);
  const echoed = await testLlmConnection({
    baseUrl: `${origin}/echo`, apiKey: 'fixture-echo-token', model: 'fixture-chat'
  });
  assert.equal(echoed.error, 'HTTP 401: Invalid key ••••');
  let count = requests.length;
  const noModel = await testLlmConnection({ baseUrl: origin, apiKey: 'fixture-anthropic-key', api: 'anthropic-messages' });
  assert.equal(noModel.ok, false);
  assert.match(noModel.error ?? '', connectionHint);
  assert.equal(requests.length, count, '没有可用的列表探测时在本地报错');

  const rejected = await testLlmConnection({
    api: 'anthropic-messages', baseUrl: `${origin}/error`, apiKey: 'bad-key', model: 'mimo-v2-pro'
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'HTTP 401: Invalid API key', '保留服务商真实错误');
  count = requests.length;
  const redirected = await testLlmConnection({ baseUrl: `${origin}/redirect`, apiKey: 'fixture-redirect-key', model: 'fixture-chat' });
  assert.equal(redirected.ok, false);
  assert.match(redirected.error ?? '', /^HTTP 307:/);
  assert.equal(requests.length, count + 1, '每次探活只发送一个请求，重定向不转发 Key');

  const localConfig = { llm: {
    activeProviderId: 'other', activeModelId: 'other-model',
    providers: [
      { id: 'other', baseUrl: origin, apiKey: 'fixture-openai-key', models: [{ id: 'other-model' }] },
      { id: 'checked', baseUrl: origin, apiKey: 'fixture-openai-key', models: [{ id: 'default' }, { id: 'fixture-chat' }] }
    ]
  } };
  const context = { config: { get: () => localConfig, update: patch => Object.assign(localConfig, patch) } };
  const protectedContext = { config: { ...context.config, modelKeysProtected: true } };
  count = requests.length;
  await assert.rejects(llmHost['llm.testConnection'](protectedContext, {
    providerId: 'checked', baseUrl: origin + '/other'
  }), /服务商地址已更改/);
  assert.equal(requests.length, count, '不允许用受保护凭据探测其他地址');
  await llmHost['llm.testConnection'](context, { providerId: 'checked' });
  assert.equal(requests.at(-1).body.model, 'fixture-chat', '探针使用这家供应商的模型，即使另一家是全局默认');
  const added = llmHost['llm.upsertProvider'](context, { id: 'draft', baseUrl: origin });
  assert.equal(added.provider.api, 'openai-responses');
  assert.equal(llmHost['llm.upsertProvider'](context, { id: 'checked', name: 'Renamed' }).provider.api, 'openai-completions');
  assert.deepEqual(added.provider.models, [], '未设置模型不生成占位配置');
  await llmHost['llm.testConnection'](context, { providerId: 'draft' });
  assert.equal(requests.at(-1).url, '/v1/models');
  count = requests.length;
  await assert.rejects(async () => llmHost['llm.testConnection'](context, {
    providerId: 'draft', model: 'default', thinkingProbe: { effort: 'low' }
  }), connectionHint);
  assert.equal(requests.length, count, '思考探针必须有真实模型');
  const thinking = await llmHost['llm.testConnection'](context, {
    baseUrl: `${origin}/token-cap-success/v1`, apiKey: 'fixture', model: 'fixture-chat', thinkingProbe: { effort: 'low' }
  });
  assert.equal(thinking.ok, true);
  assert.deepEqual(requests.slice(count).map(({ body }) => [
    body.max_tokens, body.max_completion_tokens, body.reasoning_effort
  ]), [[1024, undefined, 'low'], [undefined, 1024, 'low']]);

  const { primePiCatalogSnapshot } = await import(pathToFileURL(compile('main/agent/piConfigSync.ts')).href);
  await primePiCatalogSnapshot(await import('@earendil-works/pi-ai/providers/all'));
  const google = { id: 'google-fixture', baseUrl: origin + '/relay/v1beta', api: 'google-generative-ai', apiKey: 'fixture-google' };
  assert.equal((await testLlmConnection(google)).modelList, true);
  assert.equal(requests.at(-1).url, '/relay/v1beta/models');
  assert.equal((await testLlmConnection({ ...google, model: 'gemini-helium' })).ok, true);
  assert.equal(requests.at(-1).url, '/relay/v1beta/models/gemini-helium:generateContent');
  assert.equal(requests.at(-1).headers.authorization, undefined);
  assert.equal(requests.at(-1).headers['x-goog-api-key'], google.apiKey);
  assert.deepEqual(requests.at(-1).body.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
  assert.equal(requests.at(-1).body.generationConfig.thinkingConfig, undefined);
  const alias = { id: 'deployment', googleThinkingModel: 'gemini-2.5-flash-lite' };
  const upsert = models => llmHost['llm.upsertProvider'](context, { ...google, models });
  assert.equal(upsert([alias]).provider.models[0].googleThinkingModel, alias.googleThinkingModel);
  assert.equal(upsert([{ id: alias.id }]).provider.models[0].googleThinkingModel, alias.googleThinkingModel);
  const googleProbe = (model, effort) => llmHost['llm.testConnection'](context,
    { providerId: google.id, model, thinkingProbe: { effort } });
  assert.deepEqual(await googleProbe(alias.id, 'minimal'), { ok: true, status: 200, reasoningTokens: 63, outputTokens: 15 });
  assert.equal(requests.at(-1).url, '/relay/v1beta/models/deployment:generateContent');
  assert.deepEqual(requests.at(-1).body.generationConfig.thinkingConfig, { thinkingBudget: 512 });
  await googleProbe('gemini-helium', 'xhigh');
  assert.deepEqual(requests.at(-1).body.generationConfig.thinkingConfig, { thinkingLevel: 'XHIGH' });
  const beforeInvalid = requests.length;
  await assert.rejects(googleProbe('gemini-2.5-pro', 'off'), /思考档/);
  await assert.rejects(googleProbe('gemini-3.1-pro-preview', 'minimal'), /思考档/);
  assert.equal(requests.length, beforeInvalid);
  assert.equal(upsert([{ id: alias.id, googleThinkingModel: null }]).provider.models[0].googleThinkingModel, undefined);
  assert.throws(() => upsert([{ id: alias.id, googleThinkingModel: 'invalid' }]), /googleThinkingModel/);

  const requestFields = { vendor: { fallback: false, effort: 'default' }, generationConfig: { temperature: 0.2 } };
  const thinkingFields = { custom: { vendor: { effort: 'HEAVY' }, generationConfig: { thinkingConfig: { vendorBudget: 42 } } } };
  upsert([{ id: alias.id, requestFields, thinkingFields }]);
  assert.deepEqual(upsert([{ id: alias.id }]).provider.models[0].thinkingFields, thinkingFields);
  await llmHost['llm.testConnection'](context, { providerId: google.id, model: alias.id });
  assert.deepEqual(requests.at(-1).body.vendor, requestFields.vendor);
  assert.equal(requests.at(-1).body.generationConfig.temperature, 0.2);
  await googleProbe(alias.id, 'custom');
  assert.deepEqual(requests.at(-1).body.vendor, { fallback: false, effort: 'HEAVY' });
  assert.deepEqual(requests.at(-1).body.generationConfig.thinkingConfig, { vendorBudget: 42 });
  await assert.rejects(googleProbe(alias.id, 'low'), /思考档/);
  assert.throws(() => upsert([{ id: alias.id, requestFields: { stream: false } }]), /Invalid requestFields/);
  assert.throws(() => upsert([{ id: alias.id, thinkingFields: { ultra: { messages: [] } } }]), /Invalid thinkingFields/);
  const cleared = upsert([{ id: alias.id, requestFields: null, thinkingFields: null }]).provider.models[0];
  assert.equal(cleared.requestFields, undefined);
  assert.equal(cleared.thinkingFields, undefined);

  // Exact official paths and payloads without any external provider traffic.
  const localhostFetch = globalThis.fetch;
  const officialUrls = [];
  globalThis.fetch = (url, init) => {
    officialUrls.push(url);
    return localhostFetch(origin + new URL(url).pathname, init);
  };
  try {
    assert.equal((await testLlmConnection({ baseUrl: 'https://api.openai.com', apiKey: 'fixture' })).ok, true);
    assert.equal((await testLlmConnection({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'fixture' })).ok, true);
    assert.equal((await testLlmConnection({ baseUrl: 'https://api.openai.com', apiKey: 'fixture', model: 'fixture-reasoning' })).ok, true);
    assert.deepEqual(officialUrls, [
      'https://api.openai.com/v1/models', 'https://api.deepseek.com/models', 'https://api.openai.com/v1/chat/completions'
    ]);
    assert.deepEqual(requests.at(-1).body, {
      model: 'fixture-reasoning', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1
    });
  } finally {
    globalThis.fetch = localhostFetch;
  }

  assert.ok(requests.filter(request => request.method === 'POST').every(
    request => request.url.endsWith(':generateContent')
      ? /\/models\/(?!default:|undefined:)[^/]+:generateContent$/.test(request.url)
      : typeof request.body?.model === 'string' && !/^(?:default|undefined)?$/i.test(request.body.model.trim())
  ), '所有推理探针都携带有效模型 ID');
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  assert.ok(path.resolve(tmp).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('ok   llm-connection (configured model IDs, /models fallback, HTTP errors, host entry)');
