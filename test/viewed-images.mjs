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
const { viewedImagePath } = await load('main/agentSession/host/viewedImage.ts');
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
assert.equal(viewedImagePath(tool, result, context), file);
for (const name of ['read_image', 'imageView', 'view.image', 'ViewImage']) {
  assert.equal(viewedImagePath({ name, input: { image_path: file } }, { ok: true }, context), file);
}
assert.equal(viewedImagePath(tool, { ok: true }, context), undefined);
assert.equal(viewedImagePath(tool, { ...result, ok: false }, context), undefined);
assert.equal(viewedImagePath(tool, result, undefined), undefined);
assert.equal(viewedImagePath(tool, result, { cwd, readableDirectories: [] }), undefined);
assert.equal(viewedImagePath(tool, result, { cwd, readableDirectories: [{ path: cwd, physicalPath: tmp }] }), undefined);
const outside = path.join(tmp, 'outside');
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, filename), bytes, 'base64');
fs.symlinkSync(outside, path.join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
fs.mkdirSync(path.join(cwd, 'dir.png'));
fs.writeFileSync(path.join(cwd, 'test.txt'), 'plain');
for (const raw of ['https://example.org/file.png', 'file:///file.png', '//server/file.png', '\\\\server\\file.png',
  'data:image/jpeg;base64,abc.png', 'a\nb.png', 'test.txt', 'dir.png', 'missing.png',
  path.join(outside, filename), path.join('..', 'outside', filename), path.join('escape', filename)]) {
  assert.equal(viewedImagePath({ name: 'view_image', input: { filePath: raw } }, { ok: true }, context), undefined, raw);
}

// An ACP title need not be a tool name, and content can precede the terminal event.
const acp = createAcpStreamState();
const [start] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call', toolCallId: 'acp', kind: 'read',
  title: 'Inspect screenshot', rawInput: { file_path: filename }, status: 'in_progress', content: [{ type: 'content', content: block }] });
const [end] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call_update', toolCallId: 'acp', status: 'completed' });
assert.equal(viewedImagePath({ name: start.toolName, input: start.input }, end, context), file);
const [, imageOnly] = mapAcpSessionUpdate(acp, { sessionUpdate: 'tool_call', toolCallId: 'only', kind: 'read',
  status: 'completed', content: [{ type: 'content', content: block }] });
assert.equal(imageOnly.readImage, true);
assert.ok(!JSON.stringify(imageOnly).includes(bytes));
const claude = createClaudeStreamState();
claude.toolNames.set('c1', 'Read');
const [event] = mapClaudeUser(claude, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1',
  content: [{ type: 'image', source: { type: 'base64', data: bytes, media_type: 'image/png' } }] }] } });
assert.equal(viewedImagePath({ name: 'Read', input: { file_path: file } }, event, context), file);
assert.ok(!JSON.stringify(event).includes(bytes));
console.log('Viewed images: read evidence, event projection, root and file validation passed');
