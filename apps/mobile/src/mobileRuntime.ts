import { AppState, type AppStateStatus } from 'react-native';
import { getMobileNetworkRoute, subscribeMobileNetworkRoute } from './networkRoute';
import { getAndroidRemoteConnectionStatus, stopAndroidRemoteConnection, subscribeAndroidRemoteConnection,
  type AndroidRemoteConnectionStatus } from './androidRemoteConnection';
import { taskAlerts } from './taskAlerts';
import { MobileController } from './controller';

class MobileRuntime {
  readonly controller = new MobileController(getMobileNetworkRoute);
  private readonly statusListeners = new Set<() => void>();
  private status: AndroidRemoteConnectionStatus = { available: false, running: false };
  private statusRead?: Promise<boolean>;
  private statusPending = false;
  private surfaceCount = 0;
  private initialization?: Promise<void>;
  private releaseLifecycle?: () => void;
  private stoppingWithoutGrant = false;

  readonly getAndroidStatus = (): AndroidRemoteConnectionStatus => this.status;

  readonly subscribeAndroidStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => { this.statusListeners.delete(listener); };
  };

  attachSurface(): () => void {
    this.surfaceCount++;
    const state = AppState.currentState;
    if (this.releaseLifecycle && (state === 'active' || state === null)) {
      this.controller.updateNetworkRoute(getMobileNetworkRoute());
    } else {
      this.bindLifecycle();
    }
    this.setForeground(state);
    void this.start();
    void this.refreshStatus();
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      this.surfaceCount--;
      if (this.surfaceCount) return;
      this.controller.setForeground(false);
      this.releaseIfIdle();
    };
  }

  readonly prepareHeadless = async (): Promise<boolean> => {
    await this.start();
    return this.hasGrant();
  };

  readonly activateHeadless = (): Promise<boolean> => {
    this.bindLifecycle();
    // Native may already have sent a Stop after accepting this task.
    return this.refreshStatus();
  };

  private start(): Promise<void> { return this.initialization ??= this.controller.start(); }

  private hasGrant(): boolean {
    return this.controller.getSnapshot().devices.some(device => device.state !== 'revoked');
  }

  private setForeground(state: AppStateStatus | null): void {
    this.controller.setForeground(this.surfaceCount > 0 && (state === 'active' || state === null));
  }

  private bindLifecycle(): void {
    if (this.releaseLifecycle) return;
    let listening = true;
    const removeRemote = subscribeAndroidRemoteConnection(() => {
      if (listening) void this.refreshStatus();
    });
    const removeRoute = subscribeMobileNetworkRoute(route => {
      if (!listening) return;
      const current = getMobileNetworkRoute();
      this.controller.updateNetworkRoute(current === undefined ? route : current);
    });
    const appState = AppState.addEventListener('change', state => {
      if (!listening) return;
      if (state === 'active' && this.surfaceCount) this.controller.updateNetworkRoute(getMobileNetworkRoute());
      this.setForeground(state);
      if (state === 'active' && this.surfaceCount) {
        void this.refreshStatus();
        void taskAlerts.refresh();
      }
    });
    const stopAlerts = taskAlerts.watch(this.controller);
    const removeModel = this.controller.subscribe(() => this.stopWithoutGrant());
    this.releaseLifecycle = () => {
      listening = false;
      appState.remove();
      removeRemote();
      removeRoute();
      stopAlerts();
      removeModel();
    };
    this.controller.updateNetworkRoute(getMobileNetworkRoute());
  }

  private refreshStatus(): Promise<boolean> {
    this.statusPending = true;
    const check: Promise<boolean> = Promise.resolve().then(getAndroidRemoteConnectionStatus).catch(() => undefined)
      .then(next => {
        // A concurrent event or mounted surface can start a newer native status read.
        if (this.statusRead !== check) return this.statusRead ?? false;
        this.statusPending = false;
        if (next) this.applyStatus(next);
        this.releaseIfIdle();
        return this.statusRead !== check ? this.statusRead ?? false : next?.running === true;
      });
    this.statusRead = check;
    return check;
  }

  private applyStatus(next: AndroidRemoteConnectionStatus): void {
    const changed = next.available !== this.status.available || next.running !== this.status.running ||
      next.notificationsAllowed !== this.status.notificationsAllowed;
    this.status = changed ? next : this.status;
    if (next.running) this.controller.setKeepConnected(true, this.surfaceCount === 0);
    else this.controller.setKeepConnected(false);
    if (changed) for (const listener of this.statusListeners) listener();
    this.stopWithoutGrant();
  }

  private stopWithoutGrant(): void {
    if (!this.status.running || !this.controller.getSnapshot().ready || this.hasGrant() || this.stoppingWithoutGrant) return;
    this.stoppingWithoutGrant = true;
    void stopAndroidRemoteConnection().catch(() => {}).finally(() => { this.stoppingWithoutGrant = false; });
  }

  private releaseIfIdle(): void {
    if (this.surfaceCount || this.status.running || this.statusPending) return;
    const release = this.releaseLifecycle;
    this.releaseLifecycle = undefined;
    this.statusRead = undefined;
    release?.();
  }
}

export const mobileRuntime = new MobileRuntime();
