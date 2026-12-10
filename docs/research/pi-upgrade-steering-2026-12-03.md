# Pi 1.8.0 升级与插话调研

截至 2026 年 12 月 3 日，Muster 的 `pi-ai`、`pi-coding-agent` 和传递依赖 `pi-agent-core` 均锁在 1.4.0。Pi 1.8.0 已发布，值得为长会话、工具取消和模型兼容性做升级验证。插话仍在当前模型输出及其工具批次结束后进入下一次模型请求。用户需要在慢操作结束前改向时，工作台可以提供显式的中断并发送入口。 [项目锁文件](../../package-lock.json) · [Pi 1.8.0 更新日志](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/CHANGELOG.md#180---2026-12-03)

## 1.4.0 之后的主要变化

| 版本 | 与工作台相关的变化 |
| --- | --- |
| 1.5.x | 工具参数改用 `pi-schema` 校验，更新内置模型目录，改进 Anthropic 消息线程和大文件读取。Pi 支持给插话与跟进消息里的图片缩放，Muster 的「立即发送」入口接收纯文本。 [1.5.0](https://github.com/earendil-works/pi/releases/tag/v1.5.0) · [1.5.1](https://github.com/earendil-works/pi/releases/tag/v1.5.1) · [1.5.2](https://github.com/earendil-works/pi/releases/tag/v1.5.2) |
| 1.6.x | 停止工具批次时给尚未开始的调用补取消结果，修复取消 `read` 时的崩溃、部分断线重试和超长会话载入。HTTP 错误及重试也会触发部分供应商的响应钩子。 [1.6.0](https://github.com/earendil-works/pi/releases/tag/v1.6.0) · [1.6.1](https://github.com/earendil-works/pi/releases/tag/v1.6.1) |
| 1.7.0 | 增加终端会话恢复，改进部分 Copilot 模型的提示词缓存，SDK 服务创建时可返回 `models.json` 解析警告。 [1.7.0](https://github.com/earendil-works/pi/releases/tag/v1.7.0) |
| 1.8.0 | 支持新版无状态 MCP，增加 `mcp.json` schema 和扩展用量登记。修复并发 `prompt()` 启动竞态、每个会话常驻技能全文的问题，以及若干上游依赖安全问题。 [1.8.0](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/CHANGELOG.md#180---2026-12-03) |

## 插话对照验证

Pi 的 `steer()` 先提交到引擎内队列。当前模型输出可以继续产生工具调用，Pi 会等整批工具结束后，才把插话添加到下一次模型请求。1.5.1 的图片处理和 1.6.0 的取消结果修复分别发生在入队和停止路径。 [1.8.0 SDK 实现](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/src/core/agent-session.ts#L2418-L2434) · [1.8.0 引擎循环](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/agent-loop.ts)

在 macOS 和 Node.js 24.14.0 上运行两个真实 SDK 版本，用离线模型分别卡住当前模型流、卡住同一批两项工具里较慢的一项。四次试验中 `steer()` 均在 1 ms 内返回 `queued`。夹具等待约 220 ms 再释放模型流或慢工具，此前没有取消信号、插话用户事件或第二次模型请求。释放后，下一次请求才带上插话。这个等待由夹具控制，实际时长取决于在途生成、工具和后续模型响应。工作台当前的转写行为见 [统一排队面板](../features/send-queue-panel.md#交互与已知边界)。

## 升级兼容性

隔离安装的 1.8.0 应用了技能发现、会话上下文区间和审批转写三处 `postinstall` 补丁。补丁应用后，两种插话场景复测通过，已有的宿主隐藏消息持久化和插话测试也通过。1.5.0 起工具 schema 的校验实现有变化。1.8.0 改了 Windows Git Bash 的命令传递，以及 `SessionManager.open(path)` 未提供 `sessionDir` 时的新会话存储目录。工作台内置 Pi GUI 和调度恢复路径显式传入 `sessionDir`，升级时仍应回归旧会话恢复、分叉与压缩、宿主工具参数和审批、打包后的 Worker 加载及 Windows Git Bash。当前验证覆盖 macOS 上的离线 SDK，Electron、真实模型与三平台打包待验收。 [宿主通知用例](../../test/host-notifications-pi.mjs) · [安装补丁入口](../../package.json) · [1.5.0 兼容性说明](https://github.com/earendil-works/pi/releases/tag/v1.5.0) · [1.8.0 兼容性说明](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/CHANGELOG.md#180---2026-12-03)
