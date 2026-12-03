import * as SecureStore from 'expo-secure-store';
import { formatMobileInvite, parseMobileInvite, type MobileInvite } from '@muster/mobile-protocol/wire';

const INDEX = 'muster.mobile.hosts.v1';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'com.muster.mobile.hosts',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
};
const keyFor = (id: string) => 'muster.mobile.host.' + id;

async function hostIds(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(INDEX, OPTIONS);
  if (!raw) return [];
  const saved: unknown = JSON.parse(raw);
  if (!Array.isArray(saved) || !saved.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))) {
    throw new Error('无法读取本机设备目录。');
  }
  return [...new Set(saved)];
}

let update = Promise.resolve();
function serialize(work: () => Promise<void>): Promise<void> {
  const next = update.then(work);
  update = next.catch(() => {});
  return next;
}

export async function readHosts(): Promise<MobileInvite[]> {
  const ids = await hostIds();
  const results = await Promise.all(ids.map(async id => {
    const value = await SecureStore.getItemAsync(keyFor(id), OPTIONS);
    const invite = value && parseMobileInvite(value);
    return invite && invite.host.id === id ? invite : undefined;
  }));
  return results.filter((item): item is MobileInvite => !!item);
}

export function saveHost(invite: MobileInvite): Promise<void> {
  return serialize(async () => {
    const id = invite.host.id;
    const ids = await hostIds();
    await SecureStore.setItemAsync(keyFor(id), formatMobileInvite(invite), OPTIONS);
    if (!ids.includes(id)) await SecureStore.setItemAsync(INDEX, JSON.stringify([...ids, id]), OPTIONS);
  });
}

export function forgetHost(id: string): Promise<void> {
  return serialize(async () => {
    const ids = await hostIds();
    await SecureStore.deleteItemAsync(keyFor(id), OPTIONS);
    await SecureStore.setItemAsync(INDEX, JSON.stringify(ids.filter(other => other !== id)), OPTIONS);
  });
}
