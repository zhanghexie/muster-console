# Worker 交付、返工与核验

普通调度任务从 `host.sessions.create` 开始，在同一个 Worker 上保存当前交付、证据和裁决。调度可核验一份报告、要求补做、处理归档或按现有权限合入隔离分支。收信、核验、人工验收、Git 合入和向用户发布各有独立回执。

## 入口和所有权

[调用身份](agent-execution-context.md)在工具开始时固定。调度审核核对原工作区、调度分支和远程配对。人工审核由下列会话 IPC 建立身份。Worker 发信触发续接时，调度保留自己的审核权限，Worker 本身仍无权自审。已受理的[手机派单](muster-mobile-app.md)按原配对核验，手机断开连接后仍可在普通收信或等待续接时读取同一任务的已存验收条件。后台回合不能以新信件替代用户原话，新增或修订用户条件需要新的有效用户输入。单独传递 `initiatedBy`、`deliveryRef` 或工具调用 ID 都不能授予判定权限。

| 入口 | 负责的事实 |
| --- | --- |
| [创建](../../src/main/capabilities/hosts/creation.ts)、[委派](../../src/main/tasks/delegate.ts)、[注册](../../src/main/sessions/createTerminal.ts) | 固定调度分支、请求和来源授权。带任务的普通顶层调度 Worker 在持久注册时建立 R1。`notifyOnCompletion:false` 只关闭合成回执 |
| [会话类型](../../src/shared/workerDelivery.ts)、[会话管理](../../src/main/sessions.ts) | `workerDelivery` 保存当前轮摘要。`commitDelivery` 在原 `SessionPersister.commitChanges` 上比较行、工作区、工作树归属、预期对象和决策前提，严格写成功后发布。`acceptanceLog` 保留最近 40 条决定 |
| [交付服务](../../src/main/tasks/workerDelivery.ts)、[轮次](../../src/main/tasks/deliveryRounds.ts) | 监听阶段、GUI 收口、CLI 空闲，按会话串行处理执行关联、证据更新和通知。旧会话无版本字段时沿用原协议。工作流仍按运行与尝试结算，子代理向父会话汇报 |
| [裁决](../../src/main/tasks/deliveryDecisions.ts)、[策略](../../src/main/tasks/deliveryPolicy.ts)、[返工](../../src/main/tasks/deliveryReturn.ts) | 复核原调度、工作区、当前授权、回执和宿主资格，绑定操作和裁决对象。用户通过现有 IPC 和看板确认 |
| [观察](../../src/main/sessions/observe.ts)、[能力入口](../../src/main/capabilities/hosts/sessions.ts)、[会话 IPC](../../src/main/ipc/sessions.ts) | 目录、详情、短期预览、单项与批量操作。`sessions:deliveryPreview`、`sessions:review`、`sessions:markProcessed`、`sessions:completeAndArchive` 走相同判定 |

