import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { MessagingCredentialStore } from '../../../src/main/messaging/credentialStore';

const mock = vi.hoisted(() => ({
  app: { isPackaged: true, getPath: vi.fn<() => string>() },
  dialog: { showMessageBoxSync: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: vi.fn<() => boolean>(),
    encryptString: vi.fn<(value: string) => Buffer>(),
    decryptString: vi.fn<(value: Buffer) => string>(),
    getSelectedStorageBackend: vi.fn()
  }
}));
vi.mock('electron', () => mock);

const platformProperty = Object.getOwnPropertyDescriptor(process, 'platform')!;
let root: string;

function usePlatform(value: string): void {
  Object.defineProperty(process, 'platform', { ...platformProperty, value });
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-keychain-notice-'));
  mock.app.isPackaged = true;
  mock.app.getPath.mockReturnValue(root);
  mock.safeStorage.isEncryptionAvailable.mockReturnValue(true);
  mock.safeStorage.decryptString.mockReturnValue('fixture-credential');
  usePlatform('darwin');
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, 'platform', platformProperty);
  fs.rmSync(root, { recursive: true, force: true });
});

it('explains why a saved channel credential is needed before probing the Keychain, once across features and launches', async () => {
  const { credentialCipher } = await import('../../../src/main/credentialStorage');
  const window = { isDestroyed: () => false, isVisible: () => true } as BrowserWindow;
  const file = path.join(root, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { 'bot:token': 'Zml4dHVyZQ==' } }));
  const store = new MessagingCredentialStore({ file, platform: 'darwin', cipher: credentialCipher('messaging', () => window) });
  expect(await store.resolve('missing')).toBeUndefined();
  expect(mock.dialog.showMessageBoxSync).not.toHaveBeenCalled();
  expect(mock.safeStorage.isEncryptionAvailable).not.toHaveBeenCalled();

  expect(await store.resolve('bot:token')).toEqual({ value: 'fixture-credential', source: 'muster-secure-storage' });
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledExactlyOnceWith(window, expect.objectContaining({
    message: 'Muster 为什么需要访问钥匙串？',
    detail: expect.stringMatching(/消息渠道.*Muster Console Safe Storage/s),
    buttons: ['继续']
  }));
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledBefore(mock.safeStorage.isEncryptionAvailable);

  credentialCipher('github', () => null).isEncryptionAvailable();
  vi.resetModules();
  const nextLaunch = await import('../../../src/main/credentialStorage');
  nextLaunch.credentialCipher('mail', () => null).isEncryptionAvailable();
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledTimes(1);
});

it('explains account and model key access before a packaged Mac decrypts a saved profile', async () => {
  const { credentialCipher } = await import('../../../src/main/credentialStorage');
  const cipher = credentialCipher('account-sync', () => null);
  expect(cipher.decryptString(Buffer.from('encrypted-profile'))).toBe('fixture-credential');
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    detail: expect.stringMatching(/账号凭据.*模型密钥.*Muster Console Safe Storage/s)
  }));
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledBefore(mock.safeStorage.decryptString);
  cipher.isEncryptionAvailable();
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledTimes(1);
});

it('keeps denial from Electron visible to the calling feature', async () => {
  const { credentialCipher } = await import('../../../src/main/credentialStorage');
  mock.safeStorage.isEncryptionAvailable.mockReturnValue(false);
  expect(credentialCipher('github', () => null).isEncryptionAvailable()).toBe(false);
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    detail: expect.stringContaining('GitHub')
  }));
});

it('keeps credential storage available and retries the explanation next launch if the dialog fails', async () => {
  const { credentialCipher } = await import('../../../src/main/credentialStorage');
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mock.dialog.showMessageBoxSync.mockImplementationOnce(() => { throw new Error('dialog unavailable'); });

  expect(credentialCipher('mail', () => null).isEncryptionAvailable()).toBe(true);
  expect(warning).toHaveBeenCalledTimes(1);
  credentialCipher('mail', () => null).isEncryptionAvailable();
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledTimes(1);

  vi.resetModules();
  const nextLaunch = await import('../../../src/main/credentialStorage');
  nextLaunch.credentialCipher('mail', () => null).isEncryptionAvailable();
  expect(mock.dialog.showMessageBoxSync).toHaveBeenCalledTimes(2);
});

it.each(['win32', 'linux', 'unpackaged'])('uses the original cipher for %s', async target => {
  if (target === 'unpackaged') mock.app.isPackaged = false;
  else usePlatform(target);
  const { credentialCipher } = await import('../../../src/main/credentialStorage');
  expect(credentialCipher('github', () => null)).toBe(mock.safeStorage);
  expect(credentialCipher('account-sync', () => null)).toBe(mock.safeStorage);
  expect(mock.dialog.showMessageBoxSync).not.toHaveBeenCalled();
  expect(mock.app.getPath).not.toHaveBeenCalled();
});
