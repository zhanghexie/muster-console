import { Buffer } from 'buffer';
import { MOBILE_IMAGE_CHUNK_BYTES, MOBILE_IMAGE_MAX_BYTES, type MobilePayload } from '@muster/mobile-protocol';
import { ReceivedImages } from '../receivedImages';
import type { ReceivedMediaAction } from '../conversationCache';

const mockWriteBytes = jest.fn((bytes: Uint8Array) => {
  if (bytes.constructor !== Uint8Array) throw new Error('Native bridge requires a Uint8Array');
});
const mockDelete = jest.fn();
let mockSequence = 0;

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///app-cache/' },
  Directory: class {
    exists = false;
    create() {}
  },
  File: class {
    exists = false;
    size = 0;
    readonly uri: string;
    constructor(_directory: unknown, name: string) { this.uri = `file:///app-cache/muster-received-images/${name}`; }
    write(bytes: Uint8Array) { mockWriteBytes(bytes); this.size = bytes.length; this.exists = true; }
    delete() { mockDelete(this.uri); this.exists = false; }
  },
}));
jest.mock('../connection', () => ({ randomHex: () => (++mockSequence).toString(16).padStart(32, '0') }));

const action = {
  type: 'image', target: { kind: 'worker', id: 'worker' }, messageId: 'message', imageId: 'image',
} as const;
const scope = { hostId: 'a'.repeat(32), credentialId: '1'.repeat(32) };
const replacement = { hostId: scope.hostId, credentialId: '2'.repeat(32) };
const storage = () => ({ hasThread: jest.fn(() => true), readMedia: jest.fn(async () => undefined), writeMedia: jest.fn(async () => undefined) });

beforeEach(() => jest.clearAllMocks());

test('assembles chunks in memory and writes one genuine native typed array for the complete preview', async () => {
  const payload = Buffer.alloc(MOBILE_IMAGE_CHUNK_BYTES + 4, 42);
  const request = jest.fn(async ({ offset = 0 }: ReceivedMediaAction): Promise<MobilePayload> => ({
    type: 'image', id: action.imageId, revision: 'fixture', mimeType: 'image/png', offset, size: payload.length,
    data: Buffer.from(payload.subarray(offset, offset + MOBILE_IMAGE_CHUNK_BYTES)).toString('base64'),
  }));
  const cache = storage();
  const images = new ReceivedImages(cache);
  const first = images.load(scope, action, request);
  expect(images.load(scope, action, request)).toBe(first);
  await expect(first).resolves.toMatch(/^file:\/\//);
  expect(request.mock.calls.map(([part]) => [part.offset, part.revision])).toEqual([
    [0, undefined], [MOBILE_IMAGE_CHUNK_BYTES, 'fixture'],
  ]);
  const complete = new Uint8Array(payload);
  expect(mockWriteBytes.mock.calls).toEqual([[complete]]);
  expect(cache.writeMedia).toHaveBeenCalledWith(scope, action, { mimeType: 'image/png', bytes: complete });
  expect(mockDelete).not.toHaveBeenCalled();
  await expect(images.load(scope, action, request)).resolves.toBe(await first);
  expect(request).toHaveBeenCalledTimes(2);
});

test('revocation clears the old credential and a late chunk never creates plaintext or ciphertext', async () => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  const complete = jest.fn(async (image: ReceivedMediaAction): Promise<MobilePayload> => ({
    type: 'image', id: image.imageId, revision: 'fixture', mimeType: 'image/png', offset: 0, size: 1, data: 'Kg==',
  }));
  const removed = await images.load(scope, action, complete);
  const kept = await images.load(replacement, action, complete);
  const partial = { ...action, imageId: 'incomplete' };
  let markSecondPart!: () => void;
  let returnSecondPart!: (part: MobilePayload) => void;
  const writing = new Promise<void>(resolve => { markSecondPart = resolve; });
  const delayed = new Promise<MobilePayload>(resolve => { returnSecondPart = resolve; });
  const load = (image: ReceivedMediaAction) => images.load(scope, image, async ({ offset = 0 }) => {
    if (offset) { markSecondPart(); return delayed; }
    return { type: 'image', id: image.imageId, revision: 'fixture', mimeType: 'image/png', offset,
      size: MOBILE_IMAGE_CHUNK_BYTES + 1, data: Buffer.alloc(MOBILE_IMAGE_CHUNK_BYTES, 42).toString('base64') };
  });
  const rejection = expect(load(partial)).rejects.toThrow('此配对已断开');
  await writing;
  images.forgetScope(scope);
  expect(mockDelete).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith(removed);
  expect(mockDelete).not.toHaveBeenCalledWith(kept);
  await rejection;
  returnSecondPart({ type: 'image', id: partial.imageId, revision: 'fixture', mimeType: 'image/png',
    offset: MOBILE_IMAGE_CHUNK_BYTES, size: MOBILE_IMAGE_CHUNK_BYTES + 1, data: 'Kg==' });

  await expect(images.load(replacement, action, complete)).resolves.toBe(kept);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(mockWriteBytes).toHaveBeenCalledTimes(2);
  expect(cache.writeMedia).toHaveBeenCalledTimes(2);
});

