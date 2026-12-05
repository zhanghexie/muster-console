import assert from 'node:assert/strict';
import { DESKTOP_IMAGE_EVENT_SUMMARY, MAX_APP_SERVER_FRAME_BYTES, MAX_APP_SERVER_IMAGE_FRAME_BYTES,
  projectAppServerOutput } from '../src/main/agentSession/drivers/codex/worker/appServerOutput.mjs';

const png = (bytes) => 'iVBORw0KGgo' + 'A'.repeat(bytes - 12) + '=';
const data = png(1_400_000);
const event = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'fixture', type: 'mcpToolCall', server: 'muster', tool: 'host_desktop_look', status: 'completed',
  result: { content: [{ type: 'text', text: '{"ok":true}' }, { type: 'image', mimeType: 'image/png', data }] }
} } };
const bytes = Buffer.byteLength(JSON.stringify(event));
assert.ok(bytes > MAX_APP_SERVER_FRAME_BYTES);
const projected = projectAppServerOutput(event, bytes);
assert.equal(projected.params.item.result.content[1].text, DESKTOP_IMAGE_EVENT_SUMMARY);
assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 1000, 'the host event must not retain screenshot bytes');
assert.equal(event.params.item.result.content[1].data, data, 'projecting an event must not mutate the native message');

// A real Codex 0.166 event collapses a large result into a truncated text
// preview. Its enclosing JSON-RPC frame can itself exceed the 1 MiB limit.
const previewText = '{"content":[{"type":"text","text":"{\\"ok\\":true}"},{"type":"image","data":"iVBORw0KGgo' +
  'A'.repeat(MAX_APP_SERVER_FRAME_BYTES - 200) + '…100355 chars truncated…"}]}' ;
const preview = structuredClone(event);
preview.params.item.result.content = [{ type: 'text', text: previewText }];
const previewBytes = Buffer.byteLength(JSON.stringify(preview));
assert.ok(previewBytes > MAX_APP_SERVER_FRAME_BYTES);
assert.deepEqual(projectAppServerOutput(preview, previewBytes).params.item.result.content,
  [{ type: 'text', text: DESKTOP_IMAGE_EVENT_SUMMARY }]);

// Screenshot events that no longer match the recognized preview wording keep the
// hard limit: they carry no complete image payload that could be summarized.
for (const invalidate of [
  value => { value.params.item.result.content[0].text = previewText.replace(' chars truncated', ' characters omitted'); },
  value => { value.params.item.result.content[0].text = previewText.replace('"type":"image"', '"type":"text"'); }
]) {
  const invalid = structuredClone(preview);
  invalidate(invalid);
  assert.throws(() => projectAppServerOutput(invalid, Buffer.byteLength(JSON.stringify(invalid))), /超限/,
    'large non-image frames retain the original limit');
}

// A screenshot event that is not a clean success is still projected only as a
// reference: its failure markers survive, the bytes do not.
for (const invalidate of [
  value => { value.params.item.status = 'failed'; },
  value => { value.params.item.error = { message: 'error' }; },
  value => { value.params.item.result.isError = true; },
  value => { value.params.item.tool = 'host_other'; }
]) {
  const partial = structuredClone(event);
  invalidate(partial);
  const result = projectAppServerOutput(partial, Buffer.byteLength(JSON.stringify(partial)));
  const text = JSON.stringify(result);
  assert.ok(Buffer.byteLength(text) < MAX_APP_SERVER_FRAME_BYTES, 'projected frame must fit the limit');
  assert.ok(!text.includes('iVBORw0KGgo'), 'projected frame must not retain image bytes');
  assert.equal(result.params.item.status, partial.params.item.status, 'status must not be rewritten');
  assert.deepEqual(result.params.item.error, partial.params.item.error);
  assert.deepEqual(result.params.item.result.isError, partial.params.item.result.isError);
  assert.equal(result.params.item.tool, partial.params.item.tool);
  assert.equal(result.params.item.result.content[1].type, 'text');
  assert.match(result.params.item.result.content[1].text, /omitted from host event/);
}

const unrelated = { ...event, params: { ...event.params, item: { ...event.params.item, tool: 'host_other' } } };
const unrelatedProjected = projectAppServerOutput(unrelated, bytes);
assert.match(unrelatedProjected.params.item.result.content[1].text, /^\[Image omitted from host event: image\/png, \d+ KB\]$/);
const wrongType = structuredClone(event);
wrongType.params.item.result.content[1].mimeType = 'image/jpeg';
assert.throws(() => projectAppServerOutput(wrongType, bytes), /invalid/);
assert.throws(() => projectAppServerOutput(event, MAX_APP_SERVER_IMAGE_FRAME_BYTES + 1), /超限/);
const ordinary = { method: 'turn/started', params: { threadId: 'thread' } };
assert.equal(projectAppServerOutput(ordinary, Buffer.byteLength(JSON.stringify(ordinary))), ordinary);

