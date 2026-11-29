/**
 * Codex 生成图片的可渲染引用闸门（主进程侧）。
 *
 * `savedPath` 是模型/引擎输出里的字符串，渲染层不能把任意本地图片塞进聊天
 * （否则一次伪造的 `savedPath` 就能把用户目录里的截图当「生成结果」展示）。
 * 这里只放行本次 Codex home 下 `generated_images` 目录内的真实图片文件：
 *
 * - 根目录由 CODEX_HOME（缺省 `~/.codex`）解析，不接受任何事件输入拼接；
 * - 词法层先挡 UNC / 协议相对、`..` 段、非绝对路径、非图片扩展名；
 * - realpath 归一后再判一次是否仍在根内（挡 symlink/junction 逃逸）、
 *   是否是常规文件（目录、设备不算），并用归一后的路径做大写不敏感比较
 *   （Windows/macOS 文件系统大小写不敏感，不能靠字符串前缀比较）；
 * - 引擎刚完成、文件还没落盘（或已被清理）时不能因此丢掉整张卡片：
 *   此时要求父目录 realpath 仍在根内，返回「父目录 realpath + 文件名」，
 *   渲染层读不到就显示同尺寸占位（路径可见，用户能定位文件）；
 * - 返回的是归一后的真实路径，Host 事件里不再出现调用方给的原始字符串。
 *
 * 已知边界：根目录内指向外部文件的硬链接无法用路径判断区分；`generated_images`
 * 内的其它会话产物在同一根下也会被接受（同一 Codex 账号的生成结果）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mediaKindForPath } from '../../../../shared/mediaKinds';

/** Codex 图片生成落盘根目录：`<codexHome>/generated_images`（各会话在子目录里）。 */
export function generatedImagesRoot(codexHome: string): string {
  return path.join(codexHome, 'generated_images');
}

/** 按子进程实际使用的 env 解析根目录，避免与运行中的 Codex 指到不同 home。 */
export function generatedImagesRootFor(env: Record<string, string | undefined>): string {
  const home = (env.CODEX_HOME ?? '').trim() || path.join(os.homedir(), '.codex');
  return generatedImagesRoot(path.resolve(home));
}

const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const fold = (value: string): string => (CASE_INSENSITIVE_FS ? value.toLowerCase() : value);

function realpath(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

function isRegularFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 校验一条生成图片引用；通过时返回 realpath 归一后的绝对路径，否则 `null`。
 * 调用方（事件 mapper）用返回值替换原始字符串：拒绝即完全不透出路径。
 */
export function acceptGeneratedImagePath(raw: string, root: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 1024) return null;
  // 控制字符会混淆展示与后续路径解析（换行、NUL 等）；正常落盘路径不含它们
  if (/[\u0000-\u001f]/.test(value)) return null;
  // UNC（`\\\\server\\share`）与协议相对（`//server/share`）都不是 Codex 的落盘形状
  if (/^[\\/]{2}/.test(value)) return null;
  if (!(path.isAbsolute(value) || /^[a-z]:[\\/]/i.test(value))) return null;
  if (value.split(/[\\/]/).includes('..')) return null;
  if (mediaKindForPath(value) !== 'image') return null;
  const rootReal = realpath(root);
  if (!rootReal || !isDirectory(rootReal)) return null;
  const inside = (candidate: string): boolean => {
    const relative = path.relative(fold(rootReal), fold(candidate));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
  };
  const fileReal = realpath(value);
  if (!fileReal) {
    // 尚未落盘/已被清理：不放行具体文件，只放行「根内父目录 + 图片文件名」的引用；
    // 父目录 realpath 已解析链接，逃逸到根外的链接目录仍在下面被挡。
    const parentReal = realpath(path.dirname(value));
    if (!parentReal || !isDirectory(parentReal) || !inside(parentReal)) return null;
    return path.join(parentReal, path.basename(value));
  }
  if (!isRegularFile(fileReal)) return null;
  // 归一后扩展名可能变（symlink 指向非图片文件）
  if (mediaKindForPath(fileReal) !== 'image') return null;
  if (!inside(fileReal)) return null;
  return fileReal;
}