交接前的工作由[持久委派队列](worker-routing.md#已接受的排队委派)保存。`creationKey` 复用同一工具调用，`queueId` 和 `queueRevision` 标识可撤销的排队项。入队还没有可审 Worker。工作流及独立 CLI run 继续使用原恢复者。

[跨设备调度](device-dispatch.md)仍由发起端持有交付记录。执行端只返回对应回合的回复、提交增量和有证据的模型声明。发起端校验任务分支与回合身份后再提交声明，未提交修改、断线或普通对话结束都不能直接作为交付成功。看板退回时，返工信与最新交付要求通过[会话邮箱](session-mailbox.md)交给原执行会话，继续在上一次确认的任务提交上修改。

## 一次交付的生命周期

升级前没有版本的普通 Worker 默认保留原流程。对已收口、可处理且无待审批的旧任务，同工作区的本地调度在详情中可取得 `legacyDelivery.newDeliveryRef`，只允许用于 `host.mail.send(newDelivery:true)`。引用绑定调度分支、旧证据、阶段、验收记录及工作树归属。宿主私下暂存新信，严格提交第一轮后才释放，历史证据 ID 只随 `superseded` 记录保留，不沿用先前的核验或批准。接管前变动、失败或中断不自动激活新任务。缺少可核对的原绑定时，远程回合不能接管。

创建受派任务可指定 `deliveryGoal`。共享检出支持 `verify`（调度核验）、`human`（人工验收），隔离任务支持 `verify`、`integrate`（调度合入）、`human-integrate`（人工验收并合入）。原调度更正要求或另派新任务时可在请求顶层改目标。返工与更正默认继承，另派新任务未指定则清掉旧目标。目标经队列恢复写入 `workerDelivery.goal`，缺省不推断用户要求。目标不提供权限，人工目标会阻止调度替人通过或合入。

1. `assignmentId` 为 `worker:<sessionId>`。同一任务跨模型切换和续接保留 `round`。实质证据变化或裁决更新 `revision` 与不透明的 `deliveryRef`。只读邮件、补记通知、重复收到同一事实不更新引用。引用没有授权作用。
2. GUI 首信 `worker-task-<id>`、单封返工信关联的 `mailbox-wake-…` 或可验证的路由接手，在 [turn.ts](../../src/main/agentSession/host/turn.ts) 发送前固定输入、引擎回合、助手消息、轮次和要求版本。旧尝试的收口及邮件无法覆盖后续尝试。直接进入 Worker 的无关对话、人工改阶段、混合唤醒不认领为交付。
3. [投递](../../src/main/messages/deliver.ts)在同一会话串行通道登记正式 `handoff` 和 `intent=integrate` 的请求，核对真实发件人、收件人、工作区、执行或原信。有效信可让 `working` 进入 `pending`，成功收口前仍不能通过。CLI 需要在正式交付或合入请求中显式关联当前版本或回复当轮信件，空闲只触发已有证据的检查。
4. 非用户 `done` 与对应成功 GUI 收口均到达、通知已启用且没有正式信时，[轮次服务](../../src/main/tasks/deliveryRounds.ts) 以 `worker-completion:v2:` 加上任务、轮次、要求引用、实际执行回合的摘要确定幂等键。同轮改要求或重新执行有独立未读回执。只刷新检查和轮换 `deliveryRef` 不重发。宿主确认已存信后保存 `noticeId` 和 `noticeStoredAt`。有冲突记录标记 `noticeIssue=mismatch`，其余无法确认的失败记作 `unconfirmed`。恢复时先读信再修登记；旧键仅在来源、作用域、要求和对应回复均一致时沿用。先有正式交接信可直接复用，合入请求保留独立的 `askId`。
5. 读 `host.sessions.observe({sessionId})` 查看 `delivery`、`deliveryPreview`、`requirements` 和最近决定。目录只带有权可见的轮次、状态和阻塞摘要。详情可以更新文件快照，只有显式 `includeGit:true` 或人工预览才按需刷新 Git。资料变化可发布新证据版本，观察不改阶段、不发信、不抢焦点。工具结果超过序列化预算时，`deliveryItems` 按字段和下标保留完整条目，携带 `nextDeliveryCursor` 作为 `deliveryCursor` 续读。引用、预览或资料改变会使游标失效。合入预览引用只在末页出现。
6. 提交决定时带回实际读到的 `deliveryRef`。存储、真实审批、待答、异常、在途执行、维度门和必需检查优先于通过。旧版给 `stale_delivery`，缺引用给 `delivery_ref_required`，证据未齐给 `evidence_missing`，未决外部动作给 `outcome_unknown`。当前决定的相同请求可回读 `replayed`，不会再派发或合入。

| 决定 | 约束和结果 |
| --- | --- |
| `linkEvidence` | 仅原调度可用。指定可核对的本轮未关联交付信或对应任务回复及理由。禁止改绑其他轮次。写新版本后另行核验 |
| `verifying` | 原调度显式开始核验已收口的当前交付。保存版本、开始时刻与调度回合。只有原回合仍活跃且授权有效时投影 `boardVerifyingSince`。重复开始不重置时间。读信、观察、重启均不能自动认领 |
| `verified` | 原调度记录当前版本的核验结论。人工目标触发 `needs_you` 和原维度门，调度合入目标继续显示待合入，其余显示中性「调度已核验」。新证据或更正要求会让旧决定失效 |
| `deferred` | 暂缓当前待审版本。原人工待审可沿用搁置，单纯调度待核验不新建人工待办 |
| `rejected`、`host.mail.send(newDelivery:true)` | 返工或另派新任务，复用 Worker 并开始新一轮。返工记 `rework`，接手并执行后才显示补做中。新任务限原调度 |
| `passed`、`host.sessions.integrate` | 验收需有合法待验收资格。原调度可在非人工目标下提交合入决定。隔离任务必须绑定预览，合入成功后保存操作 ID、审核时的版本和逐仓结果 |
| `processed` | 停止跟踪并按原入口处理归档，未执行验收或合入。多目标先整批校验 `deliveryRefs`，提交时逐项复核，中断返回已完成、失败和剩余目标 |

明确停止当前执行或归档使旧交付失效，已通过的例行归档保留通过。选择插话时的短暂中断不关闭任务。重开历史会话不恢复已停止的任务。

## 要求和证据

GUI 工具的交付授权按[执行回合和调用方身份](tool-discovery.md)传递。宿主只在回合持有非空会话 ID 且与调用者一致时传入该回合的授权。缺少回合或会话不同，不继承这一授权。

[来源](../../src/main/agent/orchestrator/deliveryOrigin.ts)记录当前真实输入和已被接受的插话。[要求版本](../../src/main/tasks/deliveryRequirements.ts)由原调度分支 SQLite 保存，引用绑定工作区、分支、创建请求和消息摘要。桌面与[受权工作台 IM](multi-channel-messaging.md)分开校验。`current`、`current:N` 和更正时的 `prior:N` 只选宿主认可的完整文本或完整行，最多四段、合计 1,200 个 Unicode 码点。编辑、分支错配、撤权和重绑后停止转引。普通通知和直接绑定 Worker 的聊天不能提供调度原句。引文不授予执行权限。

首派、路由接手和返工都从当前版本生成必要简报。GUI 附在引擎输入，保留原用户气泡，CLI 随首信或更正信投递。`host.workers.context` 仍只开放给换候选后的本 Worker，返回当前轮次及旧首信是否已被取代。要求正文不进入会话广播。未传 `requirements` 的任务继续使用任务说明，详情标明 `requirementsMode=task-only`。读取任务信和正式交付信时，`deliveryBinding` 标注当前、已取代、未关联或已关闭，旧信保留原文。

`host.mail.send` 的 `amendment` 需要旧要求引用、当前交付引用、有来源的新用户指令和完整替换定义。Q2 沿用 R1，重置旧检查和判断。[授权](../../src/main/tasks/deliveryAuthority.ts)在持久预留后使原要求的待审批、计划及已预检写操作失效。更正不追溯撤销已执行的外部命令或第三方引擎自行持有的许可。已排队未交接的请求先取得确定撤销回执，再用 `previousQueueId` 建立新请求。

若同一份已交付产物足以复核，调度可在更正中给出 `recheckEvidenceId` 和理由。宿主比较旧、新要求下的同一文件指纹或源提交并重新做机检。仅保存摘要更正信，不唤醒 Worker，不制造 Q2 的回合或交付信回执。后续修改使这次复核失效。普通更正仍需新执行或有效交付。

[检查器](../../src/main/tasks/deliveryChecks.ts)最多接收 12 项条件和 8 个声明文件。机检覆盖存在性、完整 UTF-8 文本的字面包含与排除、逐仓候选、真实回合与信件回执。共享目录读取可变快照，从受权源根和当前工作目录同时校验相对路径，确认普通文件身份及打开前后状态。裁决或复核同一产物时，在注册表实际写入前再核对已读文件的物理路径、文件标识、大小、修改时间和状态变更时间。期间变动须重新观察。[隔离任务](../../src/main/git/deliveryArtifact.ts)读已登记工作树的提交对象。拒绝私有存储、越界、链接、设备及不支持的类型。单文件 256 KiB、每次 1 MiB、两次并发检查，超时或不可确认返回 `unchecked`。同一产物一次读取复用结果。未接入可信测试回执时 `test.passed` 保持未核验。

人工项由 `judgments` 指定条件、证据 ID 和原因。必需机检失败或未核验时，文字说明与维度门覆盖都不能替代结果。检查从不执行输入提供的脚本。`skipDimensionGate` 只处理原维度门，版本化通过必须带理由，和实际合入结果写入同一验收记录。 机检无法替代人工条件，保存的有效 `judgments` 只在本版 `verified` 或 `passed` 下消除对应人工缺项。

## 中断和恢复

- 返工按会话先严格预留，在[邮箱 SQLite](../../src/main/metaAgent/messageStore.ts)的 `mailbox_delivery_stage` 暂存未发布正文。持有原邮箱唤醒锁，严格切换当前轮并登记旧版决定，再按确定 ID 释放到正常账本。核实正文、双方和版本后清理。重试同一请求返回原信、原轮及初始引用。缺草稿的未激活预留解除，证据冲突或来源不可确认时不发信。
- 启动先恢复已登记返工，再接入 [MailboxWakes](../../src/main/messages/wake.ts)。普通证据恢复按小批让出事件循环，定向查询发件人、轮次和绑定回复，修复缺失通知。若 CLI 已存正式信但在空闲回调前退出，按当前归属和要求补齐缺失的只读检查，保留待核验状态。停止、归档、过期指令不会重启旧任务。删除后的暂存清理与原轮次共用串行通道，启动时也会核对同工作区的删除记录，仅缺少会话不能作为删除草稿的依据。没有新增巡检模型回合。
- [隔离合入](isolate-worktree.md)复用原工作树互斥与逐仓批准引用。`previewRef` 存活 10 分钟，最多 256 份，绑定调用者、当前交付、仓库、源和目标。源变化使核验失效，目标单独前移只使合入预览失效。真实合入后先严格登记逐仓结果，再按既有流程安排归档。崩溃、部分完成或验收落盘失败时保留在途事实，重启只读核对提交包含关系，不自动再合入、回滚或清树。
- 重要事件从[告警待发记录](orchestrator-events.md)进入邮箱，调度下一次已有回合按[差量确认](scheduler-prompt-injection.md)补看变化。缓存确认、读信、验收、向用户发布各自独立。

## 暂停新接收和诊断

[主进程控制](../../src/main/tasks/deliveryAdmission.ts)默认全部关闭。可在 Windows、macOS 和 Linux 启动应用前设置进程环境变量，取消设置并重启后恢复正常接收。使用原来的写入者，所有模式都保留授权、读取、撤销、对账和已有裁决约束。

| 环境变量 | 生效范围 |
| --- | --- |
| `MUSTER_DELIVERY_DRAIN=1` | 拒绝新调度交付、旧任务显式接管和新普通排队项，包含下面两项暂停。允许查询、重放已有请求、交接已排队项和处理在途轮次。工作流和独立 CLI run 保留各自的恢复入口 |
| `MUSTER_DELIVERY_PAUSE_REQUIREMENTS=1` | 暂停新结构化要求，返回 `delivery_paused`，禁止静默丢掉要求。保留旧版读取、在途更正和必需项校验 |
| `MUSTER_DELIVERY_PAUSE_DELTA=1` | 停止差量读取与新增前缀，丢弃基线。恢复后按权限重建，远程续聊的隔离规则保持生效 |

排空时重要告警仍由原事件泵持久接收。先停止对应的上游任务与事件来源，等已接收告警存信、队列交接或撤销，并核清结果未知的操作。存在未决项时不要直接换回不认识新记录的版本。

[本地诊断](../../src/main/tasks/deliveryDiagnostics.ts)通过 Node `diagnostics_channel` 的 `muster:scheduler-delivery` 通道按需订阅。默认没有采集器、文件输出或外部上报。不提供正文、路径、会话或来源标识。`commit` 记录成功严格提交的耗时，`blocked` 只含拦截类型。`evidence` 按新存的正式信记录关联状态和是否折叠，不重复计入同一信 ID 的重放。`recovery` 按阶段记录检查量、失败数与耗时，`backlog` 在恢复后按本地和远程统计待核验、暂缓、结果未知和最长等待毫秒数，缺少时间的历史样本不计入年龄。`queue` 记录恢复结果，`alerts` 记录当前待发批次或一页待发项的数量和最大年龄。`delta` 区分准备行数、略过行数、正文码点、可确认上下文和实际确认行数。宿主自愈不调用模型，由[隔离测试](../../test/delivery-diagnostics.mjs)验证，不从缺失观测推算零调用。

## 验证入口

- [同轮更正、回执、核验和验收](../../test/delivery-board.mjs)、[看板证据和分组](../../test/board-next.mjs)、[真实 Git 合入](../../test/delivery-git-integration.mjs)
- [真实会话和路由替换](../../test/delivery-gui-binding.mjs)、[三轮返工](../../test/delivery-rounds.mjs)、[重复提交和故障补记](../../test/delivery-binding.mjs)、[严格写入中断](../../test/delivery-recovery.mjs)。
- [来源和权限](../../test/delivery-sources.mjs)、[大结果分页](../../test/delivery-pages.mjs)、[逐项检查](../../test/delivery-checks.mjs)、[审批失效](../../test/unit/node-main/delivery-authority.spec.ts)、[真实 Git](../../test/delivery-git-integration.mjs)。
- [告警恢复](../../test/orchestrator-alert-recovery.mjs)、[排队恢复](../../test/delegate-recovery.mjs)、[差量确认](../../test/scheduler-delivery-delta.mjs)、[看板验收](../../test/e2e/global-board-status.spec.ts)。
