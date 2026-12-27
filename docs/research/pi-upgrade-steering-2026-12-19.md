# Pi 1.10.0 升级与插话复测

截至 2026 年 12 月 19 日，[Pi 最新稳定版](https://github.com/earendil-works/pi/releases/tag/v1.10.0)为 1.10.0。调研开始时 Muster 的 `pi-ai`、`pi-coding-agent`、`pi-agent-core` 均为 1.4.0。后续[仓库依赖](../../package-lock.json)已升至 1.10.0，[调度和内置 Pi 会话](../features/send-queue-panel.md#交互与已知边界)默认合并连续插话。若目标是让第一条插话更快生效，升级没有直接收益。

## 上次调研后的三次发布

更早的模型、会话和工具取消改动见 [1.4.0 至 1.8.0 调研](pi-upgrade-steering-2026-12-03.md)。下表沿用上游更新日志日期。

| 版本 | 主要变化 |
| --- | --- |
| [1.9.0](https://github.com/earendil-works/pi/releases/tag/v1.9.0) · 12 月 9 日 | 支持 Google AI Ultra 登录。Code Mode 用 `api()` 按需查询工具签名，工具说明缩短到约原来的三分之一。 |
| [1.9.1](https://github.com/earendil-works/pi/releases/tag/v1.9.1) · 12 月 10 日 | 系统提示词标明当前模型。修复 stdio MCP 关闭卡住、Windows 残留子进程和中日韩文字长会话重绘慢的问题。 |
| [1.10.0](https://github.com/earendil-works/pi/releases/tag/v1.10.0) · 12 月 11 日 | 支持 GPT-6.3 Astra，修正 llama.cpp 和 Qwen Token Plan 的思考档位、切换模型后扩展读到旧模型名、同一份 `AGENTS.md` 重复加载等问题。Code Mode 只在实际访问尚未连好的 MCP 服务时等待。 |

上游报告的 5 万行会话单帧耗时从 57 ms 降到 8 ms，测的是 Pi 终端。Muster 使用 Electron 渲染聊天，第三方 MCP 也走[宿主的共享服务](../../src/main/agent/providers/piProvider.ts#L623-L625)。这两项提速需要分别评估。

## 插话什么时候进模型

在 macOS、Node.js 24.14.0 下，分别用两版真实 `AgentSession` 和离线模型测试。让模型暂停输出，或让同一批两个工具中的一个完成、另一个等待。此时连续调用两次 `steer()`，两版均在 1 ms 内确认入队。人为等待约 210 ms 再释放，期间都没有中断工具或发出第二次请求。等待时间由测试控制，实际取决于模型输出和工具耗时。

| 两版 SDK 的设置 | 释放后的第一次模型请求 | 第二条插话何时可见 |
| --- | --- | --- |
| 默认 `one-at-a-time` | 带第一条 | 再下一次请求 |
| `steeringMode: "all"` | 带两条 | 和第一条同时可见 |

[1.10.0](https://github.com/earendil-works/pi/blob/v1.10.0/packages/agent/src/agent-loop.ts#L251-L304) 和 [12 月 19 日的开发分支](https://github.com/earendil-works/pi/blob/f7244729b24febda065c0eba64b63e3e58dce86a/packages/agent/src/agent-loop.ts#L251-L304) 都在当前输出和工具批次结束后读取插话。[长工具期间投递插话的提议](https://github.com/earendil-works/pi/issues/12846)被自动关闭，仍标为未分诊。

[工作台收到入队回执就切分聊天记录](../features/send-queue-panel.md#L166-L169)，用户会先看到消息，模型稍后才能读到。连续补充指令可先评估合并投递。需要立即改变方向时，建议另设“中断并发送”，先确认停止和待发消息的归属，避免重复执行。

开发分支还有独立的 [Pi Roam](https://github.com/earendil-works/pi/blob/f7244729b24febda065c0eba64b63e3e58dce86a/apps/p4/README.md)，每个会话使用独立 Worker。[队列设计](https://github.com/earendil-works/pi/blob/f7244729b24febda065c0eba64b63e3e58dce86a/apps/p4/docs/target-api.md#L2030-L2041)允许停止时把尚未投递的手输消息按顺序退回草稿，多台设备只能取回一次。升级嵌入式 SDK 不会自动获得这套交互。

## 直接升级会遇到什么

1.4.0 通过主进程类型检查。隔离换到 1.10.0 后发现两处不兼容。两项上游变更都早于 1.8.0，上次的安装补丁和宿主通知验证没有覆盖这两条路径。

1. [Pi 1.5.0](https://github.com/earendil-works/pi/releases/tag/v1.5.0) 移除 `pi-ai` 对 TypeBox 的直接导出。扩展加载器提供的兼容处理不覆盖[调度宿主的直接导入](../../src/main/agent/providers/piProvider.ts#L231-L261)。隔离调用当前注册函数，注册 `host.scheduler.policy.get` 时访问 `Type.Object` 抛错。`host.config.get`、`host.instances.list` 也走同一分支。
2. [Pi 1.7.0](https://github.com/earendil-works/pi/releases/tag/v1.7.0) 移除了安装遥测和对应设置。[记忆整理会话](../../src/main/memory/curator/pi.ts#L169-L173)仍传入 `enableInstallTelemetry`，导致类型检查失败。

在临时源码副本中把兜底参数改成标准 JSON Schema，移除上述废弃设置，主进程类型检查通过，调度默认目录的 73 个工具全部注册成功。仓库升级时采用了这两项改动。

隔离安装的 1.10.0 可应用当前两项安装补丁。定向用例 `host-notifications-pi`、`pi-skill-discovery`、`core-context`、`scheduler-worker-routing`、`turn-changes-pi-session`、`model-request-capture` 均通过。这些用例没有覆盖上面的完整注册路径。升级时补充了[调度 Electron 测试](../../test/e2e/scheduler-send-queue.spec.ts)和[内置 Worker 测试](../../test/gui-pi-worker-delivery.mjs)，检查实际模型请求里的工具注册和连续插话。验证使用 macOS 本机、本地模型夹具和开发构建，未实测外部模型、发行安装包或 Windows、Linux 真机。
