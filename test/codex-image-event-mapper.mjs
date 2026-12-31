/** Codex image-generation items must reach the Host as reference-only tool events. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd(); fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.tmp', 'codex-image-event-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const { CodexAppServerEventMapper } = await import(pathToFileURL(compile('main/agentSession/drivers/codex/appServerEvents.ts')));
const { createCodexStreamState, mapCodexEvent } = await import(pathToFileURL(compile('main/agentSession/drivers/codex/streamMap.ts')));

// 闸门只放行真实存在、且落在 Codex 生图根目录内的图片：测试同样用真实文件，
// 断言 Host 事件里出现的是 realpath 归一后的路径，而不是模型给的原始字符串。
const generatedImagesRoot = path.join(fs.realpathSync.native(tmp), 'generated_images');
const sessionDir = path.join(generatedImagesRoot, '019e2035-ef90-78a0-a309-94921c08156d');
fs.mkdirSync(sessionDir, { recursive: true });
const realImage = path.join(sessionDir, 'exec-019e2035.png');
fs.writeFileSync(realImage, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
const savedPath = fs.realpathSync.native(realImage);
const forgedWindowsPath = 'C:\\Users\\admin\\.codex\\generated_images\\a.png';
const summary = '[Image omitted from host event: image/png, 1553 KB]';
const mapper = () => new CodexAppServerEventMapper({ generatedImagesRoot });

// The worker already replaced the base64 payload with a summary, so the mapper
// must carry the reference through instead of dropping the item.
const delivered = (item) => {
  const instance = mapper(), state = createCodexStreamState();
  const started = instance.map('item/started', { itemId: item.id, item: { ...item, result: undefined, status: 'inProgress' } });
  const completed = instance.map('item/completed', { itemId: item.id, item });
  return { started, completed, events: [...started, ...completed].flatMap((event) => mapCodexEvent(state, event)) };
};

const viewed = delivered({ id: 'view-1', type: 'imageView', path: realImage });
assert.deepEqual(viewed.events.map(event => event.type), ['tool-start', 'tool-result']);
assert.equal(viewed.events[0].toolName, 'read_image');
assert.deepEqual(viewed.events[0].input, { path: realImage });
assert.equal(viewed.events[1].ok, true);
assert.equal(viewed.events[1].nativeImageViewPath, realImage);
for (const status of ['failed', 'cancelled', 'declined']) {
  const failed = delivered({ id: 'view-2', type: 'imageView', path: realImage, status }).events[1];
  assert.equal(failed.ok, false);
  assert.equal(failed.nativeImageViewPath, undefined);
}
// A completion is authoritative even if the opening event used a different path.
const updatedView = mapper(), viewState = createCodexStreamState();
const viewEvents = [
  ...updatedView.map('item/started', { item: { id: 'view', type: 'imageView', path: 'far.jpg' } }),
  ...updatedView.map('item/completed', { item: { id: 'view', type: 'imageView', path: realImage } })
].flatMap(event => mapCodexEvent(viewState, event));
assert.equal(viewEvents.at(-1).nativeImageViewPath, realImage);
assert.deepEqual(delivered({ id: 'view-3', type: 'imageView' }).events, []);
const mcpImage = { id: 'view-4', type: 'mcpToolCall', server: 'files', tool: 'view_image', arguments: { path: realImage },
  status: 'completed', result: { content: [{ type: 'image', data: 'pixel-bytes', mimeType: 'image/png' }] } };
assert.equal(delivered(mcpImage).events[1].readImage, true);
assert.equal(delivered(mcpImage).events[1].nativeImageViewPath, undefined);
assert.equal(delivered({ ...mcpImage, result: { ...mcpImage.result, isError: true } }).events[1].readImage, undefined);

const generated = delivered({ id: 'gen-1', type: 'imageGeneration', status: 'completed', result: summary,
  revisedPrompt: 'four pixel characters', savedPath, generationId: 'g-1' });
assert.equal(generated.started.length, 1);
assert.equal(generated.started[0].item.type, 'image_generation');
assert.equal(generated.started[0].item.status, 'in_progress');
assert.equal(generated.completed[0].type, 'item.completed');
assert.deepEqual(generated.completed[0].item, {
  type: 'image_generation', id: 'gen-1', status: 'completed', revisedPrompt: 'four pixel characters',
  savedPath, generationId: 'g-1', result: summary
});
const start = generated.events.find((event) => event.type === 'tool-start');
assert.equal(start.toolName, 'image_generation');
assert.deepEqual(start.input, { prompt: 'four pixel characters', savedPath });
const result = generated.events.find((event) => event.type === 'tool-result');
assert.equal(result.ok, true);
assert.match(result.output, /Image omitted from host event/);
assert.ok(result.output.includes(`savedPath: ${savedPath}`), '工具结果给出可打开的归一路径');
assert.match(result.output, /generationId: g-1/);

// The same payload arrives as an extension item; both the `kind` field and a
// nested `extension.kind` identify it.
for (const item of [
  { id: 'gen-2', type: 'Extension', kind: 'image_gen.generation', status: 'completed', savedPath, result: summary },
  { id: 'gen-3', type: 'extension', extension: { kind: 'image_gen.generation' }, status: 'completed', savedPath, result: summary }
]) {
  const mapped = mapper().map('item/completed', { itemId: item.id, item });
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].item.type, 'image_generation');
  assert.equal(mapped[0].item.savedPath, savedPath);
}

// A failed generation keeps its failure; the Host must not see a success.
const failed = delivered({ id: 'gen-4', type: 'imageGeneration', status: 'failed', result: summary,
  savedPath, failure: { type: 'usageLimitExceeded', limitId: 'image' } });
assert.equal(failed.completed[0].item.status, 'failed');
const failedResult = failed.events.find((event) => event.type === 'tool-result');
assert.equal(failedResult.ok, false);
assert.match(failedResult.output, /usageLimitExceeded/);
// A completed item that reports a failure is treated as failed too.
const completedWithFailure = mapper().map('item/completed', { itemId: 'gen-5',
  item: { id: 'gen-5', type: 'imageGeneration', status: 'completed', savedPath, failure: { type: 'other' } } });
assert.equal(completedWithFailure[0].item.status, 'failed');

// A mapper must never forward an inline payload even if a frame slipped through.
const inline = mapper().map('item/completed', { itemId: 'gen-6',
  item: { id: 'gen-6', type: 'imageGeneration', status: 'completed', result: 'iVBORw0KGgo' + 'A'.repeat(200_000) } });
assert.equal(inline[0].item.result, '[Image omitted from host event]');
assert.ok(!JSON.stringify(inline).includes('iVBORw0KGgo'));

// 伪造的 savedPath（根外真实图片 / 任意绝对路径 / file: / 远程）一律不透出，
// 图片卡片本身保留，且只在第一次被拒时给一条可读警告。
const forgedMapper = mapper();
const outsideImage = path.join(fs.realpathSync.native(tmp), 'user-screenshot.png');
fs.writeFileSync(outsideImage, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
const forgedPaths = [outsideImage, forgedWindowsPath, 'file:///etc/passwd.png', 'https://evil.example/a.png'];
for (const [index, forged] of forgedPaths.entries()) {
  const mapped = forgedMapper.map('item/completed', { itemId: `gen-forged-${index}`,
    item: { id: `gen-forged-${index}`, type: 'imageGeneration', status: 'completed', savedPath: forged, result: summary } });
  const card = mapped.find((event) => event.item?.type === 'image_generation');
  assert.equal(card?.item.type, 'image_generation', '被拒绝的引用仍保留图片卡片本身');
  assert.equal(card?.item.savedPath, undefined, `伪造路径不得写进事件：${forged}`);
  const warnings = mapped.filter((event) => event.type === 'app.warning');
  assert.equal(warnings.length, index === 0 ? 1 : 0, '路径被拒绝只提示一次，不逐条刷屏');
}
assert.equal(forgedMapper.input('gen-forged-0').savedPath, undefined, '伪造路径不得进工具入参');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('Codex image generation events: mapper and stream projection passed');
