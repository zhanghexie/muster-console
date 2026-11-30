/** 自动更新（设置 → 关于、updater 通知/弹窗）词条 */
export const frag: Record<string, string> = {
  '版本': 'Version',
  '关于': 'About',
  '版本 · 检查更新': 'Version · Check for updates',
  '检查更新': 'Check for updates',
  '更新渠道': 'Update channel',
  '稳定版': 'Stable',
  '预览版': 'Preview',
  '只接收正式发布的版本。': 'Receive stable releases only.',
  '接收 Beta 预览版和正式版。': 'Receive Beta and stable releases.',
  '当前更新流程结束后可切换渠道。': 'You can switch channels after the current update finishes.',
  '还没有发布稳定版。可切换到预览版检查更新。': 'There is no stable release yet. Switch to Preview to check for updates.',
  '还没有可用的预览版或稳定版。': 'There are no Beta or stable releases available yet.',
  '暂时无法切换更新渠道，请稍后重试。': 'Could not switch update channels. Try again shortly.',
  '检查中…': 'Checking…',
  '加载版本信息…': 'Loading version info…',
  '已是最新版本': 'Up to date',
  '正在检查更新…': 'Checking for updates…',
  '重启并安装更新': 'Restart & install',
  '打开安装包文件夹': 'Open installer folder',
  '不立即重启也可以：退出应用时会自动完成安装。':
    'No rush — the update installs automatically when you quit the app.',
  '检查更新失败': 'Update check failed',
  '网络不可用或更新源不可达': 'network unavailable or update feed unreachable',
  '当前安装方式需要手动下载新版。': 'Download the latest installer for this installation type.',
  '打开版本发布页': 'Open releases',
  '无法打开版本发布页。': 'Could not open the releases page.',
  '安装 deb 更新时，系统可能要求管理员授权。': 'The system may ask for administrator approval to install the deb update.',
  '发现新版本自动下载，确认后安装。': 'New versions download automatically and install when you confirm.',
  '发现新版本': 'Update available',
  '新版本 v{{version}} 已就绪，重启工作台后完成更新':
    'Version v{{version}} is ready — restart the workbench to finish updating',
  'v{{version}} 已下载完成，是否立即重启以完成更新？':
    'v{{version}} has been downloaded. Restart now to finish the update?',
  '自动安装未能完成，可在「设置 → 关于」获取安装包并手动安装':
    'Automatic install did not complete. Get the installer from Settings → About and install it manually.',
  '发现新版本，正在准备下载…': 'Update available — preparing download…',
  '发现新版本 v{{version}}，正在后台下载':
    'New version v{{version}} found — downloading in background',
  '正在下载 v{{version}}… {{percent}}%': 'Downloading v{{version}}… {{percent}}%',
  '重启并安装更新 v{{version}}': 'Restart to install v{{version}}',
  'v{{version}} 更新下载失败，可从「设置 → 关于」重新检查':
    'Failed to download v{{version}} — check again from Settings → About',
  '安装包已被清理，请重新检查更新':
    'The staged installer is gone — check for updates again',
  '更新已暂缓，将在下次退出工作台时完成安装':
    'Update deferred; it will complete installation the next time you exit the workbench',
  '有 {{n}} 个扩展任务运行中，更新已暂缓，将在下次退出工作台时完成安装':
    '{{n}} extension task(s) are running; the update is deferred and will install the next time you exit the workbench',
  '有 {{n}} 个扩展任务运行中，结束后可在「设置 → 关于」安装更新':
    '{{n}} extension task(s) are running. You can install the update from Settings → About after they finish.',
  '正在安装更新': 'Installing update',
  '正在安装更新，应用即将重启…': 'Installing the update — the app is about to restart…',
  '应用即将退出，安装完成后会自动重新打开。若长时间没有回来，请从开始菜单手动启动（安装日志在 logs/updater-install.log）。':
    'The app will quit and reopen automatically once the install finishes. If it does not come back, start it from the Start menu (install log: logs/updater-install.log).',
  '正在安装 v{{version}} 更新，应用即将重启': 'Installing v{{version}} — the app is about to restart',
  '正在安装更新，应用即将重启': 'Installing the update — the app is about to restart',
  '已更新到 v{{version}}': 'Updated to v{{version}}',
  '上次更新未完成，可在「设置 → 关于」获取安装包并手动安装':
    'The last update did not finish. Get the installer from Settings → About and install it manually.',
  '上次更新未完成，可在「设置 → 关于」重新检查更新':
    'The last update did not finish. Check for updates again from Settings → About.'
};
