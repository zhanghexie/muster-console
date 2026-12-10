# 调度会话存储

交互调度的聊天记录按 session 保存为 SQLite。工作区通过 active pointer 绑定当前会话，也可继续使用已有的独立分支记录。Muster Core 的 Pi 原生会话文件负责重启续聊。外部 Harness 由适配器使用自己的会话机制，工作台保存用于接续的绑定。常规写入只保存对话与必要的会话状态。

## 入口与关键文件

- `src/main/runtimeKernel/schedulerSqlite.ts` 创建数据库、写入正文片段、分页读取、管理 fork 元数据及旧工具数据归档。
- `src/main/runtimeKernel/schedulerSession.ts` 把 `agent:message`、`agent:token`、`agent:done` 和结构性编辑映射到 SQLite。
- `src/main/agent/orchestrator/buckets.ts` 创建 session adapter，并在生命周期边界保存 metadata 或当前 assistant 的变化。
- `src/main/agent/orchestrator/eventBus.ts` 先保存聊天记录，再发布已过滤的渲染事件。
- `src/main/agent/providers/schedulerPiStorage.ts` 在交互调度的 Pi 实例上投影原生会话写入。活会话中的工具输入、结果和推理仍可供当前运行读取。

## 数据流

数据库文件位于 `scheduler-sessions/<session-id>.sqlite`。消息身份、顺序、生命周期和提问等交互卡在 `scheduler_message`，正文在 `scheduler_part`，API、Pi 文件指针、fork 关系和 revision 在 `scheduler_meta`。`scheduler_tool` 和非正文类型的 part 仅用于读取和归档既有记录。

流式正文按正文片段下标追加。提问等卡片的下标随过滤后的片段重新计算。成功交付的交互部件按卡片保存部件路径，压掉正文中重复的部件预览。运行中的工具和思考事件不产生常规聊天写入，旧工具输入、结果、思考和归档摘要也不进入前台历史或查找。底层 ordinal 保留后台消息顺序供恢复和 fork，用户历史与搜索索引使用前台消息序号。后台消息附带的提问、计划卡继续用原消息 ID 发布。

热历史和实时尾页使用 `src/shared/schedulerForeground.ts`。热会话查找按原始顺序分批执行相同的前台投影，每条最多访问一次，按可见消息累计跳转序号。冷浏览按 SQLite 的前台部分索引计算总数和目标位置。冷查找用独立连接在同一索引上按 ordinal 续读，只装载当批的可见消息。两者共用行还原与卡片投影，均无需建立执行 bucket。冷查找在批次间释放读事务，允许其他连接写入。查询用总 revision 减去只追加消息或修改会话元数据的事务次数来识别历史变化，旧库缺少该计数时按零处理。内部记忆证据读取使用完整分页，原始快照仍包含后台消息。

执行 bucket 初始化时先判断库中是否已有消息或会话元数据，空库可接收调用方提供的初始数据。完成旧记录归档后，适配器只读取一次完整快照。改写已存在且位置固定的单条排队用户消息时，在一个 SQLite 事务中更新该行及其正文分段，保留附件、其他行和历史归档。事务提交后才更新执行队列、分叉版本并向界面发布。包含删除或重排的复合编辑仍整体提交。

旧库存留的 `host`、`hostEvent`、宿主插话和明确代理来源可识别。V1 SQLite 首次打开时，宿主按 `mailbox-wake-` ID 索引找到有完整 64 位十六进制哈希的独立收信输入，核对其 `host: true`、非排队、非插话，以及下一条助手的来源后补记归属。新导入相同形状的历史沿用相同判断。普通事件摘要可能随真人回合投递，因此其后的无标记回复继续向用户显示。

## Pi 续聊与旧记录

交互调度的 Pi 会话只写 assistant 正文，思考块、工具调用和结果载荷留在活会话。仅含过程的条目用无载荷节点保留分支与压缩所需的引用。通过调度显式发布的消息以可续聊的正文写入，保留原消息 ID。重启后可接着谈历史对话，回溯工具原始结果只覆盖本次进程保有的运行内容和旧版本已经保存的材料。

