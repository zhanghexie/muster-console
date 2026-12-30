import { randomUUID } from 'node:crypto';
import { BrowserWindow, session } from 'electron';
import { sshAddress, type SshWorkspaceTarget } from '../../shared/sshWorkspace';
import { TOKEN_COOKIE_NAME } from '../../shared/wsProtocol';
import { t } from '../../shared/i18n';
import { PRODUCT_NAME_ZH } from '../../shared/productIdentity';
import { LINK_HEADER, type WorkspaceBridge } from './bridge';
import type { RemoteView } from './service';
import { SshNotice } from './profiles';

/** Blocks, among other things, the web shim's dev-server fallback on local port 7950. */
export function allowedRequest(origin: string, target: string): boolean {
  const url = URL.parse(target);
  if (!url || url.username || url.password) return false;
  if (url.protocol === 'data:' || url.protocol === 'blob:') return true;
  return url.origin === origin || (url.origin === origin.replace('http:', 'ws:') && url.pathname === '/ws');
}

/** The bundled web client handles remote data without desktop privileges or a preload. */
export function createRemoteView(bridge: WorkspaceBridge, profile: SshWorkspaceTarget, closed: () => void): RemoteView {
  const { origin, windowKey, cookie } = bridge;
  const isolated = session.fromPartition('ssh-' + randomUUID(), { cache: false });
  isolated.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: !allowedRequest(origin, details.url) });
  });
  isolated.webRequest.onBeforeSendHeaders((details, done) => {
    if (!allowedRequest(origin, details.url)) { done({ cancel: true }); return; }
    done({ requestHeaders: { ...details.requestHeaders, [LINK_HEADER]: windowKey } });
  });

  const label = ['SSH', sshAddress(profile), t('网页端口 {{port}}', { port: profile.webPort }), t(PRODUCT_NAME_ZH)].join(' · ');
  const win = new BrowserWindow({
    show: false, title: label, width: 1440, height: 900, minWidth: 880, minHeight: 600,
    autoHideMenuBar: true,
    webPreferences: {
      session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true,
      webSecurity: true, webviewTag: false, navigateOnDragDrop: false,
      disableDialogs: true, spellcheck: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
  win.webContents.on('page-title-updated', event => event.preventDefault());
  win.webContents.on('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
  // Match paste behavior of the menu-less workbench without swallowing Ctrl+C from terminals.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt || input.shift || input.key.toLowerCase() !== 'v') return;
    if (process.platform === 'darwin' ? input.meta && !input.control : input.control && !input.meta) {
      event.preventDefault();
      win.webContents.paste();
    }
  });
  win.once('closed', () => {
    closed();
    void isolated.closeAllConnections().then(() => isolated.clearStorageData()).catch(() => {
      console.warn('[ssh-workspace] Could not clear the in-memory session');
    });
  });

  return {
    async load() {
      try {
        await isolated.setProxy({ mode: 'direct' });
        await isolated.cookies.set({ url: origin, name: TOKEN_COOKIE_NAME, value: cookie, sameSite: 'strict' });
        await win.loadURL(origin + '/');
      } catch {
        throw new SshNotice(t('无法加载远端集序页面，请检查网页访问状态后重连。'));
      }
    },
    focus() {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },
    interrupted(disconnected) {
      if (!win.isDestroyed()) win.setTitle(disconnected ? t('连接已中断，请从本机工作区的 SSH 入口重连') + ' · ' + label : label);
    },
    close() { if (!win.isDestroyed()) win.destroy(); }
  };
}
