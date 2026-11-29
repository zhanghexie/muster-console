/**
 * Codex `image_generation` 工具事件的内联图片门（纯函数）。
 *
 * 只认工具事件自带的 `savedPath`：必须是绝对本地路径且扩展名属于图片族。
 * 远程地址（http/muster-ws/…）、`data:`/`file:` 等带 scheme 的串、相对路径一律
 * 拒绝——工具入参最终来自模型输出，不能当作渲染层文件读取的任意入口。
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
  const raw = input?.savedPath;
  if (typeof raw !== 'string') return null;
  const path = raw.trim();
  if (!path || path.length > MAX_PATH) return null;
  // 换行/控制字符来自拼接文本（如 tool-result 摘要），不是合法路径
  if (/[\r\n\u0000]/.test(path)) return null;
  // 带 scheme 的地址（Windows 盘符除外）不是本地生成图片路径
  if (HAS_SCHEME.test(path) && !DRIVE_PATH.test(path)) return null;
  // `//host/a.png` 是协议相对 URL（浏览器会当远程地址加载），不是本地路径
  if (path.startsWith('//')) return null;
  const absolute = path.startsWith('/') || DRIVE_PATH.test(path) || path.startsWith('\\\\');
  if (!absolute) return null;
  if (mediaKindForPath(path) !== 'image') return null;
  const prompt = typeof input?.prompt === 'string' && input.prompt.trim() ? input.prompt : undefined;
  return prompt ? { path, prompt } : { path };
}