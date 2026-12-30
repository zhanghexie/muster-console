import { existsSync } from 'node:fs';
import { app, dialog, safeStorage, type BrowserWindow } from 'electron';
import { t } from '../shared/i18n';
import { writeTextAtomicSync } from './atomicJson';
import { userDataStorage } from './runtimeKernel/storageRootResolver';

type CredentialFeature = 'github' | 'messaging' | 'mail' | 'extension-image' | 'mobile-rendezvous' | 'account-sync' | 'ssh-workspace';
export type CredentialCipher = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString' | 'getSelectedStorageBackend'>;

const noticeFile = 'mac-keychain-notice-v1';
let noticeHandled = false;

function explainKeychainAccess(feature: CredentialFeature, getWindow: () => BrowserWindow | null): void {
  if (noticeHandled) return;
  noticeHandled = true;

  try {
    const file = userDataStorage(app.getPath('userData')).file(noticeFile);
    if (existsSync(file)) return;

    const messages: Record<CredentialFeature, string> = {
      github: t('Muster 正在读取或保存 GitHub 登录凭据。'),
      messaging: t('Muster 正在读取或保存消息渠道的登录凭据。'),
      mail: t('Muster 正在读取或保存邮箱登录凭据。'),
      'extension-image': t('Muster 正在读取或保存扩展的图片服务密钥。'),
      'account-sync': t('Muster 正在读取或保存账号凭据和受保护的模型密钥。'),
      'ssh-workspace': t('Muster 正在读取或保存远端工作台的网页访问凭据。'),
      'mobile-rendezvous': t('Muster 正在读取或保存手机公网信令密钥。')
    };
    const options: Electron.MessageBoxOptions = {
      type: 'info',
      message: t('Muster 为什么需要访问钥匙串？'),
      detail: [
        messages[feature],
        t('macOS 可能会询问是否允许访问「Muster Console Safe Storage」。这是 Muster 在钥匙串中的专用条目，里面的密钥用于保护保存在这台 Mac 上的凭据。'),
        t('这项授权只针对这个钥匙串条目。如果系统要求输入密码，请在 macOS 的授权窗口中输入。')
      ].join('\n\n'),
      buttons: [t('继续')]
    };
    const window = getWindow();
    if (window && !window.isDestroyed() && window.isVisible()) dialog.showMessageBoxSync(window, options);
    else dialog.showMessageBoxSync(options);
    writeTextAtomicSync(file, 'seen\n');
  } catch (error) {
    console.warn('[credential-storage] Could not show or save the keychain explanation', error);
  }
}

/** Electron may access the macOS Keychain even during the availability check. */
export function credentialCipher(feature: CredentialFeature, getWindow: () => BrowserWindow | null): CredentialCipher {
  if (process.platform !== 'darwin' || !app.isPackaged) return safeStorage;
  const explain = () => explainKeychainAccess(feature, getWindow);
  return {
    isEncryptionAvailable: () => { explain(); return safeStorage.isEncryptionAvailable(); },
    encryptString: value => { explain(); return safeStorage.encryptString(value); },
    decryptString: value => { explain(); return safeStorage.decryptString(value); },
    getSelectedStorageBackend: () => safeStorage.getSelectedStorageBackend()
  };
}
