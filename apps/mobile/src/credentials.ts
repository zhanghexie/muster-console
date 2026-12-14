import * as SecureStore from 'expo-secure-store';
import { formatMobileInvite, parseMobileInvite, type MobileInvite } from '@muster/mobile-protocol/wire';
import { t } from './i18n';

const INDEX = 'muster.mobile.hosts.v1';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'com.muster.mobile.hosts',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
};
const keyFor = (id: string) => 'muster.mobile.host.' + id;
const revokedKeyFor = (id: string) => 'muster.mobile.revoked.' + id;

async function hostIds(): Promise<string[]> {
  const raw = await SecureStore.getItemAsync(INDEX, OPTIONS);
  if (!raw) return [];
  const saved: unknown = JSON.parse(raw);
  if (!Array.isArray(saved) || !saved.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))) {
    throw new Error(t('无法读取本机设备目录。'));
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
    const [value, revoked] = await Promise.all([
      SecureStore.getItemAsync(keyFor(id), OPTIONS), SecureStore.getItemAsync(revokedKeyFor(id), OPTIONS)
    ]);
    const invite = value && parseMobileInvite(value);
    return invite && invite.host.id === id && invite.credentialId !== revoked ? invite : undefined;
  }));
  return results.filter((item): item is MobileInvite => !!item);
}

export function markHostRevoked(invite: MobileInvite): void {
  // Write before async cache cleanup. The marker is keyed by host and its
  // value belongs to this credential, so a concurrent re-pair stays valid.
  SecureStore.setItem(revokedKeyFor(invite.host.id), invite.credentialId, OPTIONS);
}

export function saveHost(invite: MobileInvite): Promise<void> {
  return serialize(async () => {
    const id = invite.host.id;
    const ids = await hostIds();
    await SecureStore.setItemAsync(keyFor(id), formatMobileInvite(invite), OPTIONS);
    if (!ids.includes(id)) await SecureStore.setItemAsync(INDEX, JSON.stringify([...ids, id]), OPTIONS);
  });
}

export function updateHostSignalRoutes(invite: MobileInvite): Promise<void> {
  return serialize(async () => {
    const id = invite.host.id;
    if (!(await hostIds()).includes(id)) return;
    const key = keyFor(id);
    const raw = await SecureStore.getItemAsync(key, OPTIONS);
    const stored = raw && parseMobileInvite(raw);
    if (!stored || stored.host.id !== id || stored.credentialId !== invite.credentialId || stored.secret !== invite.secret) return;
    const updated = formatMobileInvite({ ...stored, endpoints: invite.endpoints, stunUrls: invite.stunUrls });
    if (updated === raw || !parseMobileInvite(updated)) return;
    if (await SecureStore.getItemAsync(revokedKeyFor(id), OPTIONS) === stored.credentialId) return;
    await SecureStore.setItemAsync(key, updated, OPTIONS);
  });
}

export function forgetHost(id: string, expectedCredentialId?: string): Promise<void> {
  return serialize(async () => {
    const ids = await hostIds();
    if (expectedCredentialId) {
      const value = await SecureStore.getItemAsync(keyFor(id), OPTIONS);
      if (!value || parseMobileInvite(value)?.credentialId !== expectedCredentialId) return;
    }
    await SecureStore.deleteItemAsync(keyFor(id), OPTIONS);
    await SecureStore.setItemAsync(INDEX, JSON.stringify(ids.filter(other => other !== id)), OPTIONS);
    await SecureStore.deleteItemAsync(revokedKeyFor(id), OPTIONS).catch(() => {});
  });
}
