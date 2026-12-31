# 回合与工具调用身份

每次调用只认一个执行者。Worker 来信可以唤醒调度，调度派活可以启动 Worker。两条路径都由接收端根据自己的会话重新绑定身份。等待条件、邮件寄件人、事件载荷、提示词和模型传入的字段只能描述这次工作。

## 为什么要分开触发方与执行者

Node 的 `AsyncLocalStorage` 会把创建异步资源时的上下文传给定时器、Promise 回调等。过去调度标记、Worker 会话和工作区各自保存。Worker 发信时安排的 `setImmediate` 可能沿用发信方会话，续接回合又设置了调度标记。创建工具因此要求传 `asSubagent`，交付工具也会拒绝本来有权核验的调度。仅修改这两个判断会让真正的 Worker 有机会获得额外权限。

[agentScope.ts](../../src/main/agent/agentScope.ts) 用一个 `Frame` 保存本次调用的上下文。角色由 `ExecutionContext.principal.kind` 唯一确定。调度持有工作区、调度分支和适用的远程范围，Worker 持有宿主绑定的会话，人工和宿主调用各有独立入口。`cause` 记录触发方式，`turnId` 标识回合。单独设置工作区、传入工具调用 ID 或进入 GUI 通道都不能授予角色。

## 交接与入口

新工作用 `runOutsideAgentScope` 清除调用身份、调用关联、交付来源、桌面授权、用户原文、记忆污点、无头标记和调度发布上下文。原调用在回调退出后继续使用自己的身份。一个工具内展开的子动作保留本次调用的授权和关联。同一 Worker 内再包一层调度函数也不能晋升。

| 路径 | 身份由谁建立 |
| --- | --- |
| 普通收信、[条件续接](resume-wait.md)、重试、交互调度 | [调度回合](../../src/main/agent/orchestrator/turnExecution.ts) 在召回和执行前隔离来源。[交付来源](../../src/main/agent/orchestrator/deliveryOrigin.ts) 固定宿主回合、分支、远程授权和原文证据。Pi 与外部 Harness 共用 [调度工具入口](../../src/main/agent/providers/schedulerCatalogTool.ts)。外部连接只能恢复创建时捕获且仍有效的来源。 |
| 手机 App 和消息渠道 | [原生 App 配对](../../src/main/mobileRemote/schedulerGrants.ts)和[消息渠道绑定](../../src/main/messaging/remoteBindingService.ts)提供按授权代际隔离的撤销信号。宿主已受理的手机请求不依赖 WebRTC 连接。收信与等待分别从原派单和登记方读取归属，经过自治回合闸后复核当前调度分支与有效授权。 |
| GUI / ACP Worker | [回合启动和恢复](../../src/main/agentSession/host/turn.ts) 隔离发送方。[连接](../../src/main/agentSession/host/connection.ts) 在异步准备前捕获会话代际。[网关](../../src/main/agentSession/tools/gateway.ts) 在预检及实际执行时复核连接与回合，[工具适配器](../../src/main/agentSession/tools/catalogHostTools.ts) 绑定 Worker。GUI 通道也承载外部调度。 |
| PTY 与外部扩展 | [Shell API](../../src/main/protocol/shellApi.ts) 核验令牌，读请求体前捕获请求头已确定的会话，匿名请求仍限原有公开子集。[扩展](../../src/main/extensions/executeExtensionHostTool.ts) 按已批准的工作区和关联会话执行，并复查策略。 |
| 工作流、CLI 和无头任务 | [工作流](../../src/main/workflow/wiring.ts) 与 [CLI](../../src/main/cliRuns/wiring.ts) 在目标工作区开启独立任务。[无头 Pi](../../src/main/agent/providers/piProvider.ts) 使用独立回合，沿用无头工具可见性限制。 |
| 队列和重启恢复 | [派活队列](../../src/main/tasks/delegateQueue.ts) 在隔离环境中认领，按记录复核后重新绑定原身份。校验依据见 [自动派活](worker-routing.md)。不持久化可执行的调用上下文。 |
| 人工判定 | [会话 IPC](../../src/main/ipc/sessions.ts) 为人工预览、核验、标记已处理、完成并归档建立人工身份。其他入口不得靠调用参数声明人工审核。 |

## 调用生命周期

[执行器](../../src/main/capabilities/executor.ts) 要求显式传入 `execution`，并核对它与当前调用中的对象相同。复制、序列化、在另一并发调用中使用或在调用结束后重放均会失败。展开域动作后再次过滤内部信封，按已认证的 Worker 重绑参数。业务处理器用 `currentPrincipal()` 分派角色。只读取一个字段时，可使用基于同一身份的只读函数。

回合被取代、分支变化、停止、会话归档、连接替换或远程授权撤销后，宿主拒绝旧调用。审批、排队、附件准备等操作可能跨越这些变化，提交前须再校验。只读工具在返回结果前也会核验调用，防止旧分支的查询结果流入后续回合。Worker 受交付要求约束的写入还要复核当前要求。已经发生的外部操作以实际回执为准，身份失效不会撤回已执行的动作。

[工具调用关联](../../src/main/runtimeKernel/toolInvocation.ts) 只用于追踪和去重。同会话的新回合获得新调用 ID。工具日志、模型参数、当前选中的工作区和唤醒文案都不能替代原调度分支或远程配对。详见 [交付与核验](worker-delivery.md) 和 [会话邮箱](session-mailbox.md)。

## 验证

- `npm run test:e2e -- test/e2e/scheduler-wake-identity.spec.ts` 在隔离 Electron 中由 Pi Worker 发信，命中原调度登记的 `waitFor`。相同的顶层 Codex GUI 派活请求由发信 Worker 执行时须被拒绝，由续接后的原调度执行时须成功。原调度还要按 `deliveryRef` 核验之前的交付。Pi 使用本地模型脚本，Codex 使用本地 app-server 夹具，检查驱动实际收到的任务。
- [手机回归](../../test/e2e/native-mobile-access.spec.ts) 覆盖断线、排队、重连、撤权和依原文验收。`waitFor(mail)` 用例还检查手机离线时继续创建顶层 Codex 会话，并确认测试驱动收到任务。`test/remote-scheduler-wake.mjs` 检查不同配对、桌面来信和等待分批。`test/orchestrator-desktop-turns.mjs` 检查 SQLite 恢复和延迟准入。
- `node test/scheduler-wake-identity.mjs` 用临时 SQLite、真实投递及工具处理器，验证 Worker 发信后经两种路径唤醒调度，均可跨 Harness 派活并核验原任务。模型、目标引擎和进程启动使用替身。
- `node test/agent-scope.mjs`、`node test/catalog-executor.mjs` 覆盖嵌套、并发、调用结束、复制重放及撤销。`npm run test:audit -- agent-execution-boundaries` 检查身份签发入口及执行器接线。
- `node test/gui-host-gateway-preflight.mjs`、`node test/worker-binding.mjs`、`node test/delegate-recovery.mjs` 覆盖延迟执行、归档恢复、参数伪造及排队期间要求变化。
