/** Driver image evidence and the session directory boundary for automatic previews. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd();
const tmp = createFixtureDirectory(root, 'viewed-images-');
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
const { viewedImageReference, localViewedImageFile } = await load('main/agentSession/host/viewedImage.ts');
const { imageReadResult } = await load('main/agentSession/drivers/toolImages.ts');
const { sourcePathKey } = await load('main/workspacePaths.ts');
const { createAcpStreamState, mapAcpSessionUpdate } = await load('main/agentSession/drivers/acp/streamMap.ts');
const { createClaudeStreamState, mapClaudeUser } = await load('main/agentSession/drivers/claude/streamMap.ts');

const cwd = path.join(tmp, 'workspace');
fs.mkdirSync(cwd);
const filename = '图 #1 50%.png';
const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
fs.writeFileSync(path.join(cwd, filename), bytes, 'base64');
const file = fs.realpathSync.native(path.join(cwd, filename));
const context = { cwd, readableDirectories: [{ path: cwd, physicalPath: sourcePathKey(cwd) }] };
const block = { type: 'image', data: bytes, mimeType: 'image/png' };
const result = { ok: true, ...imageReadResult('read', [{ type: 'text', text: filename }, block]) };
for (const platform of ['win32', 'darwin', 'linux']) {
  const win = platform === 'win32';
  const absolute = win ? 'D:\\项目\\截图\\far.jpg' : '/work/截图/far.jpg';
  assert.equal(localViewedImageFile(absolute, platform), absolute);
  assert.equal(localViewedImageFile('near.png', platform), 'near.png');
  assert.equal(localViewedImageFile('\\\\?\\D:\\项目\\截图\\far.jpg', platform), win ? absolute : undefined);
  for (const invalid of ['\\\\?\\UNC\\server\\share\\img.png', '\\\\?\\GLOBALROOT\\device\\a.png',
    '\\\\.\\D:\\test.jpg', '\\\\?\\D:\\..\\test.jpg', '\\\\?\\D:\\file.txt:stream.jpg', 'https://example.org/a.png']) {
    assert.equal(localViewedImageFile(invalid, platform), undefined);
  }
}
assert.deepEqual(result, { ok: true, readImage: true });
for (const name of ['read', 'read_file', 'mcp__files__view_image', 'ReadFile']) {
  assert.equal(imageReadResult(name, [block]).readImage, true);
}
for (const name of ['search', 'write', 'image_generation', 'screenshot', 'file_read_metadata']) {
  assert.equal(imageReadResult(name, [block]).readImage, undefined);
}
for (const data of [null, [], [{ type: 'text', text: 'Read image file a.png [image/png]' }], [{ type: 'image', data: '' }]]) {
  assert.equal(imageReadResult('read', data).readImage, undefined);
}
const tool = { name: 'read', input: { path: filename } };
assert.deepEqual(viewedImageReference(tool, result, context), { viewedImagePath: file });
for (const name of ['read_image', 'imageView', 'view.image', 'ViewImage']) {
  assert.deepEqual(viewedImageReference({ name, input: { image_path: file } }, { ok: true }, context), { viewedImagePath: file });
}
assert.equal(viewedImageReference(tool, { ok: true }, context), undefined);
assert.equal(viewedImageReference(tool, { ...result, ok: false }, context), undefined);
assert.equal(viewedImageReference(tool, result, undefined), undefined);
assert.equal(viewedImageReference(tool, result, { cwd, readableDirectories: [] }), undefined);
assert.equal(viewedImageReference(tool, result, { cwd, readableDirectories: [{ path: cwd, physicalPath: tmp }] }), undefined);
const outside = path.join(tmp, 'outside');
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, filename), bytes, 'base64');
const external = fs.realpathSync.native(path.join(outside, filename));
const nativeTool = { name: 'read_image', input: { path: file } };
const nativeResult = { ok: true, nativeImageViewPath: external };
assert.deepEqual(viewedImageReference(nativeTool, nativeResult, context), { externalViewedImagePath: external });
assert.deepEqual(viewedImageReference(nativeTool, { ...nativeResult, nativeImageViewPath: file }, context), { viewedImagePath: file });
assert.equal(viewedImageReference(nativeTool, { ...nativeResult, ok: false }, context), undefined);
assert.equal(viewedImageReference(nativeTool, nativeResult, undefined), undefined);
assert.equal(viewedImageReference(nativeTool, { ...nativeResult, nativeImageViewPath: file },
  { cwd, readableDirectories: [{ path: cwd, physicalPath: tmp }] }), undefined);
assert.equal(viewedImageReference({ name: 'view_image', input: { path: external } }, { ok: true }, context), undefined);
for (const name of ['read_image', 'view_image', 'mcp_tool_call', 'Read']) {
  assert.equal(viewedImageReference({ name, input: { path: external, nativeImageViewPath: external } }, result, context), undefined);
}
fs.symlinkSync(outside, path.join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
fs.mkdirSync(path.join(cwd, 'dir.png'));
fs.writeFileSync(path.join(cwd, 'test.txt'), 'plain');
for (const raw of ['https://example.org/file.png', 'file:///file.png', '//server/file.png', '\\\\server\\file.png',
  'data:image/jpeg;base64,abc.png', 'a\nb.png', 'test.txt', 'dir.png', 'missing.png',
  path.join('..', 'outside', filename), path.join('escape', filename), path.join(cwd, 'escape', filename)]) {
  assert.equal(viewedImageReference({ name: 'view_image', input: { filePath: raw } }, { ok: true }, context), undefined, raw);
  assert.equal(viewedImageReference(nativeTool, { ...nativeResult, nativeImageViewPath: raw }, context), undefined, raw);
}

// An ACP title need not be a tool name, and content can precede the terminal event.
const acp = createAcpStreamState();
const [start] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call', toolCallId: 'acp', kind: 'read',
  title: 'Inspect screenshot', rawInput: { file_path: filename }, status: 'in_progress', content: [{ type: 'content', content: block }] });
const [end] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call_update', toolCallId: 'acp', status: 'completed' });
assert.deepEqual(viewedImageReference({ name: start.toolName, input: start.input }, end, context), { viewedImagePath: file });
const [, imageOnly] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call', toolCallId: 'only', kind: 'read',
  status: 'completed', content: [{ type: 'content', content: block }] });
assert.equal(imageOnly.readImage, true);
assert.ok(!JSON.stringify(imageOnly).includes(bytes));
const claude = createClaudeStreamState();
claude.toolNames.set('c1', 'Read');
const [event] = mapClaudeUser(claude, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1',
  content: [{ type: 'image', source: { type: 'base64', data: bytes, media_type: 'image/png' } }] }] } });
assert.deepEqual(viewedImageReference({ name: 'Read', input: { file_path: file } }, event, context), { viewedImagePath: file });
assert.ok(!JSON.stringify(event).includes(bytes));
console.log('Viewed images: read evidence, event projection, root and file validation passed');