// Codex 0.167 image generation: the item repeats the generated PNG as a bare
// 2 MB base64 string. It is projected to a reference and keeps the prompt and
// saved path so the workbench can still point at the file.
const generation = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'image-gen', type: 'imageGeneration', status: 'completed', result: png(2_073_936),
  revisedPrompt: 'four pixel characters', savedPath: 'C:\\Users\\admin\\.codex\\generated_images\\a.png',
  generationId: 'gen-1', inputImages: [{ path: 'C:\\in.png', sha256: 'abc' }], transparentBackground: false
} } };
const generationBytes = Buffer.byteLength(JSON.stringify(generation));
assert.ok(generationBytes > MAX_APP_SERVER_FRAME_BYTES);
const generationProjected = projectAppServerOutput(generation, generationBytes);
const generationText = JSON.stringify(generationProjected);
assert.ok(Buffer.byteLength(generationText) < MAX_APP_SERVER_FRAME_BYTES);
assert.ok(!generationText.includes('iVBORw0KGgo'));
assert.match(generationProjected.params.item.result, /^\[Image omitted from host event: image\/png, \d+ KB\]$/);
assert.equal(generationProjected.params.item.savedPath, 'C:\\Users\\admin\\.codex\\generated_images\\a.png');
assert.equal(generationProjected.params.item.revisedPrompt, 'four pixel characters');
assert.equal(generationProjected.params.item.status, 'completed');
assert.equal(generation.params.item.result.startsWith('iVBORw0KGgo'), true, 'projecting must not mutate the native item');

// A failed generation keeps its failure receipt instead of looking successful.
const failedGeneration = structuredClone(generation);
failedGeneration.params.item.status = 'failed';
failedGeneration.params.item.failure = { type: 'usageLimitExceeded', limitId: 'image' };
const failedProjected = projectAppServerOutput(failedGeneration, generationBytes);
assert.equal(failedProjected.params.item.status, 'failed');
assert.deepEqual(failedProjected.params.item.failure, { type: 'usageLimitExceeded', limitId: 'image' });
assert.ok(!JSON.stringify(failedProjected).includes('iVBORw0KGgo'));

// The same payload can arrive as an extension item.
const extension = structuredClone(generation);
extension.params.item.type = 'Extension';
extension.params.item.kind = 'image_gen.generation';
const extensionProjected = projectAppServerOutput(extension, generationBytes);
assert.match(extensionProjected.params.item.result, /Image omitted from host event/);

// Screenshots inside tool output (inline data URLs) are summarized too, while
// the surrounding text survives.
const inline = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'exec-1', type: 'commandExecution', status: 'completed', command: 'node screenshot.mjs',
  aggregatedOutput: `saved\nscreenshot: data:image/png;base64,${png(1_200_000)}\ndone`
} } };
const inlineBytes = Buffer.byteLength(JSON.stringify(inline));
assert.ok(inlineBytes > MAX_APP_SERVER_FRAME_BYTES);
const inlineProjected = projectAppServerOutput(inline, inlineBytes);
const inlineOutput = inlineProjected.params.item.aggregatedOutput;
assert.ok(!inlineOutput.includes('iVBORw0KGgo'));
assert.match(inlineOutput, /^saved\nscreenshot: \[Image omitted from host event: image\/png, \d+ KB\]\ndone$/);

// An image content part becomes a text part so downstream projections keep a
// readable summary rather than an empty image part.
const partEvent = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'msg-1', type: 'agentMessage', text: 'look', content: [{ type: 'input_image', image_url: `data:image/png;base64,${png(1_600_000)}` }]
} } };
const partBytes = Buffer.byteLength(JSON.stringify(partEvent));
assert.ok(partBytes > MAX_APP_SERVER_FRAME_BYTES);
const partProjected = projectAppServerOutput(partEvent, partBytes);
assert.equal(partProjected.params.item.content[0].type, 'text');
assert.match(partProjected.params.item.content[0].text, /Image omitted from host event: image\/png/);
assert.equal(partProjected.params.item.text, 'look');

