import { Buffer } from 'buffer';
import { getRandomBytes } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync, UIImagePickerPreferredAssetRepresentationMode } from 'expo-image-picker';
import { MOBILE_ATTACHMENT_CHUNK_BYTES, type MobileAttachmentLimits, type MobileTarget, type MobileUploadAction } from '@muster/mobile-protocol';
import { t } from './i18n';
import type { MobileDraftAttachment } from './model';

export type AttachmentSource = 'camera' | 'photos' | 'files';

const imageMimeTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml',
};

export function attachmentSizeLabel(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${Number((size / (1024 * 1024)).toFixed(1))} MB`;
}

export async function pickAttachments(source: AttachmentSource, remaining: number): Promise<MobileDraftAttachment[]> {
  let items: { uri: string; name?: string | null; mimeType?: string | null }[];
  if (source === 'files') {
    const picked = await getDocumentAsync({ type: '*/*', multiple: remaining > 1, copyToCacheDirectory: true });
    if (picked.canceled) return [];
    items = picked.assets;
  } else {
    if (source === 'camera') {
      const permission = await requestCameraPermissionsAsync();
      if (!permission.granted) throw new Error(t('请在系统设置中允许 Muster 使用相机，或从相册添加图片。'));
    }
    const picked = source === 'camera'
      ? await launchCameraAsync({ mediaTypes: ['images'] }).catch(() => {
        throw new Error(t('无法打开相机。请尝试从相册添加图片。'));
      })
      : await launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: remaining > 1,
        selectionLimit: remaining, preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Compatible });
    if (picked.canceled) return [];
    items = picked.assets.map(item => ({ uri: item.uri, name: item.fileName, mimeType: item.mimeType }));
  }
  return draftFiles(items, source);
}

export function draftFiles(items: readonly { uri: string; name?: string | null; mimeType?: string | null }[], source: AttachmentSource) {
  return items.map((item, index) => {
    const file = new File(item.uri);
    const fallback = source === 'files' ? t('文件-{{n}}', { n: index + 1 }) : t('图片-{{n}}.jpg', { n: index + 1 });
    const normalizedName = (item.name || file.name || fallback).replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim().slice(0, 160);
    const name = !normalizedName || normalizedName === '.' || normalizedName === '..' ? fallback : normalizedName;
    if (!file.exists || !Number.isSafeInteger(file.size) || file.size <= 0) {
      throw new Error(t('无法读取「{{name}}」，请在手机上重新选择文件。', { name }));
    }
    const providedType = (item.mimeType || file.type || '').toLowerCase();
    const knownImage = imageMimeTypes[name.split('.').at(-1)?.toLowerCase() ?? ''];
    const mimeType = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(providedType) && providedType.length <= 127 &&
      providedType !== 'application/octet-stream' ? providedType : knownImage || (source === 'files' ? 'application/octet-stream' : 'image/jpeg');
    return { id: Buffer.from(getRandomBytes(16)).toString('hex'), uri: item.uri, name, mimeType, size: file.size };
  });
}

export function attachmentIssue(attachments: readonly MobileDraftAttachment[], limits: MobileAttachmentLimits, acceptsImages: boolean): string | undefined {
  if (attachments.length > limits.maxFiles) return t('最多添加 {{n}} 个附件，请减少文件数量。', { n: limits.maxFiles });
  const tooLarge = attachments.find(file => file.size > limits.maxFileBytes);
  if (tooLarge) return t('「{{name}}」超过单个文件的 {{size}} 限制。', { name: tooLarge.name, size: attachmentSizeLabel(limits.maxFileBytes) });
  if (attachments.reduce((size, file) => size + file.size, 0) > limits.maxTotalBytes) {
    return t('附件总量不能超过 {{size}}。', { size: attachmentSizeLabel(limits.maxTotalBytes) });
  }
  if (!acceptsImages && attachments.some(file => file.mimeType.startsWith('image/'))) return t('当前模型不支持图片。请移除图片或切换模型。');
  return undefined;
}

export function attachmentDraftPreviewsAvailable(attachments: readonly MobileDraftAttachment[]): boolean {
  try {
    return attachments.every(draft => {
      const file = new File(draft.uri);
      return file.exists && file.size === draft.size;
    });
  } catch {
    return false;
  }
}

export async function uploadAttachment(draft: MobileDraftAttachment, target: MobileTarget, send: (upload: MobileUploadAction) => Promise<void>): Promise<void> {
  const file = new File(draft.uri);
  if (!file.exists || file.size !== draft.size) throw new Error(t('「{{name}}」已变更，请重新添加。', { name: draft.name }));
  const handle = file.open();
  try {
    let offset = 0;
    while (offset < draft.size) {
      const length = Math.min(MOBILE_ATTACHMENT_CHUNK_BYTES, draft.size - offset);
      const bytes = handle.readBytes(length);
      if (bytes.length !== length) throw new Error(t('无法读取「{{name}}」，请重新添加。', { name: draft.name }));
      await send({ type: 'upload', target, fileId: draft.id, name: draft.name, mimeType: draft.mimeType,
        size: draft.size, offset, data: Buffer.from(bytes).toString('base64') });
      offset += bytes.length;
    }
  } finally { handle.close(); }
}
