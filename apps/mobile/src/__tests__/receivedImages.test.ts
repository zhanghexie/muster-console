import { Buffer } from 'buffer';
import { MOBILE_IMAGE_CHUNK_BYTES, type MobileAction, type MobilePayload } from '@muster/mobile-protocol';
import { ReceivedImages } from '../receivedImages';

const mockWriteBytes = jest.fn((bytes: Uint8Array) => {
  if (bytes.constructor !== Uint8Array) throw new Error('Native bridge requires a Uint8Array');
});
const mockClose = jest.fn();
const mockDelete = jest.fn();
let mockSequence = 0;

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///app-cache/' },
  Directory: class {
    exists = false;
    create() {}
  },
  File: class {
    exists = true;
    readonly uri: string;
    constructor(_directory: unknown, name: string) { this.uri = `file:///app-cache/muster-received-images/${name}`; }
    create() {}
    open() { return { writeBytes: mockWriteBytes, close: mockClose }; }
    delete() { mockDelete(this.uri); this.exists = false; }
  },
}));
jest.mock('../connection', () => ({ randomHex: () => (++mockSequence).toString(16).padStart(32, '0') }));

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

test('revocation deletes cached and partially downloaded images for exactly the old credential', async () => {
  const images = new ReceivedImages();
  const revoked = { hostId: 'a'.repeat(32), credentialId: '1'.repeat(32) };
  const replacement = { hostId: revoked.hostId, credentialId: '2'.repeat(32) };
  const key = (scope: typeof revoked, image: ImageAction) => JSON.stringify([scope.hostId, scope.credentialId, image]);
  const complete = jest.fn(async (image: ImageAction): Promise<MobilePayload> => ({
    type: 'image', id: image.imageId, revision: 'fixture', mimeType: 'image/png', offset: 0, size: 1, data: 'Kg==',
  }));
  const removed = await images.load(key(revoked, action), action, complete);
  const kept = await images.load(key(replacement, action), action, complete);
  const partial = { ...action, imageId: 'incomplete' };
  let markSecondPart!: () => void;
  let returnSecondPart!: (part: MobilePayload) => void;
  const writing = new Promise<void>(resolve => { markSecondPart = resolve; });
  const delayed = new Promise<MobilePayload>(resolve => { returnSecondPart = resolve; });
  const load = (image: ImageAction) => images.load(key(revoked, image), image, async ({ offset = 0 }) => {
    if (offset) { markSecondPart(); return delayed; }
    return { type: 'image', id: image.imageId, revision: 'fixture', mimeType: 'image/png', offset,
      size: MOBILE_IMAGE_CHUNK_BYTES + 1, data: Buffer.alloc(MOBILE_IMAGE_CHUNK_BYTES, 42).toString('base64') };
  });
  const rejection = expect(load(partial)).rejects.toThrow('此配对已断开');
  await writing;
  images.forgetScope(revoked);
  // Both files are gone even while the desktop's second response is pending.
  expect(mockDelete).toHaveBeenCalledTimes(2);
  expect(mockDelete).toHaveBeenCalledWith(removed);
  expect(mockDelete).not.toHaveBeenCalledWith(kept);
  await rejection;
  returnSecondPart({ type: 'image', id: partial.imageId, revision: 'fixture', mimeType: 'image/png',
    offset: MOBILE_IMAGE_CHUNK_BYTES, size: MOBILE_IMAGE_CHUNK_BYTES + 1, data: 'Kg==' });

  await expect(images.load(key(replacement, action), action, complete)).resolves.toBe(kept);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(mockWriteBytes).toHaveBeenCalledTimes(3);
  expect(mockClose).toHaveBeenCalledTimes(3);
});
