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

## 使用

用包含手机配对功能的桌面工作台打开「设置 → 远程访问 → Muster 手机 App」，生成配对码。手机到「联系人 → 添加设备」扫码或粘贴链接。一台手机可绑定多个独立宿主。

## 开发检查

    npm run typecheck
    npm test -- --watch=false

需要检查工作台真实链路时，在仓库根运行 npm run test:e2e -- test/e2e/native-mobile-access.spec.ts。
