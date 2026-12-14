import { Buffer } from 'buffer';
import { aesDecryptAsync, aesEncryptAsync, AESSealedData, type AESEncryptionKey } from 'expo-crypto';
import { File, FileMode, type FileHandle } from 'expo-file-system';
import { MOBILE_ATTACHMENT_MAX_FILES, MOBILE_ATTACHMENT_MAX_FILE_BYTES, MOBILE_ATTACHMENT_MAX_TOTAL_BYTES } from '@muster/mobile-protocol';
import { MOBILE_CREDENTIAL_ID } from '@muster/mobile-protocol/wire';
import { t } from './i18n';
import type { MobileDraftAttachment } from './model';

type Metadata = Omit<MobileDraftAttachment, 'uri'>;
type Cipher = { key: AESEncryptionKey; associatedData(part: string): Uint8Array };
const SEALED_BYTES = 28;
const PREFIX_BYTES = 4;
const MANIFEST_LIMIT = 16 * 1024;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
export const ATTACHMENT_DRAFT_MAX_BYTES = PREFIX_BYTES + MANIFEST_LIMIT + SEALED_BYTES * (1 + MOBILE_ATTACHMENT_MAX_FILES) + MOBILE_ATTACHMENT_MAX_TOTAL_BYTES;

function validFiles(value: unknown): value is Metadata[] {
  if (!Array.isArray(value) || value.length > MOBILE_ATTACHMENT_MAX_FILES) return false;
  let total = 0;
  const ids = new Set<string>();
  for (const item of value as Metadata[]) {
    if (!item || typeof item.id !== 'string' || !MOBILE_CREDENTIAL_ID.test(item.id) || ids.has(item.id) ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.length > 255 || item.name === '.' || item.name === '..' ||
        /[/\\\u0000-\u001f\u007f]/.test(item.name) || typeof item.mimeType !== 'string' || item.mimeType.length > 160 ||
        !MIME.test(item.mimeType) || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > MOBILE_ATTACHMENT_MAX_FILE_BYTES) return false;
    ids.add(item.id);
    total += item.size;
  }
  return total <= MOBILE_ATTACHMENT_MAX_TOTAL_BYTES;
}

function encodeManifest(files: readonly Metadata[]): Uint8Array {
  return Uint8Array.from(Buffer.from(JSON.stringify({ version: 1, files })));
}

function recordSize(manifestSize: number, files: readonly Metadata[]): number {
  return PREFIX_BYTES + manifestSize + SEALED_BYTES + files.reduce((total, item) => total + item.size + SEALED_BYTES, 0);
}

export const EMPTY_ATTACHMENT_DRAFT_BYTES = recordSize(encodeManifest([]).length, []);

export function prepareAttachmentDraft(attachments: readonly MobileDraftAttachment[]) {
  if (!validFiles(attachments) || attachments.some(item => typeof item.uri !== 'string' || !/^(?:file|content):\/\//.test(item.uri))) {
    throw new Error(t('附件草稿无效。每条最多 8 个附件，单个 16 MiB，总计 32 MiB。'));
  }
  const files = attachments.map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size }));
  const manifest = encodeManifest(files);
  return { manifest, files, size: recordSize(manifest.length, files) };
}

function readExact(handle: FileHandle, size: number): Uint8Array {
  const bytes = handle.readBytes(size);
  if (bytes.length !== size) throw new Error(t('附件数据不完整。'));
  return bytes;
}

export function readAttachmentSource(attachment: MobileDraftAttachment): Uint8Array {
  const file = new File(attachment.uri);
  if (!file.exists || file.size !== attachment.size) throw new Error(t('无法读取「{{name}}」，请重新添加。', { name: attachment.name }));
  const handle = file.open(FileMode.ReadOnly);
  try {
    const bytes = readExact(handle, attachment.size);
    if (file.size !== attachment.size) throw new Error(t('「{{name}}」已变更，请重新添加。', { name: attachment.name }));
    return bytes;
  } finally { handle.close(); }
}

async function seal(data: Uint8Array, cipher: Cipher, part: string): Promise<Uint8Array> {
  const sealed = await aesEncryptAsync(data, cipher.key, { additionalData: cipher.associatedData(part) });
  const bytes = await sealed.combined();
  if (bytes.length !== data.length + SEALED_BYTES) throw new Error(t('无法加密附件草稿。'));
  return bytes;
}

async function unseal(data: Uint8Array, cipher: Cipher, part: string): Promise<Uint8Array> {
  return aesDecryptAsync(AESSealedData.fromCombined(data), cipher.key, { additionalData: cipher.associatedData(part) });
}

export async function openAttachmentDraft(file: File, cipher: Cipher) {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const prefix = readExact(handle, PREFIX_BYTES);
    const manifestSize = new DataView(prefix.buffer, prefix.byteOffset).getUint32(0);
    if (!manifestSize || manifestSize > MANIFEST_LIMIT) throw new Error(t('附件清单无效。'));
    const manifest = await unseal(readExact(handle, manifestSize + SEALED_BYTES), cipher, 'manifest');
    const { version, files } = JSON.parse(Buffer.from(manifest).toString('utf8'));
    if (version !== 1 || !validFiles(files) || file.size !== recordSize(manifestSize, files)) throw new Error(t('附件清单无效。'));
    let offset = PREFIX_BYTES + manifestSize + SEALED_BYTES;
    const positions = new Map(files.map(item => {
      const position = offset;
      offset += item.size + SEALED_BYTES;
      return [item.id, position] as const;
    }));
    return {
      files,
      read(item: Metadata): Promise<Uint8Array> {
        const position = positions.get(item.id);
        if (position === undefined) throw new Error(t('附件清单无效。'));
        handle.offset = position;
        return unseal(readExact(handle, item.size + SEALED_BYTES), cipher, item.id);
      },
      close: () => handle.close(),
    };
  } catch (error) {
    handle.close();
    throw error;
  }
}

export async function writeAttachmentRecord(file: File, draft: ReturnType<typeof prepareAttachmentDraft>, cipher: Cipher,
  load: (item: Metadata, index: number) => Promise<Uint8Array>): Promise<void> {
  const manifest = await seal(draft.manifest, cipher, 'manifest');
  const prefix = new Uint8Array(PREFIX_BYTES);
  new DataView(prefix.buffer).setUint32(0, draft.manifest.length);
  file.create();
  const handle = file.open(FileMode.WriteOnly);
  try {
    handle.writeBytes(prefix);
    handle.writeBytes(manifest);
    for (const [index, item] of draft.files.entries()) {
      const bytes = await load(item, index);
      if (bytes.length !== item.size) throw new Error(t('附件数据不完整。'));
      handle.writeBytes(await seal(bytes, cipher, item.id));
    }
  } finally { handle.close(); }
}