test('thread invalidation removes only its conversation previews and preserves matching workspace avatars', async () => {
  const images = new ReceivedImages(storage());
  const avatar = { type: 'workspaceAvatar', target: { kind: 'agent', id: 'worker' }, imageId: 'same' } as const;
  const agentImage = { ...action, target: avatar.target };
  const request = async ({ imageId }: ReceivedMediaAction): Promise<MobilePayload> => ({
    type: 'image', id: imageId, revision: 'fixture', mimeType: 'image/png', offset: 0, size: 1, data: 'Kg==',
  });
  const kept = await images.load(scope, avatar, request);
  const worker = await images.load(scope, action, request);
  const removed = await images.load(scope, agentImage, request);
  images.forgetThread(scope, agentImage.target);
  expect(mockDelete.mock.calls).toEqual([[removed]]);
  await expect(images.load(scope, agentImage)).rejects.toThrow('电脑离线');
  await expect(images.load(scope, avatar)).resolves.toBe(kept);
  await expect(images.load(scope, action)).resolves.toBe(worker);
});

function remoteChunks(size: number, revisionAt: (offset: number) => string | undefined = () => 'a'.repeat(32)) {
  const payload = Buffer.alloc(size, 42);
  return jest.fn(async ({ imageId, offset = 0 }: ReceivedMediaAction): Promise<MobilePayload> => ({
    type: 'image', id: imageId, mimeType: 'image/png', size, offset, revision: revisionAt(offset),
    data: Buffer.from(payload.subarray(offset, offset + MOBILE_IMAGE_CHUNK_BYTES)).toString('base64'),
  }));
}

test('passive transfer checks the first size and shared budget without restricting a foreground download', async () => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  const signal = new AbortController().signal;
  const tooLarge = remoteChunks(MOBILE_IMAGE_MAX_BYTES);
  const budget = { remainingBytes: 2 * 1024 * 1024 };
  const before = budget.remainingBytes;
  await expect(images.prefetch(scope, action, tooLarge, signal, () => true, budget)).resolves.toBe(false);
  expect(tooLarge.mock.calls.map(([part]) => part.offset)).toEqual([0]);
  expect(budget.remainingBytes).toBe(before - MOBILE_IMAGE_CHUNK_BYTES);
  expect(cache.writeMedia).not.toHaveBeenCalled();
  expect(mockWriteBytes).not.toHaveBeenCalled();

  const smallBudget = { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES - 1 };
  const small = remoteChunks(100);
  await expect(images.prefetch(scope, action, small, signal, () => true, smallBudget)).resolves.toBe(false);
  expect(small).not.toHaveBeenCalled();

  await expect(images.load(scope, action, tooLarge)).resolves.toMatch(/^file:\/\//);
  expect(tooLarge.mock.calls.length).toBeGreaterThan(2);
  expect(mockWriteBytes.mock.calls[0]?.[0].length).toBe(MOBILE_IMAGE_MAX_BYTES);
});

