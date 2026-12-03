import type { MobileInvite } from '@muster/mobile-protocol/wire';
import { forgetHost, markHostRevoked, readHosts, saveHost } from '../credentials';

const mockStorage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
  getItemAsync: async (key: string) => mockStorage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockStorage.set(key, value); },
  setItem: (key: string, value: string) => { mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));

const saved: MobileInvite = {
  host: { id: 'a'.repeat(32), name: '验收桌面', platform: 'darwin' }, credentialId: 'b'.repeat(32),
  secret: 'c'.repeat(64), endpoints: ['https://signals.example.test/mobile/v1/connect'],
};

beforeEach(() => mockStorage.clear());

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
