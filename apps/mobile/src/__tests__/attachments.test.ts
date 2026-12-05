/// <reference types="jest" />

import { Buffer } from 'buffer';
import { MOBILE_ATTACHMENT_CHUNK_BYTES, type MobileUploadAction } from '@muster/mobile-protocol';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { launchCameraAsync, launchImageLibraryAsync, PermissionStatus, requestCameraPermissionsAsync } from 'expo-image-picker';
import { attachmentDraftPreviewsAvailable, pickAttachments, uploadAttachment } from '../attachments';
import type { MobileDraftAttachment } from '../model';

jest.mock('expo-crypto', () => ({ getRandomBytes: (length: number) => new Uint8Array(length).fill(17) }));
jest.mock('expo-file-system', () => ({ File: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  launchCameraAsync: jest.fn(), launchImageLibraryAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn(),
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

test('identifies missing or truncated draft previews without opening file contents', () => {
  const draft: MobileDraftAttachment = { id: '18'.repeat(16), uri: 'file:///cache/draft.txt', name: 'draft.txt', mimeType: 'text/plain', size: 12 };
  const open = jest.fn();
  jest.mocked(File).mockImplementationOnce(() => ({ exists: true, size: 12, open }) as unknown as File)
    .mockImplementationOnce(() => ({ exists: false, size: 0, open }) as unknown as File)
    .mockImplementationOnce(() => ({ exists: true, size: 7, open }) as unknown as File);
  expect(attachmentDraftPreviewsAvailable([])).toBe(true);
  expect(attachmentDraftPreviewsAvailable([draft])).toBe(true);
  expect(attachmentDraftPreviewsAvailable([draft])).toBe(false);
  expect(attachmentDraftPreviewsAvailable([draft])).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

test('native pickers select compatible images and cached files without reading their content', async () => {
  const open = jest.fn();
  jest.mocked(File).mockImplementation(() => ({ exists: true, size: 24, type: '', open }) as unknown as File);
  jest.mocked(launchImageLibraryAsync).mockResolvedValueOnce({ canceled: false, assets: [{
    uri: 'file:///cache/image.png', fileName: '发给桌面的图.png', width: 16, height: 16,
  }] });
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [{
    uri: 'file:///cache/document.pdf', name: '说明.pdf', mimeType: 'application/pdf', lastModified: 0,
  }] }).mockResolvedValueOnce({ canceled: true, assets: null });

  await expect(pickAttachments('photos', 2)).resolves.toEqual([
    { id: '11'.repeat(16), uri: 'file:///cache/image.png', name: '发给桌面的图.png', mimeType: 'image/png', size: 24 },
  ]);
  expect(launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ['images'], selectionLimit: 2, preferredAssetRepresentationMode: 'compatible' }));
  await expect(pickAttachments('files', 1)).resolves.toEqual([
    { id: '11'.repeat(16), uri: 'file:///cache/document.pdf', name: '说明.pdf', mimeType: 'application/pdf', size: 24 },
  ]);
  expect(getDocumentAsync).toHaveBeenCalledWith({ type: '*/*', multiple: false, copyToCacheDirectory: true });
  await expect(pickAttachments('files', 1)).resolves.toEqual([]);
  expect(open).not.toHaveBeenCalled();
});

test('camera asks for permission, preserves cancellation, and prepares a captured image for the existing upload', async () => {
  const open = jest.fn();
  jest.mocked(File).mockImplementation(() => ({ exists: true, size: 75, name: '现场.jpg', type: '', open }) as unknown as File);
  const granted = { status: PermissionStatus.GRANTED, expires: 'never' as const, granted: true, canAskAgain: true };
  jest.mocked(requestCameraPermissionsAsync)
    .mockResolvedValueOnce({ ...granted, status: PermissionStatus.DENIED, granted: false })
    .mockResolvedValue(granted);
  jest.mocked(launchCameraAsync)
    .mockResolvedValueOnce({ canceled: true, assets: null })
    .mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///capture.jpg', width: 16, height: 16 }] })
    .mockRejectedValueOnce(new Error('Camera unavailable'));

  await expect(pickAttachments('camera', 1)).rejects.toThrow('请在系统设置中允许 Muster 使用相机');
  expect(launchCameraAsync).not.toHaveBeenCalled();
  await expect(pickAttachments('camera', 1)).resolves.toEqual([]);
  await expect(pickAttachments('camera', 1)).resolves.toEqual([
    { id: '11'.repeat(16), uri: 'file:///capture.jpg', name: '现场.jpg', mimeType: 'image/jpeg', size: 75 },
  ]);
  await expect(pickAttachments('camera', 1)).rejects.toThrow('无法打开相机。请尝试从相册添加图片。');
  expect(launchCameraAsync).toHaveBeenCalledWith({ mediaTypes: ['images'] });
  expect(open).not.toHaveBeenCalled();
});

test('uploads exact bounded file chunks and closes the read handle after a failed request', async () => {
  const size = MOBILE_ATTACHMENT_CHUNK_BYTES + 3;
  const contents = new Uint8Array(size).fill(27);
  contents.set([1, 2, 3], size - 3);
  const draft: MobileDraftAttachment = { id: '18'.repeat(16), uri: 'file:///data.txt', name: 'data.txt', mimeType: 'text/plain', size };
  const close = jest.fn();
  let cursor = 0;
  const readBytes = jest.fn((length: number) => {
    const result = contents.subarray(cursor, cursor + length);
    cursor += length;
    return result;
  });
  jest.mocked(File).mockImplementation(() => ({ exists: true, size, open: () => ({ close, readBytes }) }) as unknown as File);
  const send = jest.fn<Promise<void>, [MobileUploadAction]>().mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('连接中断'));
  const target = { kind: 'worker', id: 'approved-worker' } as const;

  await expect(uploadAttachment(draft, target, send)).rejects.toThrow('连接中断');
  expect(readBytes.mock.calls).toEqual([[MOBILE_ATTACHMENT_CHUNK_BYTES], [3]]);
  expect(send.mock.calls.map(([action]) => [action.target, action.fileId, action.offset])).toEqual([
    [target, draft.id, 0], [target, draft.id, MOBILE_ATTACHMENT_CHUNK_BYTES],
  ]);
  expect(send.mock.calls[1][0].data).toBe(Buffer.from([1, 2, 3]).toString('base64'));
  expect(close).toHaveBeenCalledTimes(1);
});
