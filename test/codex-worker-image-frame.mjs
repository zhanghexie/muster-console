/**
 * Codex app-server worker：图片帧投影与协议错误分类。
 *
 * 真实事故（session 50a3e596，turn c0f5ec1c，2026-11-30T05:58:58Z）：Codex 生图事件
 *   {type:'Extension', kind:'image_gen.generation', result:'<2.8MB PNG base64>',
 *    failure:null, savedPath:'...png', ...}
 * 在 worker 里被投影时对 `failure:null` 取 `.length` 抛 TypeError，catch-all 把它
 * 报成「输出不是有效 JSON-RPC」，整回合失败、图片也没显示。
 *
 * 这里用同形状帧驱动真实 worker 进程，锁住三件事：
 * 1) 图片帧（含 null 字段、任意图片来源）投影为有界摘要并继续下发 app-rpc；
 * 2) 真坏帧仍是 JSON-RPC 协议错误；
 * 3) 命令结束快照的超长 stdout/stderr 缩成有界预览，后续回合事件继续下发；
 * 4) 其他超限帧仍是「输出超限」，且不会被误报成投影失败。
 * 运行: node test/codex-worker-image-frame.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const worker = path.join(root, 'src/main/agentSession/drivers/codex/worker/native-worker.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-worker-image-'));
const ignoredNotificationMethods = ['rawResponseItem/completed', 'rawResponse/completed', 'turn/diff/updated'];

const FIXTURE = `import process from 'node:process';
const mode = process.env.FIXTURE_FRAME || 'image';
// 与事故 rollout 同形状：2.8MB PNG base64 + failure:null + savedPath。
const png = 'iVBORw0KGgo' + 'A'.repeat(${2807904} - 12) + '=';
const frames = {
  image: () => JSON.stringify({ id: 7, method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
    type: 'Extension', kind: 'image_gen.generation', id: 'exec-a9b70da6', status: 'completed',
    revisedPrompt: 'p'.repeat(760), result: png, transparentBackground: true, failure: null,
    savedPath: 'C:\\\\Users\\\\admin\\\\.codex\\\\generated_images\\\\thread\\\\exec-a9b70da6.png',
    inputImages: [{ path: 'ref.jpg', sha256: 'f'.repeat(64) }], generationId: 'g-1' } } }),
  // 非 muster 的 MCP 图片：mime 不在签名白名单内（avif），也不是 muster 桌面截图。
  otherMcp: () => JSON.stringify({ id: 8, method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
    type: 'mcpToolCall', id: 'mcp-1', server: 'playwright', tool: 'browser_screenshot', status: 'completed',
    error: null, result: { content: [{ type: 'image', mimeType: 'image/avif', data: 'AAAA' + 'B'.repeat(${1_400_000}) }],
    structuredContent: null } } } }),
  garbage: () => 'this-line-is-not-json',
  bigText: () => JSON.stringify({ id: 9, method: 'turn/completed', params: { text: 'A'.repeat(${1_500_000}), failure: null } }),
  bigCommand: () => [
    { method: 'item/commandExecution/outputDelta', params: { threadId: 'thread', turnId: 'turn', itemId: 'exec-1', delta: 'command progress' } },
    { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
      type: 'commandExecution', id: 'exec-1', command: 'node verify-module.mjs', status: 'failed', exitCode: 1, durationMs: 400,
      aggregatedOutput: 'TypeError [ERR_INVALID_ARG_VALUE]\\n' + 'data:text/javascript;base64,' + 'A'.repeat(1024 * 1024) + '\\nNode.js v24.15.0' } } },
    { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } }
  ].map(frame => JSON.stringify(frame)).join('\\n'),
  bigCommandMetadata: () => JSON.stringify({ method: 'item/completed', params: { item: {
    type: 'commandExecution', id: 'exec-2', command: 'A'.repeat(1024 * 1024), aggregatedOutput: 'B'.repeat(64 * 1024), status: 'failed' } } }),
  optionalNotifications: () => [
    ...${JSON.stringify(ignoredNotificationMethods)}.map(method => ({ method, params: { text: 'A'.repeat(1500000) } })),
    { id: 0, method: 'rawResponseItem/completed', params: { request: true } },
    { id: null, method: 'turn/diff/updated', params: { request: true } },
    { method: 'rawResponse/completed', result: { response: true } },
    { id: 5, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', turnId: 'turn' } },
    { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } }
  ].map(frame => JSON.stringify(frame)).join('\\n'),
  optionalStrict: () => JSON.stringify({ method: 'rawResponseItem/completed', params: { text: 'A'.repeat(1500000) } }),
  optionalRequest: () => JSON.stringify({ id: 0, method: 'rawResponseItem/completed', params: { text: 'A'.repeat(1500000) } }),
  optionalRawCap: () => JSON.stringify({ method: 'rawResponseItem/completed', params: { text: 'A'.repeat(30 * 1024 * 1024) } })
};
process.stdout.write((frames[mode] || frames.image)() + '\\n');
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
// 硬自爆：worker 被强杀时 stdin 不会正常关闭，不让 fixture 卡住临时目录。
setTimeout(() => process.exit(0), 15000);
`;
fs.writeFileSync(path.join(tmp, 'app-server'), FIXTURE);

function runWorker(mode, untilMethod, ignoredMethods) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const seen = [];
    let buffered = '';
    let settled = false;
    const settle = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      child.once('close', () => (error ? reject(error) : resolve(seen)));
    };
    const timer = setTimeout(() => settle(new Error(`worker 无结论: ${mode} ${JSON.stringify(seen).slice(0, 400)}`)), 20000);
    const done = () => settle();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffered += chunk;
      for (;;) {
        const at = buffered.indexOf('\n');
        if (at < 0) break;
        const line = buffered.slice(0, at);
        buffered = buffered.slice(at + 1);
        let value;
        try { value = JSON.parse(line); } catch { continue; }
        if (value.type === 'ready') {
          child.stdin.write(JSON.stringify({ type: 'run-app-server', executable: process.execPath, cwd: tmp,
            env: { ...process.env, FIXTURE_FRAME: mode }, ignoredNotificationMethods: ignoredMethods }) + '\n');
          continue;
        }
        seen.push(value);
        if (value.type === 'app-error' || (value.type === 'app-rpc' && (!untilMethod || value.value.method === untilMethod))) done();
      }
    });
    child.on('error', reject);
  });
}

try {
  // 事故形状：投影成功，图片字节不进事件流，状态与可打开引用保留。
  const [image] = await runWorker('image');
  assert.equal(image?.type, 'app-rpc', `生图帧必须投影后继续下发，实际: ${JSON.stringify(image ?? {}).slice(0, 300)}`);
  const item = image.value.params.item;
  assert.equal(item.status, 'completed');
  assert.equal(item.savedPath, 'C:\\Users\\admin\\.codex\\generated_images\\thread\\exec-a9b70da6.png');
  assert.equal(item.failure, null);
  assert.match(String(item.result), /^\[Image omitted from host event: image\/png, \d+ KB\]$/);
  assert.ok(Buffer.byteLength(JSON.stringify(image)) < 8192, '投影后的事件必须是有界摘要');

  // 其他 server 的 MCP 图片（无 PNG 签名/mime 不在白名单）同样只留摘要。
  const [other] = await runWorker('otherMcp');
  assert.equal(other?.type, 'app-rpc', `非 muster MCP 图片也必须投影: ${JSON.stringify(other ?? {}).slice(0, 300)}`);
  const part = other.value.params.item.result.content[0];
  assert.equal(part.type, 'text');
  assert.match(part.text, /^\[Image omitted from host event: image\/avif, \d+ KB\]$/);

  // 真坏帧：仍是 JSON-RPC 协议错误。
  const [garbage] = await runWorker('garbage');
  assert.equal(garbage?.type, 'app-error');
  assert.equal(garbage.error, 'Codex app-server 输出不是有效 JSON-RPC');

  // Codex 0.167.1 的结束快照有自身的约 1 MiB 输出预算，外加 JSON 封装后超过传输上限。
  const commandFrames = await runWorker('bigCommand', 'turn/completed');
  assert.deepEqual(commandFrames.map(frame => frame.value?.method ?? frame.type),
    ['item/commandExecution/outputDelta', 'item/completed', 'turn/completed']);
  assert.equal(commandFrames[0].value.params.delta, 'command progress');
  const commandFrame = commandFrames[1].value;
  const { aggregatedOutput, ...commandItem } = commandFrame.params.item;
  assert.deepEqual(commandItem, { type: 'commandExecution', id: 'exec-1', command: 'node verify-module.mjs',
    status: 'failed', exitCode: 1, durationMs: 400 });
  assert.equal(commandFrame.params.turnId, 'turn');
  assert.match(aggregatedOutput, /^TypeError \[ERR_INVALID_ARG_VALUE\]/);
  assert.match(aggregatedOutput, /command output truncated by Muster/i);
  assert.match(aggregatedOutput, /Node\.js v24\.15\.0$/);
  assert.ok(Buffer.byteLength(JSON.stringify(commandFrame)) < 64 * 1024);

  const [bigCommandMetadata] = await runWorker('bigCommandMetadata');
  assert.equal(bigCommandMetadata?.type, 'app-error');
  assert.equal(bigCommandMetadata.error, 'Codex app-server 输出超限');

  // 其他超限帧：仍是超限，绝不报成 JSON-RPC 或投影失败。
  const [bigText] = await runWorker('bigText');
  assert.equal(bigText?.type, 'app-error');
  assert.equal(bigText.error, 'Codex app-server 输出超限');

  const optionalFrames = await runWorker('optionalNotifications', 'turn/completed', ignoredNotificationMethods);
  assert.deepEqual(optionalFrames.map(frame => frame.value?.method ?? frame.type),
    ['rawResponseItem/completed', 'turn/diff/updated', 'rawResponse/completed',
      'item/commandExecution/requestApproval', 'turn/completed']);
  assert.equal(optionalFrames[0].value.id, 0, '请求 ID 0 不得被当作通知过滤');
  assert.equal(optionalFrames[1].value.id, null, '显式 null ID 不得被当作通知过滤');
  assert.deepEqual(optionalFrames[2].value.result, { response: true });
  assert.equal(optionalFrames[3].value.id, 5, '审批请求必须继续投递');
  for (const [mode, ignoredMethods] of [
    ['optionalStrict', undefined], ['optionalRequest', ignoredNotificationMethods], ['optionalRawCap', ignoredNotificationMethods]
  ]) {
    const [failure] = await runWorker(mode, undefined, ignoredMethods);
    assert.equal(failure?.type, 'app-error', mode);
    assert.match(failure.error, /输出超限/, mode);
  }
  const [invalidIgnoredMethods] = await runWorker('optionalStrict', undefined, ['valid', 1]);
  assert.equal(invalidIgnoredMethods?.type, 'app-error');
  assert.equal(invalidIgnoredMethods.error, 'Codex app-server 启动参数无效');

  console.log('Codex worker: image and command output projection, optional notifications, error classification passed');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* 子进程句柄可能仍在释放 */ }
}
