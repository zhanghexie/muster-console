/**
 * 读屏分类请求体：占位/空模型名不出网，输出上限字段按端点选择，代理拒绝旧字段时只切一次。
 * Run: node test/screen-classify-llm.mjs
 */
import assert from 'node:assert/strict';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-classify-llm-'));
const out = createSharedCompiler(root, tmp)('main/sessions/screenClassifyLlm.ts');
const { classifyTerminalScreen } = await import(pathToFileURL(out).href);

const requests = [];
const warnings = [];
const realFetch = globalThis.fetch;
const realWarn = console.warn;
const answer = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
  status: 200,
  headers: { 'content-type': 'application/json' }
});
// 网关拒绝旧字段时的真实错误体：code=unsupported_parameter, param=max_tokens。
const rejectLegacyField = () => new Response(JSON.stringify({
  error: { message: 'Unsupported parameter: max_tokens', code: 'unsupported_parameter', param: 'max_tokens' }
}), { status: 400, headers: { 'content-type': 'application/json' } });
let responder = () => answer('needs_you');
// 只记录请求体，不发真实网络。
globalThis.fetch = async (url, init) => {
  requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')), headers: new Headers(init?.headers) });
  return responder(requests.length);
};
const sessionHeader = request => request.headers.get('x-opencode-session');
console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };

const cfg = (over = {}) => ({
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'fixture-key',
  model: 'gpt-5',
  ...over
});
const reset = () => {
  requests.length = 0;
  warnings.length = 0;
  responder = () => answer('needs_you');
};

// 逐项收集失败，让两个红点在同一轮里都露出来，而不是首个断言就中断。
const failures = [];
const check = async (name, fn) => {
  try { await fn(); }
  catch (error) { failures.push(`${name}: ${error.message}`); }
};

await check('占位模型名 default 不出网，直接 unknown', async () => {
  reset();
  const phase = await classifyTerminalScreen(cfg({ model: 'default' }), 'prompt> ');
  assert.equal(requests.length, 0, `不得出网（实际请求 ${requests.length} 次）`);
  assert.equal(phase, 'unknown');
});

await check('空白模型名不出网，直接 unknown', async () => {
  reset();
  const phase = await classifyTerminalScreen(cfg({ model: '   ' }), 'prompt> ');
  assert.equal(requests.length, 0, `不得出网（实际请求 ${requests.length} 次）`);
  assert.equal(phase, 'unknown');
});

await check('无可用模型时日志给出原因', async () => {
  reset();
  await classifyTerminalScreen(cfg({ model: '' }), 'prompt> ');
  assert.ok(
    warnings.some(warning => /no usable .*model/i.test(warning)),
    `未找到原因日志，实际: ${JSON.stringify(warnings)}`
  );
});

await check('官方端点用 max_completion_tokens，不带 max_tokens', async () => {
  reset();
  assert.equal(await classifyTerminalScreen(cfg({ model: 'gpt-5.3' }), 'done'), 'needs_you');
  assert.equal(requests.length, 1, '应有且仅有一次请求');
  const [request] = requests;
  assert.match(request.url, /^https:\/\/api\.openai\.com\/v1\/chat\/completions$/);
  assert.equal(request.body.model, 'gpt-5.3', '模型名原样透传');
  assert.equal(request.body.max_completion_tokens, 8, '官方端点必须用 max_completion_tokens');
  assert.equal('max_tokens' in request.body, false, '官方端点不接受 max_tokens');
  assert.equal(request.body.stream, false);
});

await check('opencode.ai 端点带 x-opencode-session，其它域一个都不带', async () => {
  reset();
  assert.equal(
    await classifyTerminalScreen(cfg({ baseUrl: 'https://api.opencode.ai/v1', model: 'qwen' }), 'done'),
    'needs_you'
  );
  assert.equal(requests.length, 1);
  assert.ok(sessionHeader(requests[0]), 'opencode.ai 必须带会话头，缺失时服务端 400 MissingSessionID');
  reset();
  assert.equal(
    await classifyTerminalScreen(cfg({ baseUrl: 'https://llm.example.com/v1', model: 'qwen' }), 'done'),
    'needs_you'
  );
  assert.equal(sessionHeader(requests[0]), null, '其它域不得带会话头');
});

await check('自定义端点保留 max_tokens', async () => {
  reset();
  assert.equal(
    await classifyTerminalScreen(cfg({ baseUrl: 'https://llm.example.com/v1', model: 'qwen' }), 'done'),
    'needs_you'
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.max_tokens, 8);
  assert.equal('max_completion_tokens' in requests[0].body, false);
});

// 代理转发官方 OpenAI 时，旧字段被 400 拒；读屏必须复用 fetchChatCompletion 的那一次切换。
const proxy = { baseUrl: 'https://gateway.example.com/v1', model: 'gpt-5' };

await check('代理拒绝 max_tokens 后只切一次 max_completion_tokens 并正常分类', async () => {
  reset();
  responder = n => (n === 1 ? rejectLegacyField() : answer('needs_you'));
  assert.equal(await classifyTerminalScreen(cfg(proxy), 'done'), 'needs_you');
  assert.equal(requests.length, 2, `应只重试一次（实际 ${requests.length} 次请求）`);
  assert.equal(requests[0].body.max_tokens, 8);
  assert.equal(requests[1].body.max_completion_tokens, 8, '重试必须改发 max_completion_tokens');
  assert.equal('max_tokens' in requests[1].body, false, '重试不得同时带旧字段');
  assert.equal(requests[1].body.model, 'gpt-5', '重试沿用同一模型与请求体');
});

await check('重试仍 400 时只切一次、不循环', async () => {
  reset();
  responder = () => rejectLegacyField();
  await assert.rejects(() => classifyTerminalScreen(cfg(proxy), 'done'), /classify HTTP 400/);
  // 两个反向错误分开报：只发 1 次说明没切换字段，3 次以上说明在循环重试。
  assert.ok(requests.length >= 2, `首次 400 后必须切一次 max_completion_tokens（实际只发 ${requests.length} 次请求）`);
  assert.equal(requests.length, 2, `切换后不得继续循环重试（实际 ${requests.length} 次请求）`);
});

// 401 是鉴权/额度层拒绝，重发同一请求只会重复失败并浪费配额：读屏应原样上抛给调用方的冷却逻辑。
await check('401 不重试，原样抛出 classify HTTP 401', async () => {
  reset();
  responder = () => new Response('', { status: 401 });
  await assert.rejects(() => classifyTerminalScreen(cfg(proxy), 'done'), /classify HTTP 401/);
  assert.equal(requests.length, 1, `401 不得重试（实际 ${requests.length} 次请求）`);
});

globalThis.fetch = realFetch;
console.warn = realWarn;
if (failures.length) {
  console.error(failures.map(failure => `FAIL ${failure}`).join('\n'));
  process.exitCode = 1;
} else {
  console.log('screen-classify-llm ok: 9 cases (placeholder guard, reason log, output limit field, single field switch, session header, no retry on 401)');
}
