import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  MOBILE_IMAGE_CHUNK_BYTES, MOBILE_WORKSPACE_AVATAR_PREFIX, type MobileRequest, type MobileResponseResult
} from '../../../packages/mobile-protocol';
import { DEFAULT_WORKSPACE_ICON, WORKSPACE_ICON_PREFIX, workspaceIconId } from '../../shared/workspaceIcons';

type AvatarRequest = Extract<MobileRequest, { type: 'workspaceAvatar' }>;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const IMAGE_DATA = /^data:image\/(?:png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff);base64,([a-z0-9+/]+={0,2})$/i;
const resolved = new Map<string, { id: string; data: string }>();
const thumbnails = new Map<string, Promise<Buffer>>();

function storedAvatar(source: string): { id: string; data: string } | undefined {
  const previous = resolved.get(source);
  if (previous) return previous;
  if (source.length > Math.ceil(MAX_SOURCE_BYTES * 4 / 3) + 64) return undefined;
  const match = IMAGE_DATA.exec(source);
  if (!match) return undefined;
  const value = { id: createHash('sha256').update(source).digest('hex').slice(0, 32), data: match[1] };
  if (resolved.size >= 8) resolved.delete(resolved.keys().next().value!);
  resolved.set(source, value);
  return value;
}

export function mobileWorkspaceIcon(value?: string): string | undefined {
  const icon = value?.trim();
  if (!icon) return undefined;
  if (icon.startsWith(WORKSPACE_ICON_PREFIX)) return workspaceIconId(icon) ? icon : DEFAULT_WORKSPACE_ICON;
  if (icon.length <= 16 && /\p{Extended_Pictographic}/u.test(icon) && /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]+$/u.test(icon)) return icon;
  const custom = storedAvatar(icon);
  return custom ? MOBILE_WORKSPACE_AVATAR_PREFIX + custom.id : undefined;
}

export async function mobileWorkspaceAvatar(value: string | undefined, request: AvatarRequest): Promise<MobileResponseResult> {
  const custom = value && storedAvatar(value.trim());
  const missing: MobileResponseResult = { ok: false, error: { code: 'not_found', message: '这张工作区图标已更新或不可用。' } };
  if (!custom || custom.id !== request.imageId || (request.revision && request.revision !== custom.id)) return missing;
  let thumbnail = thumbnails.get(custom.id);
  if (!thumbnail) {
    thumbnail = sharp(Buffer.from(custom.data, 'base64'), { limitInputPixels: 32_000_000 })
      .rotate().resize(144, 144, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    if (thumbnails.size >= 32) thumbnails.delete(thumbnails.keys().next().value!);
    thumbnails.set(custom.id, thumbnail);
  }
  try {
    const bytes = await thumbnail;
    const offset = request.offset ?? 0;
    if (offset < 0 || offset >= bytes.length) return missing;
    return { ok: true, data: { type: 'image', id: custom.id, mimeType: 'image/png', offset, size: bytes.length,
      revision: custom.id, data: bytes.subarray(offset, offset + MOBILE_IMAGE_CHUNK_BYTES).toString('base64') } };
  } catch {
    if (thumbnails.get(custom.id) === thumbnail) thumbnails.delete(custom.id);
    return missing;
  }
}
