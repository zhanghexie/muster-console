/**
 * 自动更新（electron-updater）主⇄渲染层共享类型。
 * 状态机由 src/main/updater/index.ts 维护，经 `updater:status` 事件全量推送；
 * 渲染层也可 `updater:getState` 拉当前快照。
 */

export type UpdateChannel = 'stable' | 'preview';

export type UpdaterState =
  /** 当前运行方式没有适用的安装包更新器 */
  | 'unsupported'
  | 'idle'
  /** GitHub has no published release for the selected channel. */
  | 'no-release'
  | 'checking'
  /** update-available 后自动进入；progress 持续刷新 */
  | 'downloading'
  /** 安装包已就绪，可发起升级 */
  | 'downloaded'
  /** 已把安装交给系统安装器，应用即将退出重启（此间不可再发安装/切渠道） */
  | 'installing'
  | 'error';

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return value === 'stable' || value === 'preview';
}

export function canChangeUpdateChannel(state: UpdaterState): boolean {
  return state === 'idle' || state === 'no-release' || state === 'error';
}

export interface UpdaterProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface UpdaterStatus {
  state: UpdaterState;
  channel: UpdateChannel;
  /** 当前运行的应用版本（app.getVersion()），任何状态都携带 */
  currentVersion: string;
  /** 远端可用的新版本号（发现更新后携带） */
  availableVersion?: string;
  /** 发布说明（GitHub Release body / latest.yml releaseNotes） */
  releaseNotes?: string | null;
  progress?: UpdaterProgress;
  /** 退出时自动安装已下载更新。 */
  installOnQuit?: boolean;
  /** 安装时可能需要通过系统授权。 */
  requiresAdminApproval?: boolean;
  /** error 态的人类可读信息；downloaded 态若安装触发失败也会带上 */
  errorMessage?: string;
  /** 已下载安装包的本地路径（downloaded 态携带；「手动安装」兜底用） */
  installerPath?: string;
  /** 最近一次完成检查的时间戳 */
  checkedAt?: number;
}
