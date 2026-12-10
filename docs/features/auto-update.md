# 自动更新

Muster Console 的生产安装包从 `zhanghexie/muster-console` 的公开 GitHub Releases 获取更新。`electron-builder.yml` 的 `publish` 配置在构建时写入 `resources/app-update.yml`。客户端匿名读取已发布的版本和对应资产。[GitHub Releases](https://github.com/zhanghexie/muster-console/releases)

## 安装方式

| 平台及包型 | 更新器 | 安装行为 |
|---|---|---|
| Windows x64 NSIS | `NsisUpdater` | 后台下载，确认重启或正常退出时安装。点「重启并安装更新」后先切到「正在安装更新」状态再退出，由独立看门狗保障新实例被拉起并记录时间线。UAC 未授权时可从「关于」打开已下载的安装包。 |
| macOS Intel 和 Apple Silicon | `MacUpdater` / Squirrel.Mac | 后台下载对应架构的 ZIP，等待原生签名校验和暂存完成。确认重启时先完成工作台退出收尾，再由 Squirrel 安装并启动。 |
| Linux AppImage | `AppImageUpdater` | 通过 `APPIMAGE` 识别运行中的文件。确认重启后在同一目录暂存新文件，再原子替换原文件名，保留已有桌面入口和执行权限。 |
| Linux deb | `DebUpdater` | 通过 `resources/package-type` 识别包型。后台下载，用户确认安装时由系统包管理器请求必要授权。重启前核对 dpkg 已配置的版本与下载的包一致。 |

Linux 当前发布矩阵生成 x64 的 AppImage 和 deb。开发态默认关闭更新，未识别的安装格式在「关于」提供发布页入口。macOS 和 Linux 已安装的旧版本需要手动装一次首个支持更新的新版本。

## 客户端入口

- [`src/main/updater/target.ts`](../../src/main/updater/target.ts) 和 [`platformUpdater.ts`](../../src/main/updater/platformUpdater.ts) 选择包型及安装器。Linux 的文件替换和 dpkg 版本核验由 [`linuxInstall.ts`](../../src/main/updater/linuxInstall.ts) 负责。
- [`src/main/updater/index.ts`](../../src/main/updater/index.ts) 负责启动后 3 分钟静默检查、下载进度、通知、安装错误以及 macOS 原生重启交接。静默检查失败记录日志，「关于」显示可操作的错误。活动扩展任务运行期间会暂缓重启。macOS 的重启请求由 [`src/main/index.ts`](../../src/main/index.ts) 在退出收尾完成后交回 Squirrel。
- [`src/main/ipc/updater.ts`](../../src/main/ipc/updater.ts) 暴露 `updater:getState`、`updater:check`、`updater:setChannel`、`updater:install` 和 `updater:revealInstaller`。切换和安装回传请求是否受理，更新状态通过 `updater:status` 推送。设置「关于」先订阅推送，再读取初始快照；已收到的推送不会被迟到的快照覆盖。页面显示进度和失败信息，可打开已下载文件或 GitHub 发布页。
- 更新通知在发现新版时捕获工作区归属，后续用同一个通知键更新。重复检查同一已就绪版本时保留通知状态，迟到的进度事件不会覆盖已就绪或失败状态。
- Windows 的「重启更新」在应用退出后才由 NSIS 完成，应用侧日志到 `quitAndInstall` 就断了，模板里的 `StdUtils.ExecShellAsUser` 返回码也被丢弃。因此安装触发前会拉起独立看门狗 [`src/main/updater/watchdog.ts`](../../src/main/updater/watchdog.ts)（入口 `watchdogEntry.ts`，构建成 `out/main/updaterWatchdog.cjs` 并在 asar 外，用 `ELECTRON_RUN_AS_NODE` + 应用 exe 运行）：先等原进程退出，再记录安装器出现/结束，安装器结束后留 20 秒交接宽限（NSIS `--force-run` 也许自己就拉起来了，重复拉起会撞单实例锁），仍未起来就自己拉起安装版，三次仍起不来则弹系统提示并写结果标记。接线在 [`relaunchGuard.ts`](../../src/main/updater/relaunchGuard.ts)。只有「重启并安装更新」（`isForceRunAfter`）会挂看门狗；普通退出触发的自动安装不会把应用重新拉起来。
- 跨进程结论靠两个标记（`<userData>/updater/`）：`install-pending.json` 记录本次安装的 from/to 版本与安装包路径，`install-outcome.json` 记录看门狗结论。下次启动对照当前版本判定「已更新到 vX」还是「上次更新未完成」，并在「关于」给出可操作提示，播报一次即清理。时间线日志在 `<userData>/logs/updater-install.log`（应用退出、安装器出现/结束、拉起尝试），主进程日志同时打印该路径。

## 更新渠道

「设置 → 关于 → 更新渠道」可选择稳定版或预览版。稳定版只接收 GitHub 正式发布的版本，预览版接收 Beta 和正式版。首次使用时，正式版安装包默认选稳定版，预发布安装包默认选预览版。切换会保存到本机应用配置并立即检查，自动更新只安装更高版本。检查、下载及待安装期间，当前更新继续按它所属的渠道完成。

稳定渠道还没有发布时，「关于」会提示可以切换到预览版，并提供 GitHub 发布页入口。网络和更新资产错误仍显示为检查失败。各平台共用渠道选择，上文的包型、签名及安装规则同时适用于两条渠道。

## 发布到 GitHub

从 `main` 触发 `release-quality`，由 Actions 构建并验证安装和更新，再上传通过清单校验的公开资产。启用 `publish_release` 后，发布任务先填充 Release 草稿，逐个核对资产和标签 SHA，再公开发布。版本计算、触发命令和恢复步骤见 [发版手册](release-process.md)。

| 更新元数据 | 对应该版本的资产 |
|---|---|
| `latest.yml` | Windows 安装包和 `.exe.blockmap` |
| `latest-mac.yml` | 两个架构的已签名 app ZIP、ZIP 的 `.blockmap` 和用于手动安装的 DMG |
| `latest-linux.yml` | 同架构、同版本的 AppImage 和 deb |

[`prepare-release-update-feed.mjs`](../../scripts/prepare-release-update-feed.mjs) 在独立目录读取各构建的元数据，验证包型、架构、版本、SHA-512 和必要的 blockmap。macOS 合成一份同时列出 Intel 与 Apple Silicon ZIP 的 `latest-mac.yml`，发布时使用这份合成文件。

Beta 标签使用 `vX.Y.Z-beta.N`，在 GitHub 发布时勾选「Set as a pre-release」。Beta 和正式版都附上表中的桌面更新元数据。联合发布的同一个 Release 也提供 Android APK 与签名的 `android-update.jws`，供[手机更新器](muster-mobile-app.md#android-直装更新)读取。

### Windows 发布签名

`windows_signing` 默认选 `signed`，使用 Actions Secrets `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD` 进行 Authenticode 签名。没有 Windows 证书时，在正式发布档显式选择 `unsigned`。Windows runner 核对 NSIS 安装包的签名状态为 `NotSigned`，并确认内置更新配置没有 `publisherName`。`latest.yml` 和安装包 blockmap 仍随正式版本发布。未签名安装包可能受到 Windows 安全策略限制。

### macOS 发布签名

正式发布档的 `mac_signing` 默认选择 `self-signed`。两种架构用同一张自签名代码签名证书，并将 `com.zhanghexie.muster.console` 和证书指纹写进应用的指定要求（designated requirement）。Squirrel 用已安装版本的指定要求验收新版。后续发布需继续使用原证书和私钥，更换证书的首个版本需要用户手动安装。

1. 在 macOS「钥匙串访问 → 证书助理 → 创建证书」中选择「自签名根」和「代码签名」，将有效期设到覆盖计划的发布周期。将证书连同私钥导出为带密码的 `.p12`，保留安全备份。[Apple 代码签名指南](https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html)
2. 在仓库「Settings → Secrets and variables → Actions」中，将 `.p12` 的单行 Base64 内容配置为 `MAC_CSC_LINK` secret，将导出密码配置为 `MAC_CSC_KEY_PASSWORD` secret。将证书的 40 位 SHA-1 指纹（去掉冒号）配置为 `MAC_SELF_SIGNED_SHA1` variable。
3. 在 `main` 上手动运行正式发布档，保留 `mac_signing` 为 `self-signed`。

用户首次安装时，从 GitHub 下载对应架构的 DMG，再将应用复制到可写的「应用程序」目录。此前安装的 ad-hoc 版需手动替换为第一版自签名应用。如果遇到 Gatekeeper 拦截，可在确认下载来源后按系统策略从「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 的应用打开说明](https://support.apple.com/zh-cn/102445)

签名身份变化时，macOS 可能重新询问是否允许访问 `Muster Console Safe Storage`。应用首次处理加密凭据前会显示用途说明，详见 [配置、凭据和管理 IPC](multi-channel-messaging.md#配置凭据和管理-ipc)。

选择 `developer-id` 时使用 `Developer ID Application` 证书和 Apple 公证。继续使用 `MAC_CSC_LINK` 和 `MAC_CSC_KEY_PASSWORD`，另配 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。发布包应保持兼容的签名团队和 bundle ID。[Apple Developer ID](https://developer.apple.com/developer-id/)

公开桌面版本使用完整的跨平台发布矩阵。`npm run release:win` 是旧的 Windows 单平台发布入口，其产物仅覆盖 Windows。

## 升级验证

- `node test/run.mjs updater-platform updater-notify-wiring updater-surface updater-watchdog release-artifacts packaging-file-filters` 运行包型、失败路径、状态流、重启看门狗时间线及发布清单回归。`npm run test:unit -- about-update` 运行「关于」页交互回归（含 `installing` 态的可见性、按钮禁用）。
- `npm run test:e2e -- test/e2e/updater-channel.spec.ts` 通过隔离的 Electron 应用和回环 GitHub 夹具验证切换、重启记忆、版本比较和检查错误。
- [`test-packaged-upgrade.mjs`](../../scripts/test-packaged-upgrade.mjs) 构建 `1.0.0` 和 `1.0.1` 两个真实测试安装包。运行时使用生产更新代码，通过只监听回环地址的 GitHub Releases 夹具下载、校验、安装并重启。`packaged-upgrade.spec.ts` 读取重新启动的进程版本，deb 另外检查系统安装记录。夹具使用独立测试身份和数据目录。
- 两种 macOS runner 都执行升级。验证档运行 `node scripts/test-packaged-upgrade.mjs mac --self-signed-test`，两版夹具共用一张临时自签名证书。正式发布档使用对应的发布证书验证升级。`self-signed` 校验真实发布包和夹具的整包签名及证书指纹，`developer-id` 额外校验真实发布包的公证票据。
- Linux runner 在 Xvfb 下运行 `appimage` 和 `deb` 升级。deb 验证须使用未安装 Muster Console 的一次性 Debian/Ubuntu 虚拟机，并设置 `MUSTER_UPGRADE_DISPOSABLE_VM=1`，因为测试会实际安装和清理系统包。该无界面测试以管理员身份验证包管理器的替换、版本和重启。图形授权、取消授权及 Wayland 桌面升级须在发布测试机单独验收。
- 发布前用签名的真实应用安装包在 Intel、Apple Silicon 和 Linux X11/Wayland 预发行环境分别跑一次 N→N+1。从「关于」发起更新，确认重启后版本、会话和原有授权状态。Windows 安装版执行升级回归。

## 已知边界

- 旧安装包继续读打包时内置的更新源。源迁移可通过旧源的桥接版本或手动安装。旧 MetaAgent 和 Muster 使用不同的应用身份，需要独立安装 Muster。
- 客户端需要访问 GitHub Releases 和下载资产。正式版本以更高的应用版本号触发升级，草稿不会出现在稳定更新源。
- AppImage 要放在可写目录。权限不足或下载损坏时，已运行的原文件继续可用。deb 安装需要可用的系统包管理器和管理员授权。在「关于」可看到失败原因和手动入口。
- Windows 使用 NSIS，旧的 per-machine 安装记录或 UAC 拒绝可能阻止静默安装。安装失败可从「关于」打开对应安装包手动处理。
- Windows 升级链路的自动化只覆盖到「看门狗时间线」这一层（纯逻辑单测 `test/updater-watchdog.mjs`）；真实安装器重启仍需在 Windows 真机按上文跑一次 N→N+1，本仓库没有 Windows NSIS 的夹具往返测试。
- 2026-11-30 的 beta.3 事故（点「重启更新」后窗口消失、约 5 分钟后才回来）：日志证明 12:31:29 触发安装、文件到 12:36:29 才落地、新实例 12:37:00 才起来；已实测排除「NSIS 的 PowerShell 进程探测慢」（本机 0.3s）。这 5 分钟停滞的具体成因（应用退出慢 / 安装期文件锁 / 安装器自身阶段）仍未证死，改为由看门狗时间线在下次复现时直接定位，不再靠猜。
