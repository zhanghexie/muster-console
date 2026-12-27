import { app } from 'electron';
import type { AppContext } from '../context';
import { applyLocaleSetting, t } from '../../shared/i18n';
import type { AccountResult } from '../../shared/accountSync';
import { credentialCipher } from '../credentialStorage';
import { isDevSandboxEnabled } from '../devSandbox';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';
import { getPiCatalogForUi, primePiCatalogSnapshot } from '../agent/piConfigSync';
import { LocalProtection } from '../accountSync/protection';
import { ProfileStore } from '../accountSync/profile';
import { AccountService } from '../accountSync/service';
import { accountServiceOptions } from '../accountSync/transport';
import { handle, ownIpcResource } from './handle';
import { reapplyActiveTheme } from './themes';
import { isWorkbenchFrame } from './workbenchFrame';

export function registerAccountSyncIpc(ctx: AppContext): void {
  const service = new AccountService({
    ...accountServiceOptions(app.isPackaged, isDevSandboxEnabled(), process.env.MUSTER_ACCOUNT_SYNC_URL),
    config: ctx.config,
    store: new ProfileStore(userDataStorage(app.getPath('userData')).file('account-sync'),
      new LocalProtection(credentialCipher('account-sync', () => ctx.getWindow()))),
    async catalog() {
      await primePiCatalogSnapshot();
      return getPiCatalogForUi();
    },
    attention(reason) {
      ctx.getWindow()?.webContents.send('accountSync:attention', { reason });
    },
    applied(patch) {
      const win = ctx.getWindow();
      if (patch.locale !== undefined) {
        applyLocaleSetting(patch.locale, app.getLocale());
        win?.webContents.send('locale:changed', { locale: patch.locale });
      }
      if (patch.themeId !== undefined) reapplyActiveTheme(ctx);
      if (patch.llm !== undefined) win?.webContents.send('runtimes:availabilityChanged', {});
      win?.webContents.send('accountSync:applied', {});
    }
  });
  const denied = () => ({ ok: false as const, error: t('请在桌面工作台中管理账号与同步。') });
  handle('accountSync:run', async (event, input: unknown): Promise<AccountResult> =>
    isWorkbenchFrame(ctx, event) ? service.run(input) : denied());
  handle('accountSync:editing', (event, active: unknown) => {
    if (!isWorkbenchFrame(ctx, event) || typeof active !== 'boolean') return denied();
    service.setEditing(active);
    return { ok: true as const };
  });
  service.start();
  ownIpcResource(() => service.dispose());
}
