import type { MobileInvite } from '@muster/mobile-protocol/wire';
import { forgetHost, markHostRevoked, readHosts, saveHost, updateHostSignalRoutes } from '../credentials';

const mockStorage = new Map<string, string>();
const mockSetItemAsync = jest.fn(async (key: string, value: string) => { mockStorage.set(key, value); });
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
  getItemAsync: async (key: string) => mockStorage.get(key) ?? null,
  setItemAsync: (key: string, value: string) => mockSetItemAsync(key, value),
  setItem: (key: string, value: string) => { mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));

const saved: MobileInvite = {
  host: { id: 'a'.repeat(32), name: '验收桌面', platform: 'darwin' }, credentialId: 'b'.repeat(32),
  secret: 'c'.repeat(64), endpoints: ['https://signals.example.test/mobile/v1/connect'],
};

beforeEach(() => {
  mockStorage.clear();
  mockSetItemAsync.mockClear();
});

test('revoked credentials stay unavailable across reads and an explicit new pairing is restored', async () => {
  await saveHost(saved);
  expect(await readHosts()).toMatchObject([saved]);
  markHostRevoked(saved);
  expect(await readHosts()).toEqual([]);
  const next = { ...saved, credentialId: 'd'.repeat(32) };
  await saveHost(next);
  expect(await readHosts()).toMatchObject([next]);
  await forgetHost(saved.host.id, saved.credentialId);
  expect(await readHosts()).toMatchObject([next]);
});

test('updates only the saved routes and leaves identical or oversized invites alone', async () => {
  await saveHost(saved);
  mockSetItemAsync.mockClear();
  await updateHostSignalRoutes(saved);
  expect(mockSetItemAsync).not.toHaveBeenCalled();

  const current = { ...saved, endpoints: [...saved.endpoints, 'https://new.example.test/mobile/v1/connect'],
    stunUrls: ['stun:stun.example.test:3478'] };
  await updateHostSignalRoutes(current);
  expect(await readHosts()).toMatchObject([current]);
  expect(mockSetItemAsync).toHaveBeenCalledTimes(1);

  const oversized = Array.from({ length: 8 }, (_, i) => `https://${'large.'.repeat(90)}host${i}.test/mobile/v1/connect`);
  await updateHostSignalRoutes({ ...current, endpoints: oversized });
  expect(await readHosts()).toMatchObject([current]);
  expect(mockSetItemAsync).toHaveBeenCalledTimes(1);
});

test('delayed route writes cannot resurrect removed or replaced credentials', async () => {
  await saveHost(saved);
  let release!: () => void;
  let writing!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { writing = resolve; });
  mockSetItemAsync.mockImplementationOnce(async (key, value) => {
    writing();
    await held;
    mockStorage.set(key, value);
  });
  const route = { ...saved, endpoints: ['https://first.example.test/mobile/v1/connect'] };
  const inFlight = updateHostSignalRoutes(route);
  await started;
  const removed = forgetHost(saved.host.id);
  const stale = updateHostSignalRoutes({ ...route, endpoints: ['https://stale.example.test/mobile/v1/connect'] });
  release();
  await Promise.all([inFlight, removed, stale]);
  expect(await readHosts()).toEqual([]);

  const replacement = { ...saved, secret: 'e'.repeat(64) };
  await saveHost(replacement);
  await updateHostSignalRoutes(route);
  expect(await readHosts()).toMatchObject([replacement]);
  markHostRevoked(replacement);
  mockSetItemAsync.mockClear();
  await updateHostSignalRoutes({ ...route, secret: replacement.secret });
  expect(mockSetItemAsync).not.toHaveBeenCalled();
  expect(await readHosts()).toEqual([]);
});
