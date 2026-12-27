# Muster 手机 App

[功能与配对说明](../../docs/features/muster-mobile-app.md) · [自托管部署与排查](../mobile-signaling/SELF-HOSTING.zh-CN.md)

手机工程使用 Expo development build 和自带 JS bundle 的 Release。首次安装依赖后，在本目录运行：

    npm ci
    npm run prebuild
    npm run ios
    npm run android

iOS 本地编译使用 macOS 和 Xcode。连接物理 iPhone 需要能为 Bundle ID 签名的 Apple 开发团队。本地模拟器使用 com.muster.mobile 应用。Android 使用 JDK 17 以及 Android SDK 36。SDK 路径按 Android Studio 或 ANDROID_HOME 配置，Android Studio 自带的 JDK 版本需另核对。

本目录独立管理依赖。桌面与手机共享 packages/mobile-protocol，打包配置保留从手机目录到共享包的相对路径。修改原生依赖后重新运行 prebuild 和对应平台构建。

iOS 分享扩展由 `expo-sharing` 配置插件生成目标，[项目插件](plugins/withMusterShare.js)安装独立的扩展入口。主应用和分享扩展的签名配置都需要启用同一个 App Group（默认 `group.com.muster.mobile`）。Android 分享入口在 [app.config.ts](app.config.ts) 声明。两端都使用本地 [MusterHandoff](modules/muster-handoff) 接收分享和任务提醒事件。修改扩展源码后重新执行 prebuild，单独更新 JS 无法安装原生入口。

## 本机安装包

安装了 CocoaPods 的 Mac 可以构建内置 JS bundle 的 iOS 模拟器版本。先在 Xcode 中准备一个模拟器，用 `xcrun simctl list devices` 核对 UUID。以下命令在手机工程目录运行，示例中的 `SIMULATOR_UUID` 替换为该设备的 UUID。

```sh
npm ci
npm run prebuild -- --platform ios
(cd ios && pod install)
xcodebuild build -workspace ios/Muster.xcworkspace -scheme Muster \
  -configuration Release -sdk iphonesimulator -destination "id=$SIMULATOR_UUID" \
  -derivedDataPath .build/ios CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- IPHONEOS_DEPLOYMENT_TARGET=15.1
xcrun simctl install "$SIMULATOR_UUID" .build/ios/Build/Products/Release-iphonesimulator/Muster.app
xcrun simctl launch "$SIMULATOR_UUID" com.muster.mobile
```

模拟器也需要 ad hoc 签名来使用 Keychain。首次启动后可以在 Xcode 27 的 Device Hub 中操作 iPhone 模拟器。已经拿到 `Muster-iOS-Simulator.zip` 时，解压后把 `xcrun simctl install` 的路径指向解压出来的 `Muster.app`，再运行启动命令。

Android 端在配置 JDK 17 和 Android SDK 路径后，从手机目录执行 `npm run prebuild -- --platform android`，然后在 `android` 下执行 `./gradlew :app:assembleRelease`。Windows 对应 `gradlew.bat :app:assembleRelease`。APK 位于 `android/app/build/outputs/apk/release/`。Expo 生成项目的本机测试包使用开发签名，分发需要自己的发布签名。

在 Android 模拟器验收预测性返回时，先在系统设置里验证触屏边缘返回。若模拟器以硬件导航键启动，可在该 AVD 的 `config.ini` 中设置 `hw.mainKeys=no` 并冷启动，然后启用手势导航。返回键事件只能验证关闭页面，预测动画需用连续的触屏手势。

## Android 的 GitHub 更新

联合发布把 Android APK 和 `android-update.jws` 放在与桌面安装包相同的 GitHub Release 中。`MUSTER_ANDROID_UPDATE_GITHUB_REPOSITORY` 接受 `owner/repository`，由发布工作流在打包时写入。正式版渠道只读取正式发布，Beta 渠道会同时考虑正式和 Beta 发布。手机从 GitHub 获取签名清单及 APK，验签后交给 Android 确认安装。已安装 `0.1.0-beta.1` 手动安装包的用户可下载同签名、更高版本码的新 APK 覆盖安装一次。 [发版手册](../../docs/features/release-process.md)

## Android 直装更新