模式和计划状态随工作区保留，操作活工具集的回调只绑定到当前 Pi 会话。会话创建成功后接入回调，失败或替换导致会话退休时先解绑再销毁。旧会话的退场只释放自己的绑定，避免清掉已接管的新绑定。重置先退休活会话，再清计划状态并发布空转写。重置后的新消息从空上下文开始，失败后的重试沿用原会话文件。停止请求会结算待答提问，停止后的续发、新建和重试由 `test/e2e/scheduler-session-replacement.spec.ts` 覆盖。

更新不运行历史清理迁移。SQLite 中超期且已完成的旧工具记录沿用原有归档，普通对话正文无需归档。旧 Pi 文件可按原路径继续打开，新追加部分使用当前规则。压缩前生成的对话快照同样过滤旧文件中的工具和思考载荷。独立的 `/record-requests` 仍按用户设置采集实际发出的请求。无头任务、Worker、记忆和安全会话使用各自的原有存储规则。

## 交互调度切换 Harness

- 输入框模型菜单复用 GUI Harness 目录。预检、模型白名单、模型参数和目录代际沿用任务配置的来源与校验。跨 Harness 切换时，确认框提示上下文缓存会失效，点「继续切换」才按工作区写入 `agent-models.json`。取消或按 Esc 回到选择器。同一 Harness 内的模型及参数变更直接提交，旧配置默认继续使用 Muster Core。切换期间的忙状态与工作区来源在提交时重验。原有 Core 模型和思考档可在选回 Core 时使用。记忆会话和其他专用 Pi 消费者继续使用已配置的 Core 模型。
- `agentSession:readHarnessPickerCatalog` 的 dispatch 请求带目标 Harness 时按调度源目录预览，`chat:switchModel` 带同一目标及快照代际时保存。预览和保存不发送模型回合。调度自主唤醒、人工输入、排队与重试共用 `orchestrator/turnExecution.ts`；外部 Harness 使用同一套 GUI Driver 和调度工具投影，宿主审批仍接收本轮原生审批。支持的模型、图片、原生文件权限与接续能力取决于引擎。
- 外部连接按回合创建和回收。已结算的引擎提供续聊标识时，SQLite 的 `harness_checkpoint` 以原生配置、来源和最近回合绑定接续。新引擎或未声明恢复能力的引擎收到程序生成的 [交接历史](free-canvas-create.md#4-交接)，其中近期摘录来自可见聊天正文。`scheduler_history` 按游标读取该文档，模型只传行号与偏移。快照省略排队输入、当前输入、工具载荷、后台过程和图片，过期快照复用交接目录清理。切回 Core 时将有界的近期正文写入新 Pi 会话，首次正常结算后与新 Pi 指针一并提交。完整聊天仍从同一个活动 SQLite 会话分页读取。
- 调度说明的内容摘要随 `harness_checkpoint` 中已结算的原生会话标识保存。说明要在实际发送文本中出现并成功结算才登记摘要。同一原生会话的后续回合和应用重启后的续聊复用这份回执。旧记录缺少摘要、说明改动或新建原生会话时，会在下一次适用回合投递说明。
- 外部回合失败或停止后保留转写，后续由历史继续。宿主结构化通知要等原生回合成功结算才确认消费。创建、提交或回收异常在原调度聊天中呈现；回收未确认时提示重启。Core 的计划档、请求录制、原生插话和手动压缩依赖 Core。外部调度按顺序消费排队输入。
- `test/e2e/scheduler-harness-switch.spec.ts` 用本地模型及模拟 ACP 测试真实 Electron 中的选型、历史读取、停止、诊断和重启。`test/e2e/codex-model-menu.spec.ts` 通过模拟 Codex app-server 核对调度首条发送、同线程续聊、重启和说明变更的 `turn/start` 文本。厂商登录、模型推理与实际能力需要相应服务和平台环境。

## 已知边界

- 调度聊天界面关闭消息分叉能力。底层 `chat:fork` 会话操作保留，由 `orchestrator/sessions.ts` 通过 `orchestratorFork.ts` 生成截止消息的历史和 Pi 种子，保存原会话后切换活动指针。底层回归见 `test/orchestrator-fork.mjs` 和 `test/scheduler-fork-source.mjs`。
- 当前是 clean-break 存储格式，旧 scheduler NDJSON 不提供兼容读取或迁移。
- 旧工具记录归档依赖有效 `createdAt` 和完成状态。缺时间戳或未收口的回合不会自动清理。
- 真实 Electron 主进程内存、Windows/macOS/Linux 真机和安装包验证需要单独进行。
