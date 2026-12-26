/**
 * Codex `image_generation` 工具事件的内联图片门（纯函数，纵深防御）。
 *
 * 权威校验在主进程：`codex/generatedImageRef.ts` 只把落在本次 Codex home 下
 * `generated_images` 目录内的真实图片（realpath 归一、拒绝 symlink 逃逸/`..`/UNC）
 * 写进 Host 事件，渲染层拿到的 `savedPath` 已是被替换过的归一路径。
 * 这里仍按词法再挡一层（不自作聪明地去拼根目录）：只认绝对本地图片路径，
 * 远程地址（http/muster-ws/…）、`data:`/`file:` 等带 scheme 的串、相对路径、
 * UNC、含 `..` 的路径一律拒绝——渲染层不把工具入参当成任意文件读取入口。
 * 图片本身走与聊天内图片/文件预览相同的只读媒体通道（localMarkdownImageUrl）。
 */
import { mediaKindForPath } from '../../../shared/mediaKinds';

export type GeneratedImageSource = { path: string; prompt?: string };

/** 路径长度上限：仅用于挡明显异常的长串，正常路径远小于此 */
const MAX_PATH = 1024;

const DRIVE_PATH = /^[a-z]:[\\/]/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function generatedImageSource(
  input: Record<string, unknown> | null | undefined
): GeneratedImageSource | null {
  const path = localToolImagePath(input?.savedPath);
  if (!path) return null;
  const prompt = typeof input?.prompt === 'string' && input.prompt.trim() ? input.prompt : undefined;
  return prompt ? { path, prompt } : { path };
}

/** Shared second check for host-approved generated and viewed image references. */
export function localToolImagePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const path = raw.trim();
  if (!path || path.length > MAX_PATH) return null;
  // 换行/控制字符来自拼接文本（如 tool-result 摘要），不是合法路径
  if (/[\r\n\u0000]/.test(path)) return null;
  // 带 scheme 的地址（Windows 盘符除外）不是本地生成图片路径
  if (HAS_SCHEME.test(path) && !DRIVE_PATH.test(path)) return null;
  // `//host/a.png` 是协议相对 URL；`\\host\share` 是 UNC——都不是本地生成图片路径
  if (/^[\\/]{2}/.test(path)) return null;
  // `..` 段只可能是越界拼接；Codex 落盘路径不包含它
  if (path.split(/[\\/]/).includes('..')) return null;
  const absolute = path.startsWith('/') || DRIVE_PATH.test(path);
  if (!absolute) return null;
  if (mediaKindForPath(path) !== 'image') return null;
  return path;
}