GitHub 和自托管更新共用[增量下载](../../docs/features/muster-mobile-app.md#增量下载与续传)。新版本的签名清单内含块摘要。手机从已安装 APK 复制匹配内容，对缺失区间发送单段 `Range: bytes=start-end`，再校验完整 APK。首次升级到带此功能的客户端仍需完整下载。之后可以跳过中间版本，也无需额外发布补丁。自托管源站和 CDN 应允许首次分段请求不带 `If-Range`，准确返回 `206` 和 `Content-Range`。只返回完整 `200` 时仍可更新。设置页会标明完整包大小和增量下载进度。

本机测试构建和应用商店构建默认关闭应用内 APK 安装。使用自托管静态更新源时，GitHub 仓库配置留空。直装渠道使用一份长期保管的非调试 RSA 签名证书和固定 HTTPS 更新地址。保存证书公钥文件供发布核验使用，密钥库和密码从 CI 或本机凭据管理提供。按目标地区和设备适用的 Android 开发者验证流程登记正式包名和签名证书。 [Android 开发者验证](https://developer.android.com/developer-verification/guides/faq#package-name-registration-and-signing-keys)

| 变量 | 用途 |
|---|---|
| `ANDROID_PUBLIC_CERT` | 供发布命令使用的固定签名证书 PEM 或 DER 文件路径 |
| `MUSTER_ANDROID_UPDATE_URL` | 正式渠道固定的 HTTPS `.jws` 清单地址，APK 与清单使用同一 origin |
| `MUSTER_ANDROID_BETA_UPDATE_URL` | 可选的 Beta 清单地址，与正式清单同源且路径不同。两条地址同时打入 APK 后，设置中可选择更新渠道 |
| `MUSTER_ANDROID_KEYSTORE`、`MUSTER_ANDROID_KEYSTORE_PASSWORD`、`MUSTER_ANDROID_KEY_ALIAS` | 持续使用的 RSA 发布密钥库、密码与别名 |
| `MUSTER_ANDROID_KEY_PASSWORD` | 密钥密码与密钥库密码不同时设置 |

从手机工程目录生成发布计划。脚本使用固定证书验证当前渠道清单，将其中的版本码加一。首次建立单渠道时显式传入 `--first-release`。离线准备时，可从上一次已批准发布保留的 `.jws` 生成计划，使用 `--previous-manifest`。

```sh
npm run --silent release:android -- plan --cert "$ANDROID_PUBLIC_CERT" \
  --channel-url "$MUSTER_ANDROID_UPDATE_URL" --version-name 0.1.1 > release-plan.json
npm run --silent release:android -- build --cert "$ANDROID_PUBLIC_CERT" --plan release-plan.json \
  --commit "$(git rev-parse HEAD)" --output-dir release-candidate
```

配置正式版和 Beta 时，发布计划读取并验证两份清单，取较大的版本码再加一。两个渠道共用安卓签名和版本码序列。`--channel stable` 发布无后缀的正式版本，`--channel beta` 发布 `X.Y.Z-beta.N`（也可用 `X.Y.Z-beta`）。两份清单都还未发布时使用 `--first-release`。离线计划用 `--previous-manifest` 和 `--previous-beta-manifest` 分别提供正式与 Beta 清单文件，参数值 `-` 表示对应渠道尚无清单。

```sh
npm run --silent release:android -- plan --cert "$ANDROID_PUBLIC_CERT" \
  --channel-url "$MUSTER_ANDROID_UPDATE_URL" --beta-channel-url "$MUSTER_ANDROID_BETA_UPDATE_URL" \
  --channel beta --version-name 0.1.2-beta.1 > release-plan.json
```

构建使用所选提交的临时 Git 工作树和锁文件，版本、版本码与清单地址取自发布计划。构建完成后清理临时工作树。如果 npm、Expo 模板和 Gradle 依赖均已缓存，命令可加 `--offline`。已有签名包可用 `prepare --apk <APK>` 接入同一验包流程。

脚本核对应用 ID、证书、版本、清单地址、安装权限和私有接收组件。直装包包含独立 JavaScript bundle，以及 arm64、armv7、x64 和 x86 的运行库，并通过原生库 16 KiB ZIP 对齐及 arm64-v8a、x86_64 ELF 加载段检查。候选目录包含 APK、签名清单和 `approval.json`。构建入口在审核记录中保存源码提交，下载路径包含版本码和完整 SHA-256。审核这三个文件后，单独记录脚本输出的 `approvalSha256`，并用该值完成本地验证。

```sh
npm run --silent release:android -- verify --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --phase local
```

### 使用静态 HTTPS 源站

有可写的本地源站目录时，可将构建候选部署到 Caddy 等静态 HTTPS 服务。下面的 `/srv/muster-updates` 是配置给 HTTPS 服务的本机目录，发布账号应有写权限，服务只需读权限。POSIX 上发布脚本将公开清单写为 `0644`，内部版本记录写为 `0600`，并为新建的分发目录设置读和遍历权限。为已有源站目录配置 HTTPS 服务所需的遍历权限。发布命令使用 Node.js 24、本地文件系统和硬链接。候选目录和签名凭据存放在源站目录以外。

```sh
npm run --silent release:android -- stage --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --origin-dir /srv/muster-updates &&
npm run --silent release:android -- verify --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --phase asset &&
npm run --silent release:android -- activate --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --origin-dir /srv/muster-updates &&
npm run --silent release:android -- verify --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --phase live
```

`stage` 验包并写入不可变下载路径。`verify --phase asset` 使用普通 HTTPS GET 完整核对 APK，同时请求重新验证现有清单。首次上线时现有清单应返回 404。`activate` 自行验证本地暂存 APK 和同一地址普通 HTTPS GET 返回的完整 APK。公网请求失败或内容校验失败时，命令在写入版本记录或公开清单之前退出。校验通过后，脚本用发布计划的旧清单作为更新条件，先保留最高版本的签名清单，再原子替换公开清单。相同候选可安全重试，发生其他发布后重新生成计划。`live` 在完整下载并校验 APK 前后都核对普通 GET 返回的清单，也检查重新验证后的清单。CDN 只对重新验证请求给出新清单时，此步骤会失败。其他对象存储需要提供同等的版本号保护和条件更新。

备份源站时要保留与公开清单同一目录下的 `.muster-version-*.jws` 和对应的候选审批记录。若公开清单丢失或被旧备份覆盖，使用原审批重新激活已保留的最高版本，再生成新计划。业务回滚使用旧源码构建一个新版本号；已保留的版本号始终对应原安装包。

Caddy 示例采用 `https://updates.example.com/android/latest.jws` 和 `https://updates.example.com/android/beta.jws`。单渠道时只发布 `latest.jws`。域名和清单路径应与构建计划一致。只公开清单及版本化 APK，源站目录中的临时文件和内部锁不通过 HTTP 提供。

```caddyfile
updates.example.com {
	root * /srv/muster-updates
	@manifest {
		method GET HEAD
		path /android/latest.jws /android/beta.jws
	}
	handle @manifest {
		header Cache-Control "no-store"
		header Content-Type "application/jose"
		file_server
	}
	@apk {
		method GET HEAD
		path_regexp ^/android/muster-[1-9][0-9]{0,9}-[a-f0-9]{64}[.]apk$
	}
	handle @apk {
		header Cache-Control "public, max-age=31536000, immutable"
		header Content-Type "application/vnd.android.package-archive"
		file_server
	}
	handle {
		header Cache-Control "no-store"
		respond 404
	}
	handle_errors {
		header Cache-Control "no-store"
		respond "{err.status_text}" {err.status_code}
	}
}
```

HTTPS 端点支持完整下载 APK 和清单，响应直接提供原始字节。完整 APK 的 HTTP 200 响应不得带 Content-Range 或采用 multipart/byteranges 类型。内容寻址的 APK 可长期缓存，`latest.jws` 应提供重新验证缓存的机制。主机和 CDN 都应禁止覆盖已发布的 APK 对象。提供断点续传时，完整响应和分段响应使用相同强 ETag，响应 `Range` 和 `If-Range` 并准确返回 `Content-Range`。`asset` 和 `live` 在校验整个包后验证真实尾段，通过时输出 `resumeVerified: true`。探测不通过时，手机仍可完整下载。手机使用已安装应用的证书核对清单和新安装包，Android 系统会要求用户确认安装。开发签名的旧测试包切换到正式签名时需要重新安装和配对。 [HTTP Range 语义](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5)

静态更新器按构建配置读取固定的同源 HTTPS 清单，源站直接返回文件。GitHub 更新使用独立的仓库配置，通过发布列表发现清单，资产请求只跟随受限的 GitHub HTTPS 下载跳转。 [桌面自动更新](../../docs/features/auto-update.md) [GitHub 发布资产下载](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)

域名与 TLS 配置见 [Caddy HTTPS 文档](https://caddyserver.com/docs/quick-starts/https)。

## 使用

用包含手机配对功能的桌面工作台打开「设置 → 远程访问 → Muster 手机 App」，生成配对码。手机到「工作区 → 添加设备」扫码或粘贴链接。一台手机可绑定多个独立宿主。

从系统分享菜单选择 Muster 后，在手机选择工作区并检查草稿，点发送才会交给电脑。iOS 完成分享后需要打开 Muster。任务提醒可在「最近对话 → 设置」开启，只有手机同步到变更时才会提醒。[使用说明与后台限制](../../docs/features/muster-mobile-app.md#系统分享和任务提醒)

### 选择语言 / Language

在「最近对话」点右上角的设置图标，在「语言」里选择「跟随系统语言」「简体中文」或「English」。默认跟随系统，中文系统显示简体中文，其他语言显示英文。选择立即生效，重启后保留，仅影响这台手机。设备名、工作区、聊天内容和电脑返回的消息保留原文。

Open **Recent chats → Settings → Language** and choose **Use system language**, **简体中文**, or **English**. Your choice takes effect immediately and stays on this phone. The app defaults to Simplified Chinese on Chinese-language devices and English on other devices. Device names, workspace names, conversations, and messages from your computer keep their original text.

To pair, open **Settings → Remote access → Muster mobile app** on your computer. On your phone, open **Workspaces → Add device**, then scan the code or paste the pairing link. Approve the connection on your computer.

## Android 真机验收记录

用 USB 连接开启了调试的实体手机，在手机上确认授权。准备已安装的候选 APK、桌面端正在运行的完整 Git 提交号和演示会话。从手机工程目录运行以下命令，将 APK 路径和提交号换成实际值。接多部手机时用 `--serial` 选中本次测试设备。ADB 位于自定义目录或使用其他端口时，分别用 `--adb` 或 `--adb-port` 指定。

```sh
node scripts/android-device-acceptance.mjs --apk "android/app/build/outputs/apk/release/app-release.apk" --desktop-commit 完整提交号 --phase baseline
```

在同一次验收中按下面的阶段采样；每次输出一行 JSON，保存后可一起交回核对。

| 阶段 | 操作 |
|---|---|
| `baseline` | 在 Wi‑Fi 上配对隔离桌面，发送一条演示消息，确认收到本轮生成的新回复后采样。 |
| `cellular` | 关闭手机 Wi‑Fi 和 VPN，桌面接入独立网络，选中的手机应当没有 ADB 反向转发。用 `--vpn off` 记录发送前的样本。发送新的演示消息后再采样，按实际结果用 `--reply received` 或 `--reply missed`。 |
| `locked`、`recovered` | 开启「锁屏保持连接」，保持屏幕关闭并记录持续时间。锁屏期间由桌面生成新的演示回复。采集锁屏状态，再解锁确认该回复、沿用原配对以及可以继续发送。 |
| `cold-offline` | 确认收到回复后关闭两路网络，从系统停止 App 再重新打开。确认仍能读到已下载的回复后采样。 |
| `update-before`、`update-after` | 在直装渠道触发覆盖安装前后各采样。两次分别提供当时安装的候选 APK，另用演示回复确认原配对仍可用。 |

脚本核对手机上已安装的 APK 字节；两边 SHA‑256 不符或无法读取时会退出并给出原因。记录包含系统实际页大小 `pageSizeBytes`，以及默认网络类型、Wi‑Fi 状态、非蜂窝网络、ADB 反向转发、唤醒状态、深度闲置、省电、是否接电、前台连接服务和构建身份。`cellular` 样本用 `cellularIsolation` 记录设备侧隔离条件。默认路由为蜂窝、Wi‑Fi 关闭、手机上没有活动的其他网络或 ADB 反向转发，且确认关闭 VPN 时，记录为 `met`。观察到条件冲突时记为 `not-met`，证据不足时记为 `unknown`。演示回复结果单独留在 `operatorReported`。完整验收还需核对桌面使用独立网络、实际运营商、收到本轮新回复及手机电源策略。如果需要验证自然进入深度闲置，可在锁屏期间拔线、记录经过时间并核对新回复，再接回 USB 采集恢复后的状态。 [ADB 官方文档](https://developer.android.com/tools/adb) · [Doze 测试说明](https://developer.android.com/training/monitoring-device-state/doze-standby#testing_doze)

## 开发检查

    npm run typecheck
    npm test -- --watch=false

只验证语言切换时，可运行 `npm test -- --watch=false --runTestsByPath src/__tests__/i18n.test.ts src/ui/__tests__/MobileRoot.test.tsx src/ui/__tests__/AndroidSettings.test.tsx`。系统权限提示和 Android 常驻通知采用系统语言。更新 iOS 权限说明后，需重新生成并构建原生工程。

用 `npm run test:update-release` 验证直装更新、启动图标和真机验收脚本，ELF 检查使用 JDK 17 或更高版本。Expo 生成 Android 工程后，用 `./gradlew :android-updater:testReleaseUnitTest` 验证原生更新，Windows 使用 `gradlew.bat`。需要检查工作台真实链路时，在仓库根运行 `npm run test:e2e -- test/e2e/native-mobile-access.spec.ts`。
