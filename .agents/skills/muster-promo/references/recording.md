# 录制与补拍

## 开始前

- 从仓库根目录执行，使用 Node 24、根目录的 npm 依赖、FFmpeg 和 ffprobe。先读 [演示模式](../../../../docs/features/demo-mode.md)、[macOS 宣传录屏](../../../../docs/features/session-replay.md#macos-宣传录屏)。[拍摄计划](../../../../docs/plans/product-launch-media.md) 记录现有镜头和叙事。
- `P=.agents/skills/muster-promo/scripts/promo.mjs`，`JOB=release-demo`。每次选择新任务名。需要复剪、少量补拍时找到最新的原帧归档，设置 `BACKUP` 指向归档根或其 `source`。旧版原帧在制作机的「影片」目录，可用 `ls -dt "$HOME"/Movies/Muster\ Promo\ *` 定位，再核对时间线与版本。不要把个人路径写进项目。
- `node "$P" init "$JOB" "$BACKUP"` 将白名单中的带时间戳帧、原图及手机截图复制到 `.tmp/muster-promo/$JOB/source`。原始备份保持只读。空任务用 `node "$P" init "$JOB"`，适用于仅做某个新片段或准备从头拍摄。只有成片与 GIF 时可以更新文案或单独录制新功能，复剪全片需找回其他镜头的原帧或补拍缺项。
- 桌面拍摄使用现有 macOS 制作工具链。需要 Swift、ScreenCaptureKit 和拍摄进程的屏幕录制权限。重建产品用 `npm run build`。关闭通知、保证前台无人抢焦点，显示器能完整容纳最大 1620 × 900 窗口及四周各 28 px 背景。一次只运行一组录屏进程。Windows、Linux 可执行内容维护与有相应依赖的离线步骤，原生录制请在 macOS 完成。应用自身仍支持三个桌面平台。
- 使用独立示例项目、预设回复和演示实例。浏览器走专用测试沙箱。录制脚本按组启动新 Electron 进程，先核对全部工作区再拍摄。保持 `bin/claude` 只对录制子进程生效。不能读取真实工作区的私有数据，也不能把个人会话、令牌、日志、模拟器目录或演示实例放进媒体仓库。

## 桌面拍摄

`node "$P" shoot "$JOB" web expert` 串行录制中英文。每组都取自产品窗口。组内切换共用同一份演示状态。成功后才替换工作副本对应原帧，失败时检查终端中输出的录制目录与最后一步操作。改变时序、定位器后重跑该组。切勿直接把整份录制临时目录复制到项目里。

| shoot 组 | 可见操作 | 常用 build 导出名（主片另加 film） |
| --- | --- | --- |
| board | 多工作区并行、台前、看板、自由布局、交接 | workspaces stage board canvas-handoff |
| dispatch | 切项目、派发、引擎选择、手动指定、共享待办 | switch-project delegate harness shared-todo |
| tools | 扩展、识屏、虚拟屏 Git | extensions terminal |
| ride | 分屏、寄信、浏览器往返 | festival-mail festival-screen preview |
| cli | 统一输入框文字与图片 | terminal |
| workflow | 工作流定义与运行 | workflow workflow-settings |
| expert | 专家接收长期委托、派 Worker、验收回信 | expert |
| recall | 图形会话写入、CLI 检索 | film |
| memory | 记忆中心 | festival-memory |
| details | 筛选表格、图表、书签、提醒、队列 | details little-things |
| interactive | 交互式时间轴 | little-things |
| web | 三栏收藏、Agent 操作网页并核对反馈 | browser-home agent-browser |

空目录从头录制依次执行各组，先录 ride 为 cli 提供图片。terminal 同时依赖 tools、cli，little-things 同时依赖 details、interactive。tools 在隔离演示环境启用扩展，缺少时会从扩展中心安装指明的演示扩展，离线时可沿用已验证的原帧。失败时不要在个人实例里补装。

## 增加一个镜头

1. 给镜头取语言无关、稳定的短 ID。在 [桌面场景](../assets/desktop/) 中新增 `.mjs`。查阅 [启动器](../assets/desktop/shoot.cjs) 注入的变量和 [交互辅助函数](../assets/desktop/tour.mjs)。模块位于独立进程，按组顺序执行一次。复用相应初始状态，优先以角色、测试标识或稳定元素定位，操作后断言页面可见结果。
2. 在 [组表](../scripts/scenes.mjs) 里登记步骤名、动态原帧 `takes` 和静帧 `stills`。步骤名是模块文件名去掉后缀。用 `await startSet()` 创建有色背景和工作台，用 `await record('功能名', async () => { … }, 毫秒数)` 录制，用 `await see('功能名')` 保存稳定画面。按真实 UI 中的动作修改时长。Swift 录制器在 13 秒后中止单次采集，长操作拆成多镜。
3. 对照 [收藏首页](../assets/desktop/keys11.mjs)、[网页验收](../assets/desktop/verify11.mjs) 和 [专家委托](../assets/desktop/expert11.mjs)。需展示 Agent 行为时让本地预设模型调真实宿主工具，断言回传与画面一致。示例工作流记录只用于展示。禁止用预写答案代替要演示的真实结果。
4. 核对按钮、彩色背景、圆角、侧栏、当前语言、窗口边缘和弹出提示。多工作区须有并行进展。看板先选自由视图并自动布局，等撤销提示消失，确认卡片不相交后再录制状态切换和连线。单独抽检开始、动作中间、结果停留三处。接着按 [同步手册](publishing.md) 接入片中和网页。

## 手机画面变动时

现有镜头用 Android 深色主题专用模拟器，无公网配对。日常桌面补拍可直接沿用归档中的手机原帧。

- `node "$P" prepare-phone "$JOB"` 在任务目录创建独立的 `android-demo/apps/mobile`，使用 [演示入口](../assets/mobile/App.tsx) 和产品的 MobileRoot。确认示例数据符合当前 MobileRoot 模型。仅在该副本安装依赖、构建测试 APK，保持真实 App.tsx 和签名配置不变。按项目移动开发环境设置 Android SDK 与 JDK，在副本执行 `npm ci`、`npm run prebuild -- --platform android`，然后在生成的 android 目录以 Gradle wrapper 构建内嵌 JS 的模拟器包。示例命令为 `./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a`，按模拟器 ABI 改成 x86_64 或其他实际值。此包包含演示数据，禁止作为产品发布。
- 在全新、无个人数据的演示模拟器安装该演示包。设为 1080 × 2400 竖屏、深色模式、无通知，核对最近会话、看板及选项坐标。配置 `MUSTER_PROMO_AVD` 为该模拟器名称、`MUSTER_PROMO_DEVICE` 为对应 `emulator-数字`，需要时指定 `MUSTER_PROMO_PORT` 为 ADB 服务端口。核对 `adb devices` 的端口和序列号。运行 `node "$P" phone "$JOB" --record`。会重启指定模拟器中的演示应用并点击测试数据，不能指向日常设备。
- 已有拍摄文件可执行 `node "$P" phone "$JOB" "$FOLDER"`。每种语言各准备 `zh.mp4`、`zh-recent.png`、`zh-board.png`、`zh-answer.png` 和对应 en 文件。脚本按视频帧时间戳导入。核对片中答复状态与原图一致，再用 `build "$JOB" film mobile`。
