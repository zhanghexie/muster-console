/**
 * 读屏分类请求体：占位/空模型名不出网，官方端点不发 max_tokens。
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
// 只记录请求体，不发真实网络。
globalThis.fetch = async (url, init) => {
  requests.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
  return answer('needs_you');
};
console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };

const cfg = (over = {}) => ({
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'fixture-key',
  model: 'gpt-5',
  ...over
});
const reset = () => { requests.length = 0; warnings.length = 0; };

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

globalThis.fetch = realFetch;
console.warn = realWarn;
if (failures.length) {
  console.error(failures.map(failure => `FAIL ${failure}`).join('\n'));
  process.exitCode = 1;
} else {
  console.log('screen-classify-llm ok: 5 cases (placeholder guard, reason log, output limit field)');
}
