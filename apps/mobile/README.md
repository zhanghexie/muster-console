# Muster 手机 App

[功能与配对说明](../../docs/features/muster-mobile-app.md)

手机工程使用 Expo development build 和自带 JS bundle 的 Release。首次安装依赖后，在本目录运行：

    npm ci
    npm run prebuild
    npm run ios
    npm run android

iOS 本地编译使用 macOS 和 Xcode。连接物理 iPhone 需要能为 Bundle ID 签名的 Apple 开发团队。本地模拟器使用 com.muster.mobile 应用。Android 使用 JDK 17 以及 Android SDK 36。SDK 路径按 Android Studio 或 ANDROID_HOME 配置，Android Studio 自带的 JDK 版本需另核对。

本目录独立管理依赖。桌面与手机共享 packages/mobile-protocol，打包配置保留从手机目录到共享包的相对路径。修改原生依赖后重新运行 prebuild 和对应平台构建。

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

## Android 直装更新

本机测试构建和应用商店构建默认关闭应用内 APK 安装。直装渠道使用一份长期保管的非调试 RSA 签名证书和固定 HTTPS 更新地址。保存证书公钥文件供发布核验使用，密钥库和密码从 CI 或本机凭据管理提供。

| 变量 | 用途 |
|---|---|
| `ANDROID_PUBLIC_CERT` | 供发布命令使用的固定签名证书 PEM 或 DER 文件路径 |
| `MUSTER_ANDROID_UPDATE_URL` | 直装渠道固定的 HTTPS `.jws` 清单地址，APK 与清单使用同一 origin |
| `MUSTER_ANDROID_KEYSTORE`、`MUSTER_ANDROID_KEYSTORE_PASSWORD`、`MUSTER_ANDROID_KEY_ALIAS` | 持续使用的 RSA 发布密钥库、密码与别名 |
| `MUSTER_ANDROID_KEY_PASSWORD` | 密钥密码与密钥库密码不同时设置 |

从手机工程目录生成发布计划。脚本使用固定证书验证当前渠道清单，将其中的版本码加一。首次建立渠道时显式传入 `--first-release`。离线准备时，可从上一次已批准发布保留的 `.jws` 生成计划，使用 `--previous-manifest`。

```sh
npm run --silent release:android -- plan --cert "$ANDROID_PUBLIC_CERT" \
  --channel-url "$MUSTER_ANDROID_UPDATE_URL" --version-name 0.1.1 > release-plan.json
npm run --silent release:android -- build --cert "$ANDROID_PUBLIC_CERT" --plan release-plan.json \
  --commit "$(git rev-parse HEAD)" --output-dir release-candidate
```

构建使用所选提交的临时 Git 工作树和锁文件，版本、版本码与清单地址取自发布计划。构建完成后清理临时工作树。如果 npm、Expo 模板和 Gradle 依赖均已缓存，命令可加 `--offline`。已有签名包可用 `prepare --apk <APK>` 接入同一验包流程。

脚本核对应用 ID、证书、版本、清单地址、安装权限和私有接收组件。直装包包含独立 JavaScript bundle，以及 arm64、armv7、x64 和 x86 的运行库，并通过原生库 16 KiB APK 对齐检查。候选目录包含 APK、签名清单和 `approval.json`。构建入口在审核记录中保存源码提交，下载路径包含版本码和完整 SHA-256。审核这三个文件后，单独记录脚本输出的 `approvalSha256`，并用该值完成本地验证。

```sh
npm run --silent release:android -- verify --cert "$ANDROID_PUBLIC_CERT" \
  --approval release-candidate/approval.json --approval-sha256 "$ANDROID_APPROVAL_SHA256" --phase local
```

发布人员先上传 APK 到清单中的不可变路径，再把同一条命令的阶段改为 `asset`。它会从真实 HTTPS 地址逐字节核验 APK，并确认渠道仍指向计划时的清单。首次上线时验证渠道端点返回 404。使用条件写入或由单一发布人员更新渠道清单，然后执行 `live` 核对线上清单和 APK。工具只读取 HTTPS；发布操作由发布人员完成。

HTTPS 端点完整返回 APK 和清单，响应使用原始字节，不跳转。内容寻址的 APK 可长期缓存，`latest.jws` 应提供重新验证缓存的机制。主机和 CDN 都应禁止覆盖已发布的 APK 对象。手机使用已安装应用的证书核对清单和新安装包，Android 系统会要求用户确认安装。开发签名的旧测试包切换到正式签名时需要重新安装和配对。

## 使用

用包含手机配对功能的桌面工作台打开「设置 → 远程访问 → Muster 手机 App」，生成配对码。手机到「联系人 → 添加设备」扫码或粘贴链接。一台手机可绑定多个独立宿主。

## 开发检查

    npm run typecheck
    npm test -- --watch=false

需要检查工作台真实链路时，在仓库根运行 npm run test:e2e -- test/e2e/native-mobile-access.spec.ts。
