/**
 * Codex `image_generation` 的工具卡内联图门控（纯函数）。
 *
 * 门控是安全边界：`savedPath` 来自模型输出，渲染层只允许把它当「本地图片绝对路径」，
 * 远程地址 / data: / file: / 相对路径 / 非图片扩展名必须一律放行为 null（不渲染 img）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd();
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.tmp', 'tool-generated-image-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const { generatedImageSource } = await import(
  pathToFileURL(compile('renderer/src/chatSurface/generatedImageSource.ts'))
);

const WIN = 'C:\\Users\\admin\\.codex\\generated_images\\a.png';
const WIN_FWD = 'C:/Users/admin/.codex/generated_images/a.png';
const UNC = '\\\\srv\\share\\gen\\a.png';
const POSIX = '/Users/admin/.codex/generated_images/a.png';
const GENERATED = '/home/u/.codex/generated_images/019e2035/exec-1.png';

// 1) 三平台本地图片绝对路径都放行（形状与 Codex 真实落盘一致）
for (const savedPath of [WIN, WIN_FWD, POSIX, GENERATED]) {
  assert.deepEqual(generatedImageSource({ savedPath }), { path: savedPath }, savedPath);
}

// 2) 所有图片扩展名族都认（大小写不敏感）
for (const ext of ['png', 'PNG', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif']) {
  const savedPath = `/home/u/.codex/generated_images/019e2035/a.${ext}`;
  assert.deepEqual(generatedImageSource({ savedPath }), { path: savedPath }, ext);
}

// 3) 非图片扩展名 / 无扩展名一律拒绝
for (const savedPath of ['/home/u/.codex/generated_images/a.txt', '/home/u/.codex/generated_images/a.json',
  '/home/u/.codex/generated_images/a.mp4', '/home/u/.codex/generated_images/a', '/home/u/.codex/generated_images/a.png.txt']) {
  assert.equal(generatedImageSource({ savedPath }), null, savedPath);
}

// 4) 相对路径、远程地址、带 scheme 的值、JS 协议形式、UNC 都不是本地生成图片
for (const savedPath of [
  'generated_images/a.png',
  './a.png',
  'a.png',
  'https://example.com/a.png',
  'http://example.com/a.png',
  '//example.com/a.png',
  UNC,
  '\\\\\\\\?\\\\C:\\\\a.png',
  'data:image/png;base64,iVBORw0KGgo=',
  'file:///home/u/.codex/generated_images/a.png',
  'muster-ws://root/tmp/a.png',
  'javascript:alert(1)'
]) {
  assert.equal(generatedImageSource({ savedPath }), null, savedPath);
}

// 4b) `..` 段只可能是越界拼接：即使落在生成目录形状里也必须拒绝
for (const savedPath of [
  '/home/u/.codex/generated_images/../../.ssh/id_rsa.png',
  'C:\\Users\\admin\\.codex\\generated_images\\..\\..\\secret.png',
  '/home/u/.codex/generated_images/019e/../../../a.png'
]) {
  assert.equal(generatedImageSource({ savedPath }), null, savedPath);
}

// 5) 脏值：非字符串 / 空白 / 换行控制符 / 超长串
for (const input of [
  null,
  undefined,
  {},
  { savedPath: 42 },
  { savedPath: null },
  { savedPath: '   ' },
  { savedPath: `${POSIX}\n[Image omitted from host event]` },
  { savedPath: `${POSIX}\u0000x` },
  { savedPath: `/home/u/.codex/generated_images/${'a'.repeat(1024)}.png` }
]) {
  assert.equal(generatedImageSource(input), null, JSON.stringify(input));
}

// 6) 首尾空白被裁掉；prompt 只在非空字符串时透传并保留原文
assert.deepEqual(generatedImageSource({ savedPath: `  ${POSIX}  ` }), { path: POSIX });
assert.deepEqual(generatedImageSource({ savedPath: POSIX, prompt: 'four pixel characters' }), {
  path: POSIX,
  prompt: 'four pixel characters'
});
assert.deepEqual(generatedImageSource({ savedPath: POSIX, prompt: '   ' }), { path: POSIX });
assert.deepEqual(generatedImageSource({ savedPath: POSIX, prompt: 42 }), { path: POSIX });

// 7) 只认 savedPath：tool-result 摘要里的其它字段（如 result/path）不能当入口
assert.equal(generatedImageSource({ path: POSIX }), null);
assert.equal(generatedImageSource({ result: `[Image: ${POSIX}]`, path: POSIX }), null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('tool-generated-image: ok');