test('passive chunks are stable and fully budgeted before encrypted-only commit', async () => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  const signal = new AbortController().signal;
  const size = MOBILE_IMAGE_CHUNK_BYTES + 37;
  const request = remoteChunks(size);
  const budget = { remainingBytes: size + 10 };
  await expect(images.prefetch(scope, action, request, signal, () => true, budget)).resolves.toBe(true);
  expect(budget.remainingBytes).toBe(10);
  expect(request.mock.calls.map(([part]) => [part.offset, part.revision])).toEqual([[0, undefined], [MOBILE_IMAGE_CHUNK_BYTES, 'a'.repeat(32)]]);
  expect(cache.readMedia).toHaveBeenCalledWith(scope, action, { touch: false });
  expect(cache.writeMedia).toHaveBeenCalledWith(scope, action, { mimeType: 'image/png', bytes: new Uint8Array(Buffer.alloc(size, 42)) },
    expect.any(Function));
  expect(mockWriteBytes).not.toHaveBeenCalled();

  const changed = remoteChunks(size, offset => (offset ? 'b' : 'a').repeat(32));
  const changedAction = { ...action, imageId: 'revision-changed' };
  await expect(images.prefetch(scope, changedAction, changed, signal, () => true, { remainingBytes: size })).resolves.toBe(false);
  const unsizedBudget = { remainingBytes: size - 1 };
  const largerThanBudget = remoteChunks(size);
  await expect(images.prefetch(scope, changedAction, largerThanBudget, signal, () => true, unsizedBudget)).resolves.toBe(false);
  expect(largerThanBudget).toHaveBeenCalledTimes(1);
  const missingRevision = remoteChunks(size, () => undefined);
  await expect(images.prefetch(scope, changedAction, missingRevision, signal, () => true, { remainingBytes: size })).resolves.toBe(false);
  expect(missingRevision).toHaveBeenCalledTimes(1);
  expect(cache.writeMedia).toHaveBeenCalledTimes(1);
  expect(mockWriteBytes).not.toHaveBeenCalled();
});

test.each([
  { mimeType: 'image/svg+xml' },
  { id: 'wrong image' },
  { data: 'duplicate or invalid bytes' },
])('an invalid passive chunk never reaches storage: %j', async alteration => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  const request = jest.fn(async (): Promise<MobilePayload> => ({
    type: 'image', id: action.imageId, mimeType: 'image/png', size: 1, offset: 0, data: 'Kg==',
    ...alteration,
  }));
  await expect(images.prefetch(scope, action, request, new AbortController().signal, () => true,
    { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES })).resolves.toBe(false);
  expect(cache.writeMedia).not.toHaveBeenCalled();
  expect(mockWriteBytes).not.toHaveBeenCalled();
});

test('foreground viewing cancels a pending passive network fetch without waiting for the same image', async () => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  let markStarted!: () => void;
  let deliverLate!: (result: MobilePayload) => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const late = new Promise<MobilePayload>(resolve => { deliverLate = resolve; });
  const passiveRequest = jest.fn(async () => { markStarted(); return late; });
  const signal = new AbortController().signal;
  const prefetch = images.prefetch(scope, action, passiveRequest, signal, () => true, { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES });
  await started;
  const request = remoteChunks(8);
  await expect(images.load(scope, action, request)).resolves.toMatch(/^file:\/\//);
  await expect(prefetch).resolves.toBe(false);
  deliverLate(await remoteChunks(11)(action));
  expect(cache.writeMedia).toHaveBeenCalledTimes(1);
  expect(mockWriteBytes).toHaveBeenCalledTimes(1);
  expect(mockWriteBytes.mock.calls[0]?.[0].length).toBe(8);
});

test('invalidating an exact pairing or target cancels passive downloads while others can finish', async () => {
  const cache = storage();
  const images = new ReceivedImages(cache);
  const controller = new AbortController();
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const waiting = jest.fn(() => { ready(); return new Promise<MobilePayload>(() => {}); });
  const budget = { remainingBytes: MOBILE_IMAGE_CHUNK_BYTES * 3 };
  const removed = images.prefetch(scope, action, waiting, controller.signal, () => true, budget);
  await started;
  images.forgetThread(scope, action.target);
  await expect(removed).resolves.toBe(false);
  await expect(images.prefetch(replacement, action, remoteChunks(16), controller.signal, () => true, budget)).resolves.toBe(true);
  expect(cache.writeMedia).toHaveBeenCalledTimes(1);
  cache.hasThread.mockReturnValue(false);
  const unseen = remoteChunks(7);
  await expect(images.prefetch(scope, action, unseen, controller.signal, () => true, budget)).resolves.toBe(false);
  expect(unseen).not.toHaveBeenCalled();
});
