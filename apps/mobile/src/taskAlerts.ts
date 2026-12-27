import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { mobileBoardItem, type BoardSummary, type MobileConversation, type MobileTarget } from '@muster/mobile-protocol';
import * as SecureStore from 'expo-secure-store';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { t, type LabelKey } from './i18n';
import type { MobileDevice, MobileModel, MobileThreadRef } from './model';
import { nativeHandoff } from './systemHandoff';

const preference = 'muster.mobile.taskAlerts.v1';

export function notificationToken(key: string, target: MobileTarget) {
  return Buffer.from(sha256(Buffer.from(JSON.stringify([key, target.kind, target.id])))).toString('hex');
}

export function notificationTarget(devices: readonly MobileDevice[], token: string): MobileThreadRef | undefined {
  for (const device of devices) {
    if (!device.notificationKey || device.state === 'revoked') continue;
    for (const item of [...device.agents, ...device.conversations]) {
      if (notificationToken(device.notificationKey, item.target) === token) return { hostId: device.id, ...item.target };
    }
  }
}

function alertKind(item: MobileConversation, board: BoardSummary) {
  if (item.archived || board.archived) return;
  if (board.group === 'done' && !['held', 'cancelled', 'stopped'].includes(board.state)) return '任务有了新结果';
  if (board.group !== 'needsYou' || board.desktopOnly || (board.deadlineAt !== undefined && board.deadlineAt <= Date.now())) return;
  if (board.state === 'approval') return '有新的审批请求';
  if (board.state === 'question' || board.state === 'action') return '有问题等你答复';
}

// Only changes observed after the first snapshot of a pairing can notify.
// Keep offline observations so a reconnect doesn't replay historical work.
export class TaskObserver {
  private known = new Map<string, {
    agents: MobileConversation[];
    conversations: MobileConversation[];
    stamps: Map<string, BoardSummary>;
    posted: Map<string, string>;
  }>();
  private opened?: string;

  observe(model: Pick<MobileModel, 'devices' | 'ready' | 'thread'>, foreground: boolean,
    notify: (token: string, title: LabelKey) => void, dismiss?: (token: string) => void) {
    if (!model.ready) return;
    const current = new Set<string>();
    const open = foreground ? model.thread?.ref : undefined;
    let opened: string | undefined;
    for (const device of model.devices) {
      const key = device.notificationKey;
      if (!key || device.state === 'revoked') continue;
      current.add(key);
      const previous = this.known.get(key);
      const openId = open?.hostId === device.id ? JSON.stringify([open.kind, open.id]) : undefined;
      // Entering from the list, a cold launch or “Next” does not trigger the
      // system's automatic tap dismissal or require a changed data snapshot.
      if (open && openId) {
        opened = JSON.stringify([key, openId]);
        if (opened !== this.opened) dismiss?.(notificationToken(key, open));
        previous?.posted.delete(openId);
      }
      if (previous?.agents === device.agents && previous.conversations === device.conversations) continue;
      // A transport may be online before the first snapshot is available.
      // Treat that snapshot (or its paired cache) as the baseline, never an event.
      if (device.syncedAt === undefined && !device.agents.length && !device.conversations.length) continue;
      if (device.state !== 'online' && (previous || !device.syncedAt)) continue;
      const stamps = new Map<string, BoardSummary>();
      const posted = previous?.posted ?? new Map<string, string>();
      for (const item of [...device.agents, ...device.conversations]) {
        const board = mobileBoardItem(item);
        const id = JSON.stringify([item.target.kind, item.target.id]);
        stamps.set(id, board);
        if (!previous || device.state !== 'online' || id === openId) continue;
        const title = alertKind(item, board);
        if (!title) {
          const stale = posted.get(id);
          if (stale) dismiss?.(stale);
          posted.delete(id);
          continue;
        }
        const prior = previous.stamps.get(id);
        if (prior && prior.group === board.group && prior.state === board.state && prior.desktopOnly === board.desktopOnly) {
          const delta = (board.pending ?? 1) - (prior.pending ?? 1);
          if (delta < 0 || (delta === 0 && prior.since === board.since)) continue;
        }
        const token = notificationToken(key, item.target);
        posted.set(id, token);
        notify(token, title);
      }
      for (const [id, token] of posted) {
        if (stamps.has(id)) continue;
        dismiss?.(token);
        posted.delete(id);
      }
      this.known.set(key, { agents: device.agents, conversations: device.conversations, stamps, posted });
    }
    this.opened = opened;
    for (const [key, previous] of this.known) {
      if (current.has(key)) continue;
      for (const token of previous.posted.values()) dismiss?.(token);
      this.known.delete(key);
    }
  }
}

type AlertStatus = { enabled: boolean; allowed?: boolean; busy: boolean; failed?: boolean };
class TaskAlerts {
  private listeners = new Set<() => void>();
  private status: AlertStatus = { enabled: false, busy: false };
  private version = 0;
  readonly snapshot = () => this.status;
  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  private update(patch: Partial<AlertStatus>) {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach(fn => fn());
  }

  async refresh() {
    const module = nativeHandoff();
    if (!module || this.status.busy) return;
    const version = ++this.version;
    try {
      const enabled = await SecureStore.getItemAsync(preference) === 'on';
      const allowed = enabled || this.status.allowed === false ? await module.alertsAllowed() : undefined;
      if (version === this.version) this.update({ enabled, allowed, failed: false });
    } catch { if (version === this.version) this.update({ allowed: undefined, failed: true }); }
  }

  async toggle() {
    const module = nativeHandoff();
    if (this.status.busy || !module) return;
    this.version++;
    this.update({ busy: true, failed: false });
    try {
      const enabled = !this.status.enabled;
      if (enabled) {
        if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
          const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
          if (!await PermissionsAndroid.check(permission) &&
              await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED) {
            this.update({ allowed: false });
            return;
          }
        }
        const allowed = Platform.OS === 'android' ? await module.allowAlerts(t('任务提醒')) : await module.allowAlerts();
        if (!allowed) { this.update({ allowed: false }); return; }
      }
      await SecureStore.setItemAsync(preference, enabled ? 'on' : 'off');
      this.update({ enabled, allowed: enabled || undefined });
      if (!enabled) await module.clearAlerts();
    } catch { this.update({ failed: true }); }
    finally { this.update({ busy: false }); }
  }

  // This lifecycle also runs while the Android lock-screen service owns JS.
  watch(source: { subscribe(fn: () => void): () => void; getSnapshot(): MobileModel }) {
    void this.refresh();
    let observer: TaskObserver | undefined;
    const observe = () => {
      if (!this.status.enabled || !this.status.allowed) { observer = undefined; return; }
      observer ??= new TaskObserver();
      observer.observe(source.getSnapshot(), AppState.currentState === 'active', (token, title) => {
        void nativeHandoff()?.postAlert(token, t(title), t('点按打开对应会话。')).catch(() => this.update({ failed: true }));
      }, token => {
        void nativeHandoff()?.clearAlert(token).catch(() => this.update({ failed: true }));
      });
    };
    const stopPreference = this.subscribe(observe);
    const stopModel = source.subscribe(observe);
    observe();
    return () => { stopModel(); stopPreference(); };
  }
}

export const taskAlerts = new TaskAlerts();
