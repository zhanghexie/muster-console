# DeepSeek Harness Computer Use 迁移可行性

2026-12-10 对照 DeepSeek Harness `dsh-v0.2.3-alpha.4`（`da0d984`）和 Muster `4874b8d9`。结论是优先用现有驱动打通截图坐标的后台点击，再用真实任务数据决定是否移植 DeepSeek 的原生实现。[DeepSeek 预发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.4)

## Windows 真机对照

在 Windows 11 x64 上，用同一个隔离 Electron 窗口作目标。目标按钮有可识别背景色和独立计数器，覆盖窗口为红色。DeepSeek 使用 npm 发布的 `@deepseek-ai/dsh-cua-windows@0.2.3-alpha.4`，通过原生 helper 的私有 JSONL 协议调用。Muster 的基线使用仓库固定并校验散列的 Cua Driver 0.59.4，通过私有 MCP 调用。两边只操作测试窗口。每次输入后读取按钮计数，并比较系统前台窗口。

| 场景 | DeepSeek Windows helper | Muster 固定的 Cua Driver 0.59.4 |
| --- | --- | --- |
| 目标窗口被另一个窗口覆盖 | 取得目标 PNG，抽查像素正确 | 取得目标 PNG，抽查像素正确 |
| 对覆盖窗口下的目标按截图坐标后台点击 | 按钮计数从 0 变 1，前台窗口未变 | 按钮计数从 0 变 1，前台窗口未变 |
| 最小化后直接截图 | `WINDOW_MINIMIZED` | 本次未测 |

完整对照重复两次，结果一致。DeepSeek 也读到了测试按钮的 UI Automation 树，并确认连接关闭。Muster 的窗口合同模拟用例和驱动传输用例通过。原生对照未经过两边的产品会话与模型路由。Windows ARM64、macOS、Linux X11 和 Wayland 未做本次真机对照，也未测跨应用任务成功率。[DeepSeek Windows 截图实现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/cua-windows/native/entry/WindowCapture.cs) · [Cua Driver 0.59.4 点击实现](https://github.com/trycua/cua/blob/01207bbf0ddcc0f2bb9642322c4e8b4b02319d1b/libs/cua-driver/rust/crates/platform-windows/src/tools/click.rs)

Muster 的公开入口目前只接受语义动作的 `target.delivery`，截图坐标分支会拒绝该字段。`CuaSemanticSession.clickPoint()` 将坐标点击固定为 `foreground`。因此，同一底层能力在隔离对照中可用，模型走公开工具时却无法选择。在 Windows 和 macOS，窗口截图点击与其他键盘、滚动、拖拽动作也分属不同工作流。优先统一这两处路由，并核对模型收到的是图片内容还是文件路径。[入口参数与分流](../../src/main/capabilities/hosts/desktop.ts#L370) · [坐标点击派发](../../src/main/desktop/cuaSemanticSession.ts#L184) · [模型截图交付与动作协议](../../resources/skills/desktop/SKILL.md)

## 可复用范围

| 接入方式 | 适用范围与代价 |
| --- | --- |
| 外挂 `dsh --profile cua-mcp` | 可做独立试验。公开工具提供 API 参考、持久 TypeScript 执行及重置。应用和系统输入授权由上游 profile 与 MCP elicitation 处理，模型收到独立工具面。集成前需核对 Muster 的任务授权、可见停止与未知结果规则。 |
| 复用原生 helper | Windows 用 UI Automation、Windows Graphics Capture 和定向窗口消息。macOS 用 Swift、AX、ScreenCaptureKit，部分后台投递依赖私有 SkyLight。原生接口有自己的应用/窗口句柄、快照和取消协议，需要为 Muster 的目标身份、图片与坐标、错误和清理写适配。Windows 文档说明接纳 HWND 后仅检查句柄仍有效，Muster 的窗口代次与目标身份复核仍有用途。 |
| 复用交互策略 | 优先语义动作和明确的窗口后台投递，后台能力不足时提供明确原因。独立考虑恢复窗口、前台激活和系统键鼠。借鉴可选的语义树差量及精简截图回传，以同模型任务对照验证轮次和成功率。 |

官方 bundle 只支持原生 Windows 和 macOS。Windows x64 有现成 helper，ARM64 需提供对应构建。Windows 后台鼠标在 UWP、WPF、WinUI 上有限制，滚轮仍走系统指针。macOS 需要匹配系统权限与 helper 签名。Linux X11 和支持的原生 Wayland 继续需要 Muster 当前后端。DeepSeek 仓库采用 MIT，复用源码须保留许可声明，分发还需检查所选构建产物和第三方依赖的声明。[Computer Use 子系统](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/docs/subsystems/computer-use.md) · [MCP profile](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/cua-mcp/README.md) · [Windows 提供方](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/cua-windows/README.md) · [macOS 提供方](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/cua-macos/README.md) · [MIT 许可](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/LICENSE)

下一次验证应走真实 `host.desktop.run`，先复现截图坐标点击导致的前台路径，再把 `background_unavailable`、旧截图、停机及未知回执作为回归用例。用易复现的应用操作分别记录定位、派发和实际效果，按平台检查。这轮仅添加调研记录。[Muster 桌面控制现状](../features/desktop-control.md)
