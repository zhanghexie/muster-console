# Harness 接入与跨会话通信审查

2026-12-12 · 工作树基线 `bb2936b5` · macOS，Node 24.14.0。范围为宿主注册、工具桥、GUI / PTY 通信和邮箱持久化。下文的故障复现与行号按审查时的实现记录。整改后的行为见 [会话邮箱](../features/session-mailbox.md) 和 [Harness 接入](../features/gui-harness-integration.md)。

**建议保留统一邮箱和各驱动的原生协议适配，优先修回执和恢复。** 目前有两处能在引擎未收到提醒时把信标成已提醒，一处会让打断信阻塞同一收件人的普通信。另有长信续读故障，以及提醒失败后删除普通信的产品取舍。不同引擎间增加点对点协议无法解决这些共享路径上的问题。

## 接入链路和能力差异

[Runtime Manifest](../features/agent-runtime-registration.md) 与 [GUI 注册表](../../src/main/agentSession/guiWorkerAdapter.ts) 负责运行入口、连接所有权和回收。[工具元数据](../../src/shared/hostTools/meta.ts#L175) 为收发信声明调用方绑定。公开的 `host.mail.send/read` 经宿主投影进入 [寄信](../../src/main/capabilities/hosts/sessions.ts#L875) 与 [读信](../../src/main/capabilities/hosts/mailbox.ts)。[寄信服务](../../src/main/messages/deliver.ts) 解析可信寄件人和目标工作区，持久化后再安排唤醒。收件方主动读正文，寄件方可看已读回执。业务完成需显式回信。这个边界应保留。

| 接入 | 宿主工具及忙时打断路径 | 验收重点 |
|---|---|---|
| [Core](../../src/main/agentSession/drivers/pi/workerEngine.ts#L762) | Pi SDK 工具，打断邮件可走 steer，等待事件另有隐藏宿主通道 | 区分用户插话、宿主提醒、事件材料及其授权来源 |
| [外部 Pi / OMP](../../src/main/agentSession/drivers/externalPi/driver.ts#L446) | 临时扩展桥，逐轮检查桥接状态。忙时原生投递返回 unsupported | 检查桥接未就绪、停止及旧连接迟到事件 |
| [Claude GUI](../../src/main/agentSession/drivers/claude/driver.ts#L573) | SDK 进程内 MCP，优先信先进入待投队列，interrupt 后等待 result 再消费 | queued 只表示入队，需覆盖消费前断连 |
| [Codex GUI](../../src/main/agentSession/drivers/codex/driver.ts#L559) / [ACP 家族](../../src/main/agentSession/drivers/acp/driver.ts#L903) | 前者使用受管 app-server，后者通过 session/new 或恢复请求注入 stdio MCP。两者的忙时原生插话均返回 unsupported | 邮箱打断走停止确认后再唤醒。不能把取消请求发出当作已停止 |
| [Muse](../../src/main/agentSession/drivers/muse/driver.ts#L622) / [ZCode](../../src/main/agentSession/drivers/zcode/driver.ts#L703) | 每回合宿主 HTTP MCP，原生插话返回 unsupported | 逐版本验证工具发现、实际调用、关闭撤权与恢复 |
| [Codex TUI](../../src/main/runtime/builtins/scripts/_codex-native.mjs#L227) / [OpenCode TUI](../../src/main/runtime/builtins/scripts/opencode.mjs#L161) / [Claude TUI](../../src/main/runtime/builtins/scripts/_claude-native.mjs#L92) | 依次使用私有 app-server、同一 TUI 的 HTTP、可选 Channels。各自判断空闲和打断能力 | 检查同一线程、进程代次与回执。未知结果禁止切键盘重投 |
| [声明式终端](../../src/main/runtime/host.ts#L389) / [基础 TUI](../../src/main/runtime/builtins/scripts/_basic-tui.mjs) | 可启动，未提供通用原生恢复和可靠在线投递承诺 | 键入提醒成功不能证明该进程有可用的读信工具 |

普通 GUI 提醒只在空闲时发送。上表的忙时打断指邮箱 `interrupt`，与用户点击「立即」及 [waitFor 抢占](../../src/main/resumeWait/runtime.ts#L222) 分开。[邮箱文档](../features/session-mailbox.md#L153) 的 Codex 行有漂移。GUI 驱动已使用 app-server。普通 TUI 邮箱提醒由 [communication.ts](../../src/main/messages/communication.ts#L24) 设置 `idleOnly=true`，不会进入要求 `!input.idleOnly` 的 queue/add 分支，原生路径确认 idle 后走 turn/start。

## 优先修复的可复现问题

### 1. 远程回合中的打断信被误报成功

在 `test/gui-host-lifecycle.mjs` 的 makeHost / makeFakeDriver 夹具中，用 `sendWorkbenchRemoteInput` 在现有 GUI Worker 上启动远程回合。驱动收到远程输入后，调度调用 `sendInterruptMail`。远程正常输出并结束，再次 flush 邮箱。

结果为 `interruption=accepted`、`deliveryMethod=sent` 和 `wake=notified`。实际驱动 receiveMessage 调用 **0 次**，宿主排队 **0 条**，总共只发送原远程输入 **1 次**。历史中没有提醒，信仍未读。

[GUI 发送层](../../src/main/agentSession/host/messaging.ts#L231) 保护远程回合，返回 `ok:true, steerUnsupported:true`。[GUI 语义日志](../../src/main/agentSession/host/messaging.ts#L74) 排除了这种结果，[邮箱适配层](../../src/main/messages/communication.ts#L42) 却只判断 ok 并默认补 sent。[打断路径](../../src/main/messages/interrupt.ts#L83) 随即写 notifiedAt，阻断后续唤醒。

建议将远程占用明确映射为 deferred，保留远程回合保护。测试应断言远程执行时不插话、不停止、无成功回执，空闲后只提醒一次，主动已读则不再提醒。

### 2. GUI 冷启动失败后未读信失去自动唤醒机会

使用同一 GUI 夹具，让空闲 Worker 的 driver.connect 明确失败。寄普通信，flush，等待回合失败收口，再 flush。实测连接 **1 次**、驱动 send **0 次**，历史中有宿主提醒和启动错误，邮箱却已写入 sent 和 notifiedAt，仍未读。

[sendInner](../../src/main/agentSession/host/messaging.ts#L382) 在写历史、异步启动回合后立即返回 ok。[transport](../../src/main/messages/transport.ts#L57) 将受理传回 [wake](../../src/main/messages/wake.ts#L335)。实际 [引擎提交](../../src/main/agentSession/host/turn.ts#L338) 在此之后，可能根本没有发生。现有合同允许宿主受理先返回，风险在于明确未提交后缺少恢复路径。

建议沿用 [waitFor 的 submitted 与 confirmed 区分](../../src/main/resumeWait/runtime.ts#L214)，把提醒与 executionTurnId 关联。明确未提交时恢复待投，结果未知时保留人工核查。必须一起处理 GUI 历史 ID、gui.delivery 和 mailbox.wake 三处去重，仅清 notifiedAt 仍可能被旧成功回执短路。测试应覆盖首次连接失败、恢复后只交付一次、提交后回执丢失不重投。

### 3. 一封待重试打断信会阻塞普通信

复用 `test/mailbox-runtime-communication.mjs` 的 world。先让打断返回 deferred，再加入普通信。目标转 idle，模拟接入对普通信可返回 accepted，对打断改为 unsupported。连续 flush 三次，所有请求仍是 interrupt，普通通道调用 **0 次**，两封信都未提醒。另一组撤销父子关系，整批都被写入打断权限错误。

[批次选择](../../src/main/messages/wake.ts#L214) 先混合两类信，[重试](../../src/main/messages/wake.ts#L319) 只要有待打断信就对整批校验打断权限并强制 nativeOnly。初次调用中的 [停止兜底](../../src/main/messages/interrupt.ts#L25) 没有在后台重试路径复用。

建议按投递意图、权限和目标代次分批。先隔离无权限信，普通信按空闲规则独立推进。延迟后才发现不支持打断时，若原回合已结束，直接在空闲边界提醒，禁止中止后来启动的回合。保留未知结果不重放的约束。

### 4. 长信续读可混入旧信并产生无效游标

同一邮箱先寄 `ABCDEFGH` 并读完，再寄 `123456789`。默认未读模式以 length=5 收取，后续只带返回的 cursor 和相同 length。

| 页 | 实测 |
|---|---|
| 第 1 页 | 12345，hasMore=true |
| 第 2 页 | 6789 和旧信 ABCDE，hasMore=true |
| 第 3 页 | 报「游标对应的正文不存在」，两封正文均在 |

[receive.ts](../../src/main/messages/receive.ts#L57) 首次过滤已读，部分正文没有记录跳过的旧序号。续页允许重放并将未完信移到队首。完成新信后又处理旧信，使 [positions 与 body](../../src/main/messages/receive.ts#L88) 相互矛盾。旧信较短时还会出现位置回退，保存末页游标后再次收到新信。

建议首次跳过已读前缀时记录安全下界，续页排除同工作区早于未完信的项，保证每个工作区序号单调。保留相同输入游标可重放及其他工作区独立续收。补测前置已读长信、短信、跨区时钟倒退和空页再拉取。

### 5. 正文短写仍返回 stored

在临时邮箱用故障注入让 [唯一一次 fs.writeSync](../../src/main/metaAgent/messageStore.ts#L165) 对 31 字节 ASCII 正文仅写入 5 字节并返回 5。寄信仍返回 stored，索引 bodyChars=31，读正文只得到 5 个字符且被标读。该实验验证异常处理缺口，未测量真实磁盘上的发生率。

建议完整写入并处理零进展，失败时清理本次创建的残片，读时检查正文长度或摘要，校验失败不标读。另测写入中途异常后以同一幂等键重试。

## 需要单独决定的可靠性策略

- [第五次明确提醒失败即删除普通信](../../src/main/metaAgent/messageStore.ts#L239) 是 [现有测试](../../test/mailbox-wake-errors.mjs#L97) 明确保护的策略。路由暂停也可触发，删除邮箱行和正文后，同键重寄被拒。建议耗尽时停止自动提醒并保留可查原信、失败原因和人工恢复入口，留存期限独立管理。不要用自动重放处理不确定投递。
- [单封读信](../../src/main/messages/read.ts#L38) 对 6 字符正文传 bodyOffset=999，实测返回空串且 read=true。建议拒绝越界或保持未读。[幂等比较](../../src/main/metaAgent/messageStore.ts#L192) 同键同正文把主题 A 改 B，实测静默返回原信 A。建议比较规范化主题，或明确约定主题不参与冲突检查。

## 性能与验证

[整账本查询](../../src/main/metaAgent/messageStore.ts#L112) 在主进程同步读取并解析所有 entry_json。[指定 ID 读信](../../src/main/messages/read.ts#L24)、[回复定位](../../src/main/messages/deliver.ts#L91) 和 [空闲扫描](../../src/main/messages/wake.ts#L384) 都会用到它，唤醒过程还会重复读取。临时 SQLite 邮箱中反复单读同一封已读信，指定工作区，增加其他会话的 160 字符邮件。各测 13 次，去掉前两次取中位数，单位毫秒。

| 无关邮件数 | 单封读信 | 只读整账本 | 现有按 ID 查索引行 |
|---:|---:|---:|---:|
| 0 | 0.24 | 0.03 | 0.03 |
| 1,000 | 3.12 | 1.93 | 0.02 |
| 5,000 | 9.49 | 8.49 | 0.02 |
| 10,000 | 27.44 | 25.14 | 0.06 |

按 ID 查行仅作定位成本参照，不含权限、读正文及回执。先在单封、回复和打断查询复用 readAgentMessageEntry，保留双方可见性、跨区重名检查与旧 askId 兼容。再为收件人、发件人、未读待提醒及 sequence 建可查询索引，空闲时仅查目标邮箱。避免用跨异步边界的旧快照代替提交前复查。

**接入验收建议**：按产品、GUI / TUI、版本和平台记录可启动、工具已注册、实际读写成功、忙时策略、恢复能力及最近验证时间。用隔离工作区和受控模型，按驱动族跑双向寄信、长信续读、回复关联、重启与取消。记录 messageId、会话、回合、接入代次和状态变化，避免记录正文。日常以一条参考接入对各族做双向测试，再覆盖高频异构组合。宿主健康检查只看协议和日志，无需模型回合。

本次执行的有界专项命令如下。

```sh
node test/run.mjs mailbox-runtime-communication mailbox-receive mailbox-wake-errors mailbox-interrupt.mjs mailbox-scheduler semantic-mailbox-wake harness-integration runtime-manifest builtin-native-communication host-tool-gateway-turn-binding acp-driver-replay claude-driver-replay codex-driver-replay pi-driver-replay
```

原命令 13/14 文件通过。Claude 回放的四条 MCP 用例因 [测试编译助手](../../test/helpers/shared-compile.mjs#L111) 的临时 zod 包仅导出根入口，无法解析 [zod/v4](../../src/main/agentSession/drivers/claude/hostTools.ts#L30)。隔离副本只补子路径导出后该回放通过。审查阶段未改仓库测试夹具。另做了上述临时故障实验，使用真实宿主逻辑、临时存储和模拟驱动。没有执行全量、供应商在线推理或 Windows、macOS、Linux 的真实产品端到端互通验收。


## 整改验证

2026-12-12 在后续工作树上实施了上述五项改造。GUI 提醒等待原生回执，远程占用明确暂缓，已提交但无法确认的结果不重投。打断与普通提醒分批，五次明确失败只暂停提醒。长信、短写、主题冲突和越界标读已补回归。工具目录和会话详情提供通信声明及连接状态，原信通过显式 replyTo 记录对方答复或交付。已修复测试编译助手的 zod/v4 子路径和 GUI 看板测试缺失的会话查找依赖。

使用 `node test/integration/mailbox-read-benchmark.mjs` 重测。同一工作区有 0、1000、5000、10000 封无关信时，按 ID 读一封已读信的中位数依次为 0.136、0.138、0.083、0.273 毫秒。万封时直接读整账本为 14.866 毫秒。两次采样分开执行，受系统负载影响。回归测试还检查了单封读取、回执、回复定位与目标唤醒不解析无关信头。

本轮 33 个定向测试文件通过，包括 123 组 GUI 宿主生命周期测试。互通矩阵检查 29 个内置运行入口的声明和 11 组模拟端点。真实供应商版本与三平台产品互通验收仍需单独进行。