// Unrelated large text and bare base64 still fail the frame limit.
const bigText = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'msg-2', type: 'agentMessage', text: 'x'.repeat(1_500_000)
} } };
assert.throws(() => projectAppServerOutput(bigText, Buffer.byteLength(JSON.stringify(bigText))), /超限/);
const bigBase64 = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  id: 'mcp-2', type: 'mcpToolCall', server: 'fixture', tool: 'read', status: 'completed',
  result: { content: [{ type: 'text', text: 'A'.repeat(1_500_000) }] }
} } };
assert.throws(() => projectAppServerOutput(bigBase64, Buffer.byteLength(JSON.stringify(bigBase64))), /超限/);

// 事故形状（session 50a3e596 / turn c0f5ec1c）：生图走 Extension 包装，且带
// `failure: null`。null 原语曾让投影对 `.length` 抛 TypeError，被 worker 归类成
// 「输出不是有效 JSON-RPC」→ 回合失败、图片不显示。
const extensionExtension = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  type: 'Extension', kind: 'image_gen.generation', id: 'exec-a9b70da6', status: 'completed',
  revisedPrompt: 'Use case: style-transfer. Transform the supplied official NV'.repeat(10),
  result: png(2_807_904), transparentBackground: true, failure: null,
  savedPath: 'C:\\Users\\admin\\.codex\\generated_images\\thread\\exec-a9b70da6.png',
  inputImages: [{ path: 'C:\\Temp\\reference.jpg', sha256: 'f'.repeat(64) }], generationId: '359346fe' } } };
const extensionBytes = Buffer.byteLength(JSON.stringify(extensionExtension));
assert.ok(extensionBytes > MAX_APP_SERVER_FRAME_BYTES);
const extensionItem = projectAppServerOutput(extensionExtension, extensionBytes).params.item;
assert.match(extensionItem.result, /^\[Image omitted from host event: image\/png, \d+ KB\]$/);
assert.equal(extensionItem.failure, null, 'a null failure receipt must survive as null, not throw');
assert.equal(extensionItem.savedPath, 'C:\\Users\\admin\\.codex\\generated_images\\thread\\exec-a9b70da6.png');
assert.equal(extensionItem.transparentBackground, true);
assert.equal(extensionItem.generationId, '359346fe');
assert.deepEqual(extensionItem.inputImages, [{ path: 'C:\\Temp\\reference.jpg', sha256: 'f'.repeat(64) }]);
assert.ok(Buffer.byteLength(JSON.stringify(extensionItem)) < 8192, 'projected image item stays bounded');

// 非 muster 的 MCP 图片：内容块声明为 image，但 mime 不在 PNG/JPEG 签名白名单内。
const otherServerImage = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  type: 'mcpToolCall', id: 'mcp-1', server: 'playwright', tool: 'browser_screenshot', status: 'completed',
  error: null, result: { content: [{ type: 'image', mimeType: 'image/avif', data: 'AAAA' + 'B'.repeat(1_400_000) }],
    structuredContent: null } } } };
const otherServerBytes = Buffer.byteLength(JSON.stringify(otherServerImage));
assert.ok(otherServerBytes > MAX_APP_SERVER_FRAME_BYTES);
const otherServerItem = projectAppServerOutput(otherServerImage, otherServerBytes).params.item;
assert.deepEqual(otherServerItem.result.content,
  [{ type: 'text', text: '[Image omitted from host event: image/avif, 1025 KB]' }]);
assert.equal(otherServerItem.server, 'playwright');
assert.equal(otherServerItem.status, 'completed');
assert.equal(otherServerItem.error, null);

// 小于帧上限的正常小图原样通过，不做投影（下游仍需要原字节/摘要语义）。
const smallImage = { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: {
  type: 'Extension', kind: 'image_gen.generation', id: 'small', status: 'completed',
  result: png(200_000), failure: null, savedPath: 'C:\\Users\\admin\\.codex\\generated_images\\small.png' } } };
const smallBytes = Buffer.byteLength(JSON.stringify(smallImage));
assert.ok(smallBytes < MAX_APP_SERVER_FRAME_BYTES);
assert.equal(projectAppServerOutput(smallImage, smallBytes), smallImage);

// 真坏帧：>1 MiB 且没有任何图片载荷的帧仍然硬失败。
const notAnImage = { method: 'turn/completed', params: { text: 'A'.repeat(1_500_000), failure: null } };
assert.throws(() => projectAppServerOutput(notAnImage, Buffer.byteLength(JSON.stringify(notAnImage))), /超限/);

console.log('Codex app-server output: image projection and frame bounds passed');
