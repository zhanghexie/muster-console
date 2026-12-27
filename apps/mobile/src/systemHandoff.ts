import { requireOptionalNativeModule } from 'expo';
import { useSyncExternalStore } from 'react';
import { Alert, AppState } from 'react-native';
import { draftFiles } from './attachments';
import { t } from './i18n';
import type { MobileDraftAttachment } from './model';

export type IncomingShare = { id: string; text: string; files: readonly MobileDraftAttachment[] };
type SharedData = { id: string; text: string; files: { uri: string; name: string; mimeType: string }[] };

export interface HandoffModule {
  takeShare(): Promise<SharedData | null>;
  discardShare(id: string): Promise<void>;
  takeAlert(): Promise<string | null>;
  allowAlerts(channel?: string): Promise<boolean>;
  alertsAllowed(): Promise<boolean>;
  postAlert(token: string, title: string, body: string): Promise<void>;
  clearAlert(token: string): Promise<void>;
  clearAlerts(): Promise<void>;
  addListener(name: 'onHandoff', fn: () => void): { remove: () => void };
}

export function nativeHandoff() {
  return requireOptionalNativeModule<HandoffModule>('MusterHandoff');
}

export interface MobileHandoff {
  share?: IncomingShare;
  alert?: { token: string; expired: boolean };
  consumeShare: () => void;
  consumeAlert: () => void;
}

// Serialize intent, foreground and cold-launch reads. A duplicate wake must
// not replace a share whose destination the user is still choosing.
class HandoffStore {
  private listeners = new Set<() => void>();
  private release?: () => void;
  private reads = Promise.resolve();
  private expiry?: ReturnType<typeof setTimeout>;
  private state: MobileHandoff = {
    consumeShare: () => {
      const id = this.state.share?.id;
      if (id) void nativeHandoff()?.discardShare(id).catch(() => {});
      this.update({ share: undefined });
      this.wake();
    },
    consumeAlert: () => {
      clearTimeout(this.expiry);
      this.update({ alert: undefined });
    },
  };
  private update(patch: Partial<MobileHandoff>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(notify => notify());
  }
  readonly snapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    const module = nativeHandoff();
    if (module && !this.release) {
      const events = module.addListener('onHandoff', this.wake);
      const app = AppState.addEventListener('change', stage => { if (stage === 'active') this.wake(); });
      this.release = () => { events?.remove(); app.remove(); };
      this.wake();
    }
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) { this.release?.(); this.release = undefined; }
    };
  };
  private wake = () => {
    this.reads = this.reads.then(async () => {
      const module = nativeHandoff();
      if (!module || !this.listeners.size) return;
      let token: string | null = null;
      try { token = await module.takeAlert(); }
      catch { Alert.alert(t('任务提醒'), t('未能打开提醒，请从全局看板查看任务。')); }
      if (token && /^[a-f0-9]{64}$/.test(token)) {
        clearTimeout(this.expiry);
        this.expiry = setTimeout(() => {
          if (this.state.alert?.token === token) this.update({ alert: { token, expired: true } });
        }, 15_000);
        this.update({ alert: { token, expired: false } });
      }
      if (this.state.share) return;
      const incoming = await module.takeShare();
      if (!incoming) return;
      try {
        const files = draftFiles(incoming.files, 'files');
        this.update({ share: { ...incoming, files } });
      } catch (error) {
        await module.discardShare(incoming.id).catch(() => {});
        throw error;
      }
    }).catch(() => {
      Alert.alert(t('无法接收分享'), t('请确认文件已下载。最多 8 个附件，单个 16 MB，合计 32 MB。文字最多 12,000 字。'));
    });
  };
}

const handoffs = new HandoffStore();
export function useSystemHandoff() {
  return useSyncExternalStore(handoffs.subscribe, handoffs.snapshot);
}
