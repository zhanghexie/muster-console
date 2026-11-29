/**
 * Codex 生成图片引用闸门的 fs 级回归（主进程安全边界）。
 *
 * 渲染层只信任主进程写进 Host 事件的 `savedPath`；这里测的就是主进程那一层：
 * 只有 `<CODEX_HOME>/generated_images` 内的真实图片文件能通过，越界、`..`、UNC、
 * 协议相对、symlink/junction 逃逸、目录、非图片、缺失文件一律返回 null。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd();
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.tmp', 'codex-generated-image-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const { acceptGeneratedImagePath, generatedImagesRoot, generatedImagesRootFor } = await import(
  pathToFileURL(compile('main/agentSession/drivers/codex/generatedImageRef.ts'))
);

const real = (target) => fs.realpathSync.native(target);
const { platform } = process;
// 临时目录自身可能是 symlink（macOS 的 /var → /private/var），对比前先归一
const work = real(tmp);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// 1) 根目录解析：CODEX_HOME 优先，否则 ~/.codex；根内再拼 generated_images
assert.equal(generatedImagesRoot('/home/u/.codex'), path.join('/home/u/.codex', 'generated_images'));
assert.equal(
  generatedImagesRootFor({ CODEX_HOME: ' /opt/codex ' }),
  path.join(path.resolve('/opt/codex'), 'generated_images'),
  'CODEX_HOME 需 trim 后 resolve'
);
assert.equal(
  generatedImagesRootFor({}),
  path.join(os.homedir(), '.codex', 'generated_images'),
  '缺省落在用户 home 的 .codex'
);

// 2) 根内真实图片通过，返回 realpath 归一结果
const genRoot = path.join(work, 'generated_images');
const session = path.join(genRoot, '019e2035-ef90-78a0-a309-94921c08156d');
fs.mkdirSync(session, { recursive: true });
const inside = path.join(session, 'exec-019e2035.png');
fs.writeFileSync(inside, PNG);
assert.equal(acceptGeneratedImagePath(inside, genRoot), real(inside));

// 带上 `./` 与尾部分隔符的等价写法也归一成同一个真实路径
assert.equal(acceptGeneratedImagePath(`${session}${path.sep}.${path.sep}exec-019e2035.png`, genRoot), real(inside));
assert.equal(acceptGeneratedImagePath(inside, `${genRoot}${path.sep}`), real(inside));

// 3) 越界、非法形状一律拒绝
const outsideDir = path.join(work, 'elsewhere');
fs.mkdirSync(outsideDir, { recursive: true });
const outside = path.join(outsideDir, 'screenshot.png');
fs.writeFileSync(outside, PNG);
const otherRootPng = path.join(work, 'other', 'generated_images', 'x.png');
fs.mkdirSync(path.dirname(otherRootPng), { recursive: true });
fs.writeFileSync(otherRootPng, PNG);
const textInRoot = path.join(session, 'notes.txt');
fs.writeFileSync(textInRoot, 'not an image');
const dirInRoot = path.join(session, 'dir.png');
fs.mkdirSync(dirInRoot, { recursive: true });
const noExtInRoot = path.join(session, 'exec-no-ext');
fs.writeFileSync(noExtInRoot, PNG);

const rejected = [
  ['根外图片', outside],
  ['另一个 generated_images 根', otherRootPng],
  ['`..` 越界', `${session}${path.sep}..${path.sep}..${path.sep}elsewhere${path.sep}screenshot.png`],
  ['UNC', `\\\\server\\share\\generated_images\\a.png`],
  ['协议相对', '//server/share/generated_images/a.png'],
  ['反斜杠协议相对', '\\\\/server/share/a.png'],
  ['Windows 扩展前缀', `\\\\?\\${inside}`],
  ['file:// 串', `file://${inside.replaceAll('\\', '/')}`],
  ['远程地址', 'https://example.com/a.png'],
  ['muster-ws 地址', 'muster-ws://abc/generated_images/a.png'],
  ['相对路径', path.relative(root, inside)],
  ['根目录本身', genRoot],
  ['根内目录', dirInRoot],
  ['根内非图片', textInRoot],
  ['根内无扩展名', noExtInRoot],
  ['根内非图片文件名（尚未落盘）', path.join(session, 'notes.txt')],
  ['根外父目录的缺失文件', path.join(outsideDir, 'gone.png')],
  ['空串', ''],
  ['只有空白', '   '],
  ['换行注入', `${inside}\n[Image omitted from host event]`],
  ['NUL 注入', `${inside}\u0000.png`],
  ['超长路径', path.join(session, `${'a'.repeat(1024)}.png`)]
];
for (const [label, value] of rejected) {
  assert.equal(acceptGeneratedImagePath(value, genRoot), null, `${label}必须被拒绝：${JSON.stringify(value)}`);
}

// 4) 根目录本身不可用时全部拒绝（不存在 / 是文件）
assert.equal(acceptGeneratedImagePath(inside, path.join(work, 'no-such-root')), null, '根目录不存在必须拒绝');
assert.equal(acceptGeneratedImagePath(inside, inside), null, '根目录是文件必须拒绝');

// 4b) 引擎刚完成但文件尚未落盘（或已被清理）：父目录仍在根内则给出根内引用
//（渲染层读不到时显示同尺寸占位 + 路径，而不是整张卡片被丢掉）
const cleaned = path.join(session, 'cleaned-up.png');
assert.equal(acceptGeneratedImagePath(cleaned, genRoot), path.join(real(session), 'cleaned-up.png'));

// 5) 大小写：Windows/macOS 文件系统大小写不敏感，大小写变体仍算根内且归一成同一 realpath
if (platform === 'win32' || platform === 'darwin') {
  const upper = path.join(session, 'EXEC-019E2035.PNG');
  assert.equal(acceptGeneratedImagePath(upper, genRoot), real(inside), '大小写变体不能被当成越界');
} else {
  console.log('codex-generated-image-ref: 跳过大小写变体（当前平台大小写敏感）');
}

// 6) symlink/junction 逃逸：词法在根内，realpath 落在根外必须拒绝
const linkPath = path.join(session, 'linked');
let linkKind = null;
try {
  fs.symlinkSync(outsideDir, linkPath, platform === 'win32' ? 'junction' : 'dir');
  linkKind = 'dir-link';
} catch (error) {
  if (error?.code !== 'EPERM' && error?.code !== 'EACCES' && error?.code !== 'ENOTSUP') throw error;
}
if (linkKind) {
  assert.equal(
    acceptGeneratedImagePath(path.join(linkPath, 'screenshot.png'), genRoot),
    null,
    'symlink/junction 逃逸到根外必须拒绝'
  );
  // 目录链接自身不是图片文件，同样拒绝
  assert.equal(acceptGeneratedImagePath(linkPath, genRoot), null, '链接目录不能当图片');
  // 缺失文件的父目录是逃逸链接 → 仍拒绝（不能用未落盘包围逻辑绕过）
  assert.equal(acceptGeneratedImagePath(path.join(linkPath, 'gone.png'), genRoot), null, '逃逸目录下的缺失文件必须拒绝');
  const fileLink = path.join(session, 'linked-image.png');
  try {
    fs.symlinkSync(outside, fileLink);
    assert.equal(acceptGeneratedImagePath(fileLink, genRoot), null, '指向根外图片的文件链接必须拒绝');
  } catch (error) {
    // Windows 普通用户建文件 symlink 需要开发者模式/管理员，无法建就没法测这条
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
    console.log('codex-generated-image-ref: 跳过文件 symlink 用例（当前账号无权创建 symlink）');
  }
} else {
  console.log('codex-generated-image-ref: 跳过 symlink 用例（当前账号无权创建链接）');
}

// 7) 根内合法图片但换了根（模拟另一台机器的 CODEX_HOME）→ 拒绝
assert.equal(acceptGeneratedImagePath(inside, path.join(work, 'other', 'generated_images')), null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log('codex-generated-image-ref: 生成图片引用闸门通过');