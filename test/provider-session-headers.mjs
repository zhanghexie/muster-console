/**
 * opencode.ai 系 provider 的 `x-opencode-session` 注入自测。
 * 覆盖四个自建 fetch 调用点：连接探针、思考探针、划词文本工具、档位发现。
 * 口径：opencode.ai 及子域必须恰好带一个该头；其它域一个都不许带。
 * 运行: node test/provider-session-headers.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-headers-'));
// runTextTool.ts → main/config.ts 有 `import { app } from 'electron'`：仓外 tmp 解析不到
// electron，种一个最小 ESM 桩（app.getPath 只在 ConfigManager 构造时用，本测试不触达）。
const electronDir = path.join(tmp, 'node_modules', 'electron');
fs.mkdirSync(electronDir, { recursive: true });
fs.writeFileSync(
  path.join(electronDir, 'package.json'),
  JSON.stringify({ name: 'electron', type: 'module', main: 'index.mjs' })
);
fs.writeFileSync(
  path.join(electronDir, 'index.mjs'),
  "const app = { getPath: () => '/tmp-metaagent-test' };\nexport { app };\nexport default { app };\n"
);

const compile = createSharedCompiler(root, tmp);
const { testLlmConnection } = await import(pathToFileURL(compile('main/agent/openaiClient.ts')).href);
const { llmHost } = await import(pathToFileURL(compile('main/capabilities/hosts/llm.ts')).href);
const runner = await import(pathToFileURL(compile('main/textTools/runTextTool.ts')).href);
const { discoverProviderReasoningEffort } = await import(
  pathToFileURL(compile('main/agent/providerReasoningDiscovery.ts')).href
);

const HEADER = 'x-opencode-session';

// ---------- fetch 打桩：记录每次请求，按 URL/方法返回最小可用响应 ----------
const captured = [];
function sseResponse() {
  const frames = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'RES' } }] })}\n\n`,
    'data: [DONE]\n\n'
  ];
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    status: 200,
    text: async () => '',
    body: {
      getReader: () => ({
        read: async () =>
          i < frames.length
            ? { done: false, value: encoder.encode(frames[i++]) }
            : { done: true, value: undefined }
      })
    }
  };
}
function jsonResponse(payload) {
  return { ok: true, status: 200, json: async () => payload, text: async () => '' };
}
function respond(url, init = {}) {
  const u = String(url);
  const method = String(init.method ?? 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : {};
  if (method === 'GET' || /\/models(\?|$)/.test(u)) return jsonResponse({ data: [{ id: 'fixture-chat' }] });
  if (body.stream) return sseResponse();
  if (/\/responses$/.test(u)) return jsonResponse({ output_text: 'RESULT', usage: { output_tokens_details: { reasoning_tokens: 3 } } });
  return jsonResponse({ choices: [{ message: { content: 'RESULT' } }], usage: { completion_tokens_details: { reasoning_tokens: 3 } } });
}
function headerRecord(headers) {
  if (!headers) return {};
  // 数组形态必须先判：Array 本身也有 entries()，直接走它会把 [k,v] 当成 [index, pair]
  const pairs = Array.isArray(headers)
    ? headers.map(([key, value]) => [String(key), String(value)])
    : typeof headers.entries === 'function'
      ? [...headers.entries()]
      : Object.entries(headers);
  const record = {};
  // 同名头按 fetch 语义合并成「a, b」，让重复头在断言里可见而不是被覆盖
  for (const [key, value] of pairs) {
    const existing = Object.keys(record).find(name => name.toLowerCase() === key.toLowerCase());
    if (existing) record[existing] = `${record[existing]}, ${value}`;
    else record[key] = value;
  }
  return record;
}
globalThis.fetch = async (url, init) => {
  captured.push({ url: String(url), method: String(init?.method ?? 'GET').toUpperCase(), headers: headerRecord(init?.headers) });
  return respond(url, init);
};

// ---------- 断言工具 ----------
const failures = [];
function sessionValues(headers) {
  return Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === HEADER)
    .map(([, value]) => value);
}
function expectSession(label, record, expected) {
  const values = sessionValues(record.headers);
  if (expected) {
    if (values.length !== 1) failures.push(`${label}: 期望恰好一个 ${HEADER}，实际 ${values.length} 个（${record.url}）`);
    else if (!values[0] || typeof values[0] !== 'string') failures.push(`${label}: ${HEADER} 值为空（${record.url}）`);
  } else if (values.length !== 0) {
    failures.push(`${label}: 非 opencode 域不得带 ${HEADER}，实际 ${values.length} 个（${record.url}）`);
  }
}
const since = (mark) => captured.slice(mark);
function expectAll(label, mark, expected) {
  const records = since(mark);
  if (records.length === 0) failures.push(`${label}: 没有发出任何请求`);
  for (const record of records) expectSession(`${label} → ${record.url}`, record, expected);
}

// ---------- 1. 连接探针（设置页「测试连通性」/ host.llm.run testConnection 同源） ----------
for (const [label, baseUrl] of [
  ['testLlmConnection opencode', 'https://opencode.ai/inference'],
  ['testLlmConnection opencode-go', 'https://opencode.ai/inference/go']
]) {
  let mark = captured.length;
  await testLlmConnection({ baseUrl, apiKey: 'fixture-key', model: 'fixture-chat' });
  expectAll(`${label}（带模型 POST）`, mark, true);

  mark = captured.length;
  await testLlmConnection({ baseUrl, apiKey: 'fixture-key' });
  expectAll(`${label}（列表探测 GET）`, mark, true);
}
for (const baseUrl of ['https://api.deepseek.com', 'https://api.openai.com']) {
  const mark = captured.length;
  await testLlmConnection({ baseUrl, apiKey: 'fixture-key', model: 'fixture-chat' });
  expectAll(`testLlmConnection ${baseUrl}`, mark, false);
}

// ---------- 2. 思考探针（llm.testConnection + thinkingProbe） ----------
const localConfig = {
  llm: {
    activeProviderId: 'other',
    activeModelId: 'other-model',
    providers: [{ id: 'other', baseUrl: 'https://api.deepseek.com', apiKey: 'fixture-key', models: [{ id: 'other-model' }] }]
  }
};
const context = { config: { get: () => localConfig, update: (patch) => Object.assign(localConfig, patch) } };
for (const [label, baseUrl] of [
  ['思考探针 opencode', 'https://opencode.ai/inference'],
  ['思考探针 opencode-go', 'https://opencode.ai/inference/go']
]) {
  const mark = captured.length;
  await llmHost['llm.testConnection'](context, {
    baseUrl, apiKey: 'fixture-key', model: 'fixture-chat', thinkingProbe: { effort: 'low' }
  });
  expectAll(label, mark, true);
}
{
  const mark = captured.length;
  await llmHost['llm.testConnection'](context, {
    baseUrl: 'https://api.deepseek.com', apiKey: 'fixture-key', model: 'fixture-chat', thinkingProbe: { effort: 'low' }
  });
  expectAll('思考探针 deepseek', mark, false);
}

// ---------- 3. 划词文本工具（completions + responses） ----------
const textToolConfig = (api, baseUrl) => ({
  llm: {
    providers: [{ id: 'oc', name: 'OpenCode', baseUrl, apiKey: 'fixture-key', api, models: [{ id: 'fixture-chat' }], enabled: true }],
    activeProviderId: 'oc',
    activeModelId: 'fixture-chat'
  },
  textTools: { functions: [] }
});
for (const api of ['openai-completions', 'openai-responses']) {
  for (const [label, baseUrl, expected] of [
    ['opencode', 'https://opencode.ai/inference', true],
    ['opencode-go', 'https://opencode.ai/inference/go', true],
    ['deepseek', 'https://api.deepseek.com', false]
  ]) {
    const mark = captured.length;
    await runner.runTextTool(textToolConfig(api, baseUrl), { name: 'T', prompt: 'P', text: 'x', noThinking: false });
    expectAll(`runTextTool ${api} ${label}`, mark, expected);
  }
}

// ---------- 4. 档位发现（注入 request，先 catalog 再探针） ----------
function discoveryRequest(record) {
  return async (url, init = {}) => {
    const u = String(url);
    const headers = headerRecord(init.headers);
    record.push({ url: u, method: String(init.method ?? 'GET').toUpperCase(), headers });
    if (/\/models(\?|$)/.test(u)) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => 'no catalog' };
    }
    return {
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { message: '"reasoning_effort" must be one of: low, high', param: 'reasoning_effort' } })
    };
  };
}
for (const [label, baseUrl, expected] of [
  ['discovery opencode', 'https://opencode.ai/inference', true],
  ['discovery opencode-go', 'https://opencode.ai/inference/go', true],
  ['discovery openai', 'https://api.openai.com/v1', false]
]) {
  const record = [];
  await discoverProviderReasoningEffort(
    { baseUrl, api: 'openai-completions', apiKey: 'fixture-key' },
    new AbortController().signal,
    discoveryRequest(record)
  );
  if (record.length === 0) failures.push(`${label}: 没有发出任何请求`);
  for (const entry of record) expectSession(`${label} → ${entry.url}`, entry, expected);
}

// ---------- 5. 共享 helper 的域判定与去重（纯函数级，不经 fetch） ----------
const helpers = await import(pathToFileURL(compile('main/agent/providerSessionHeaders.ts')).href);
const { OPENCODE_SESSION_HEADER, RUNTIME_SESSION_ID, isOpencodeEndpoint, providerSessionHeaders,
  mergeProviderSessionHeaders, withProviderSessionHeaders } = helpers;
function check(ok, message) {
  if (!ok) failures.push(`helper: ${message}`);
}
for (const [baseUrl, expected] of [
  ['https://opencode.ai', true],
  ['https://opencode.ai/inference', true],
  ['https://api.opencode.ai/v1', true],
  ['HTTPS://API.OPENCODE.AI/v1', true],
  ['https://opencode.ai./v1', true],
  ['  https://api.opencode.ai/v1  ', true],
  ['opencode.ai:8443/v1', true],
  ['api.opencode.ai', true],
  ['https://evil-opencode.ai/v1', false],
  ['https://opencode.ai.evil.com/v1', false],
  ['https://notopencode.ai/v1', false],
  ['https://api.openai.com/v1', false],
  ['https://opencode.ai@evil.com/v1', false],
  ['http://localhost:11434/v1', false],
  ['', false],
  ['   ', false]
]) {
  check(isOpencodeEndpoint(baseUrl) === expected, `域判定 ${JSON.stringify(baseUrl)} 期望 ${expected}`);
}

const generated = providerSessionHeaders('https://opencode.ai/inference');
check(Object.keys(generated).length === 1 && generated[OPENCODE_SESSION_HEADER] === RUNTIME_SESSION_ID,
  'opencode 域未给运行时 id');
check(typeof RUNTIME_SESSION_ID === 'string' && RUNTIME_SESSION_ID.length > 0, '运行时 id 为空');
check(providerSessionHeaders('https://opencode.ai/inference')[OPENCODE_SESSION_HEADER] === RUNTIME_SESSION_ID,
  '运行时 id 在进程内不稳定');
check(providerSessionHeaders('https://opencode.ai/inference', '  real-session  ')[OPENCODE_SESSION_HEADER] === 'real-session',
  '显式 sessionId 未优先且未 trim');
check(providerSessionHeaders('https://opencode.ai/inference', '   ')[OPENCODE_SESSION_HEADER] === RUNTIME_SESSION_ID,
  '空白 sessionId 未回退到运行时 id');
check(Object.keys(providerSessionHeaders('https://api.openai.com/v1')).length === 0, '非 opencode 域返回了头');
check(Object.keys(providerSessionHeaders('https://api.openai.com/v1', 'x')).length === 0, '非 opencode 域按 sessionId 泄漏了头');

const plain = { Authorization: 'Bearer k' };
check(mergeProviderSessionHeaders(plain, 'https://api.openai.com/v1') === plain, '非 opencode 域不应改动 headers 对象');
const merged = mergeProviderSessionHeaders(plain, 'https://opencode.ai/inference', 'sid-1');
check(merged.Authorization === 'Bearer k' && merged[OPENCODE_SESSION_HEADER] === 'sid-1', '合并后缺少原有头或会话头');
check(!(OPENCODE_SESSION_HEADER in plain), '合并不应污染入参对象');
for (const existing of [
  { 'X-OpenCode-Session': 'keep' },
  { 'X-OPENCODE-SESSION': 'keep' },
  { 'x-opencode-session': 'keep' }
]) {
  check(mergeProviderSessionHeaders(existing, 'https://opencode.ai/inference', 'sid-1') === existing,
    `已有头（${Object.keys(existing)[0]}）被重复注入`);
}

// withProviderSessionHeaders：域外原样透传；域内补头且对三种 HeadersInit 形态只补一次
const passthrough = async () => ({ ok: true });
check(withProviderSessionHeaders(passthrough, 'https://api.openai.com/v1') === passthrough,
  '非 opencode 域不应包装 fetch');

function headerValue(record, name) {
  const key = Object.keys(record).find(candidate => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : record[key];
}
async function wrappedHeader(label, init, expectedCount) {
  const seen = [];
  const wrapped = withProviderSessionHeaders(async (_input, requestInit) => {
    seen.push(headerRecord(requestInit?.headers));
    return { ok: true };
  }, 'https://opencode.ai/inference', 'sid-wrap');
  await wrapped('https://opencode.ai/inference/v1/chat/completions', init);
  const values = sessionValues(seen[0] ?? {}).filter(value => value === 'sid-wrap');
  check(values.length === expectedCount, `${label}: 期望 ${expectedCount} 个会话头，实际 ${values.length} 个`);
  return seen[0] ?? {};
}
await wrappedHeader('无 headers', {}, 1);
const fromArray = await wrappedHeader('数组 headers', { headers: [['Authorization', 'Bearer k']] }, 1);
check(headerValue(fromArray, 'Authorization') === 'Bearer k', '数组 headers 丢了原有头');
const fromHeaders = await wrappedHeader('Headers 实例', { headers: new Headers({ Authorization: 'Bearer k' }) }, 1);
check(headerValue(fromHeaders, 'Authorization') === 'Bearer k', 'Headers 实例丢了原有头');
await wrappedHeader('已有会话头', { headers: { 'x-opencode-session': 'real' } }, 0);
await wrappedHeader('已有大写会话头', { headers: new Headers({ 'X-OpenCode-Session': 'real' }) }, 0);

if (failures.length) {
  console.error(`✘ ${failures.length} 处不符合预期：\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`✔ x-opencode-session: 四类调用点按域注入、其它域不带（${captured.length} 个请求）`);
console.log('✔ providerSessionHeaders: 域判定（子域/大写/尾点/相似域名）、显式 id 优先、合并不重复、wrapper 三形态');
