import { app, dialog, type IpcMainInvokeEvent } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { t } from '../../shared/i18n';
import type { SshKeyReply } from '../../shared/sshWorkspace';
import type { AppContext } from '../context';
import { credentialCipher } from '../credentialStorage';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import { SshProfiles } from '../sshWorkspace/profiles';
import { SshWorkspaces } from '../sshWorkspace/service';
import { createRemoteView } from '../sshWorkspace/window';
import { handle, isDesktopMainFrame, ownIpcResource } from './handle';
import { isWorkbenchFrame } from './workbenchFrame';

export function registerSshWorkspaceIpc(ctx: AppContext): void {
  const profiles = new SshProfiles(userDataStorage(app.getPath('userData')).file('ssh-workspaces'),
    credentialCipher('ssh-workspace', () => ctx.getWindow()));
  const service = new SshWorkspaces(profiles, createRemoteView, () => {
    const win = ctx.getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('sshWorkspace:changed', {});
  });
  const allowed = (event: IpcMainInvokeEvent) => isDesktopMainFrame(event) && isWorkbenchFrame(ctx, event);
  const denied = () => ({ ok: false as const, error: t('请在本机集序桌面工作台管理 SSH 连接。') });
  handle('sshWorkspace:list', event => allowed(event) ? service.list() : denied());
  handle('sshWorkspace:hosting', (event, enabled?: boolean) => {
    if (!allowed(event) || (enabled !== undefined && typeof enabled !== 'boolean')) return denied();
    if (!ctx.webAccess) return { ok: false as const, error: t('网页访问未启动') };
    return { ok: true as const, status: ctx.webAccess.sshHosting(enabled) };
  });
  handle('sshWorkspace:discover', (event, input: unknown) => allowed(event) ? service.discover(input) : denied());
  handle('sshWorkspace:select', (event, requestId: string, choiceId: string) =>
    allowed(event) ? service.select(requestId, choiceId) : denied());
  handle('sshWorkspace:connect', (event, input: unknown) => allowed(event) ? service.connect(input) : denied());
  handle('sshWorkspace:cancel', (event, id: string) => allowed(event) ? service.cancel(id) : denied());
  handle('sshWorkspace:focus', (event, id: string) => allowed(event) ? service.focus(id) : denied());
  handle('sshWorkspace:disconnect', (event, id: string) => allowed(event) ? service.disconnect(id) : denied());
  handle('sshWorkspace:forget', (event, id: string) => allowed(event) ? service.forget(id) : denied());
  handle('sshWorkspace:chooseKey', async (event): Promise<SshKeyReply> => {
    const win = ctx.getWindow();
    if (!win || !allowed(event)) return denied();
    try {
      const result = await dialog.showOpenDialog(win, {
        title: t('选择 SSH 私钥文件'), defaultPath: path.join(os.homedir(), '.ssh'),
        properties: ['openFile', 'showHiddenFiles']
      });
      if (!allowed(event)) return denied();
      return service.picked(result.canceled ? undefined : result.filePaths[0]);
    } catch {
      return { ok: false, error: t('无法打开私钥选择器，请检查本机文件访问权限。') };
    }
  });
  ownIpcResource(() => service.dispose());
}
