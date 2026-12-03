import { Buffer } from 'buffer';
import { MOBILE_IMAGE_CHUNK_BYTES, type MobileAction, type MobilePayload } from '@muster/mobile-protocol';
import { ReceivedImages } from '../receivedImages';

const mockWriteBytes = jest.fn((bytes: Uint8Array) => {
  if (bytes.constructor !== Uint8Array) throw new Error('Native bridge requires a Uint8Array');
});
const mockClose = jest.fn();
const mockDelete = jest.fn();

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///app-cache/' },
  Directory: class {
    exists = false;
    create() {}
  },
  File: class {
    exists = true;
    uri = 'file:///app-cache/muster-received-images/image.png';
    create() {}
    open() { return { writeBytes: mockWriteBytes, close: mockClose }; }
    delete() { mockDelete(); this.exists = false; }
  },
}));
jest.mock('../connection', () => ({ randomHex: () => 'a'.repeat(32) }));

const action = {
  type: 'image', target: { kind: 'worker', id: 'worker' }, messageId: 'message', imageId: 'image',
} as const;
type ImageAction = Extract<MobileAction, { type: 'image' | 'workspaceAvatar' }>;

beforeEach(() => jest.clearAllMocks());

test('writes genuine native typed arrays across chunks and reuses the cached image', async () => {
  const payload = Buffer.alloc(MOBILE_IMAGE_CHUNK_BYTES + 4, 42);
  const request = jest.fn(async ({ offset = 0 }: ImageAction): Promise<MobilePayload> => ({
    type: 'image', id: action.imageId, revision: 'fixture', mimeType: 'image/png', offset, size: payload.length,
    data: Buffer.from(payload.subarray(offset, offset + MOBILE_IMAGE_CHUNK_BYTES)).toString('base64'),
  }));
  const images = new ReceivedImages();
  const first = images.load('host/worker/message/image', action, request);
  expect(images.load('host/worker/message/image', action, request)).toBe(first);
  await expect(first).resolves.toMatch(/^file:\/\//);
  expect(request.mock.calls.map(([part]) => [part.offset, part.revision])).toEqual([
    [0, undefined], [MOBILE_IMAGE_CHUNK_BYTES, 'fixture'],
  ]);
  expect(mockWriteBytes.mock.calls.map(([bytes]) => bytes.length)).toEqual([MOBILE_IMAGE_CHUNK_BYTES, 4]);
  expect(mockWriteBytes.mock.calls[1][0]).toEqual(Uint8Array.of(42, 42, 42, 42));
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(mockDelete).not.toHaveBeenCalled();
  await expect(images.load('host/worker/message/image', action, request)).resolves.toBe(await first);
  expect(request).toHaveBeenCalledTimes(2);
});
