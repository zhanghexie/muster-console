# 会话续接与抢占投递

`waitFor` 让调度或受管 Worker 在当前回合武装一次性等待后继续工作。调用身份与工作区由宿主绑定。`normal` 在原会话空闲时续接。`preempt` 仅能使用登记等待时的那个回合的抢占通道。该回合已结束、宿主重启或接入缺少可信回合标识和抢占通道时，都在空闲边界发送。等待保存在原会话，条件触发与任务交付分别记账。

```js
waitFor({ condition: { kind: 'mail', from: 'child-id', replyTo: 'mail-id' },
  note: '等子会话答复；收到后核对测试并更新报告' });
waitFor({ condition: { kind: 'event', source: 'gitlab', types: ['issue'], scope: '6528' },
  note: '检查事件并继续当前任务', priority: 'preempt', deadlineMs: 60000 });
waitFor({ condition: { kind: 'session', sessionId: 'child-id', phase: 'needs_you' }, note: '查看阻塞原因' });
waitFor({ condition: { kind: 'time', at: '2026-11-03T18:00:00+08:00' }, note: '到时检查结果' });
```

`mail` 可按发送者和回复 ID 过滤；已保存且未读的匹配邮件也可命中。`event` 以武装时的事件日志尾游标为起点，按已注册来源、可选类型及精确 scope 匹配，自定义事实沿用事件注册审核；不匹配的位点持续前移。`session` 观察 `needs_you` 或实际空闲，登记时已满足立即返回 `state: "ready"`，实际发送仍按优先级准入。`time` 接受 ISO 本地或带时区的日期时间，在回执用 `scheduledAt` 返回时间戳。`deadlineMs` 是独立的相对超时，回执字段为 `deadlineAt`。续接附带 `firedBy`（条件类型或 `deadline`）及宿主记录触发的 Unix 毫秒 `observedAt`，旧记录的观测时间为 `null`。会话状态触发保留命中快照，并在投递尝试时重新采集当前状态。`note` 最多 2000 个 Unicode 字符并原文交回。事件信封、会话快照和邮件摘要标为不可信数据，邮件正文使用 `host.mail.read` 读取。

版本化交付信和合成完成通知命中调度的邮件等待时，只写入有新信的标记。邮件主题、寄件人、正文和交付归属均不进入续接简报。远程调度的等待只匹配同配对的交付信，实际读信经过[邮箱](session-mailbox.md)的实时授权检查。

## 数据流与可靠性

登记方取自[当前调用身份](agent-execution-context.md)。Worker 等待归属宿主绑定的会话，调度等待归属工作区的调度邮箱。工具参数、寄件人和 GUI 通道不能替换登记方。邮件匹配同时要求工作区、收件方和可选寄件人一致。同一寄件人发给调度的报告不能命中发给 Worker 的等待。

来自已配对手机或消息渠道的调度等待，由宿主把配对摘要和调度分支写入 `resume_waits.remote_scope`、`remote_branch`。两列为空的旧记录不能获得远程身份。就绪时检查原分支及授权，失效则取消并记下原因。远程续接等待独立的空闲边界，不能插入另一个来源的活动回合。通过自治回合闸时再次核验，撤权后不能继续执行。手机退出 App 不等于撤权。续接可核验已绑定的交付，不产生新的用户原文或桌面授权。

`capabilities/hosts/resumeWait.ts` 校验可信身份、条件和来源 → `resumeWait/store.ts` 将等待及事件游标写进 userData 的 `event-log.sqlite` → `runtime.ts` 接收邮箱落盘、事件发布、会话生命周期/相位和定时扫描 → `service.ts` 原子选定第一项触发并交给 `agentSession/delivery.ts` → 通过既有 GUI send、调度通知或 CLI 邮箱传输发送。GUI 使用关联输入的原生活动回执，CLI 使用传输受理回执；确认后将等待记为 consumed，该状态不表示任务完成。同一会话同时就绪、配对与分支一致的普通等待合成一轮，每条保留自己的说明和标识。桌面和各远程配对分别投递。

邮箱落盘等回调可能仍在发信 Worker 的工具调用中。`runtime.ts` 在 `runOutsideAgentScope` 内安排共享扫描，避免 `setImmediate` 把触发方的会话和工具身份带入后续投递。调度和 GUI Worker 都在新回合入口独立绑定接收者。调度可以继续使用 `waitFor` 等待 Worker 回信，普通收信唤醒与条件续接沿用相同的跨 Harness 派活和交付核验权限。登记等待时仍在原调用内捕获桌面来源。

调度自身的 `needs_you` 相位允许空闲续接。实际开启调度回合时，宿主把状态处理提示加在原始续接说明前，保留触发内容和 `fireInstanceId`。调度的 `preempt` 可插入正在执行的宿主后台回合。用户或 IM 发起的回合执行期间，续接保留到空闲边界。待答提问和自治并发闸仍参与准入。

等待记录保存由宿主提供的武装时桌面任务 epoch 和会话代次，模型参数不能指定这些值；已有 epoch 但缺少代次的旧记录按身份未知处理。身份来源读取出错时，等待仍可投递，错误进入诊断日志并把该等待标为身份未知。`desktopEpochs` 在续接桌面校验中重读当前任务：等待有绑定时必须与当前 epoch 和代次一致；明确无绑定仍走桌面首次授权，来源未知则冻结桌面。Worker 归档会递增会话代次。

停止代次与桌面任务 epoch 是不同的来源。`resumeWait/desktopSources.ts` 用独立宿主 SQLite 来源账，将等待 ID、会话、工作区和不可变等待内容绑定到受信回合的停止代次；来源只能从 GUI 工具入站时捕获的回合或调度工具调用时捕获的回合签发。HTTP 请求在接收头时固定桌面回合，慢请求不能借后来收到的新指令。来源登记可等待在途停止清理及用户授权，但不阻塞等待或文本；登记失败、来源未知和旧记录均不具备桌面授权。

调度及 GUI 空闲续接把宿主私有校验对象传给桌面回合；使用时重读停止代次、恢复 owner、当前任务绑定及批次中每条等待，任一内容篡改、来源缺失或失效都冻结该回合桌面。原生抢占在提交文本前将来源与当前桌面回合取交集，无法核实时取消或冻结该回合桌面；文本继续。可见调度任务通过 `desktopEpochs.continuationBinding` 只读核验持久身份，使当前进程重启后仍可核对来源；它不恢复旧截图许可。旧版依赖内存 TTL 的确认回执不自动复活。等待来源在原队列记录删除后分批清理。终端 PTY 等未取得可信回合来源的路径不会签发桌面续接能力。SQLite 来源账和等待队列均属宿主信任边界，不能防御同一系统用户同时篡改全部宿主存储。宿主主入口尚未构造并注入 `desktopTurns`，也尚未提供 `continuationBinding`，故这些组件接线不等于产品桌面入口已启用；未提供该方法时使用当前内存绑定，非空的调度旧绑定在重启后保守冻结。

启动扫描通过邮箱未读索引恢复条件，已暂停提醒的未读信也可命中。GUI 抢占声明由 `shared/harnessCommunication.ts` 提供，运行时还要验证原回合和连接。

底座仅声明可选的 `interject`、`snapshot` 抢占能力：空闲时选择普通发送通道；忙碌且 preempt 时先尝试原生插话，明确不支持才使用「持久快照 → 确认停止 → 双简报发送」；均不可用时保留到回合边界并静默排队；preempt 因缺少抢占通道而排队时发送「抢占不可用，已排队到回合边界投递」通知，不把它描述成未完成或需要核对回执。普通等待在忙碌期间不会反复创建投递记录。CLI 没有原生消息通道时复用普通邮箱的 PTY 键入或 relaunch-resume 路径，不要求 nativeOnly。会话删除、归档、普通 shell 会把仍未投递的续接记录标为 `cancelled` 并保留原因，不再在重启后反复尝试；工作区删除也会收口对应调度等待。宿主未就绪或实际发送失败仍返回真实错误，不伪造发送成功。打断类邮箱兜底与 `sessions.interrupt` 共用受管停止前的状态快照。GUI 简报附一行可选的历史进度，工作树不可读取时标记状态未知。[中断快照与带上下文续作](session-model.md#7-中断快照与带上下文续作r12)

事件按来源和 deliveryId 去重，邮件按 messageId 识别；单个等待只会选中第一个触发。续接投递采用**至少一次**：简报包含稳定的 `resumeRecordId` 和 `fireInstanceId`，每次重投使用新的投递 ID。GUI 的宿主受理不等于引擎开始：精确的 `turn-started`、当前已发送回合的正文/思考/工具活动或成功终态可以确认输入；准备期活动、旧连接、错误和取消不能确认，ACP 远端取消经通用 `turn-complete.cancelled` 表达。CLI 的 `accepted`（包括 written、native queued）表示传输已接手，直接结束该次投递，避免因没有 GUI 回执重复键入或入队；不据此声称模型已执行。宿主自己的忙时队列仍保留 ready 等空闲，不提前确认。

需要原生回执但 30 秒未取得时标记 uncertain 并告警，再等待 90 秒仍无确认则重投。已知未提交的失败使用 500/1500/4000ms 退避，重试保持原优先级。任何尝试的迟到回执都可关闭该等待。账本 `resume_wait_delivery_history` 保存 attempted、queued/deferred、uncertain、retry-due、redelivered 和 confirmed/confirmed-late 等轨迹。

对于 `time` 与 deadline 同时到期的等待，扫描按计划时间较早者触发；时间相等时选 `time`。例如设定时间 T+2 秒、deadline T+5 秒，T+6 秒才扫描时仍选择 `time`；反过来则选择 timeout。邮件、事件和会话状态依旧按实际处理时首先写入的触发确定，不声称对不同来源的历史发生时间全局排序。重启后重新扫描时同样比较保存的时间。

重投可能使同一续接出现多次；模型应按 `fireInstanceId` 忽略已处理续接，外部副作用必须由其业务接口自身实现幂等，宿主不声称 exactly-once。重启时重新扫描未决条件；正在提交的记录改为 uncertain 并进入宽限与重投。事件日志自身只保留 72 小时，日志外的事件不能从本地重放。显式 deadline 已过七天仍未消费时先告警再清理；已消费记录保留七天，投递轨迹独立保存。

GUI 会话事件日志写失败时，源会话的新唤醒和续接等候存储恢复。短故障补写成功后，原回合保留回执边界，空闲时重新检查未读邮件。持续故障结束原回合，旧资源释放后可通过独立的中断快照及 `sessions.recover` 续作。旧会话的排队内容、未读信件和待写记录仍由源会话保管，续作会话从中断简报开始。详见 [运行时状态](runtime-status.md#gui-会话事件写入故障)。

## 当前能力与验证边界

[手机端到端回归](../../test/e2e/native-mobile-access.spec.ts) 覆盖断线后的派单、实际 Worker 回信及续接验收。`test/resume-wait-service.mjs` 验证跨重启的配对与分支约束、按来源分批和撤销，`test/remote-scheduler-wake.mjs` 对照普通收信与条件续接。

| 接入 | 可选抢占能力 | 验证边界 |
|---|---|---|
| 调度 Pi | interject | 真实 Pi SDK 与离线模型验证隐藏消息、持久上下文和忙时插话。隔离 Electron 验证空闲调度收到 Worker 回信后续接、跨 Harness 派活和核验 |
| 内置 Pi GUI | interject、snapshot | SDK 离线模型及受管驱动夹具覆盖；完整 GUI Worker 链待真实验收 |
| Codex GUI | snapshot | 驱动回放验证关联的 `turn.started`；真实 Worker 唤醒待验收 |
| ACP GUI | 无 | 同一 `session/prompt` 连接空闲续发；忙时等回合边界。离线协议与状态机回归覆盖输入关联回执；各 ACP 引擎的真实唤醒待验收 |
| Codex CLI 原生 app-server | interject | 按实际启动绑定声明；兼容旧 CLI 无原生通道时复用普通终端输入 |
| 其他 GUI/CLI Agent | 可不声明 | GUI 沿 send 及通用事件回执，CLI 沿原生消息或 PTY/relaunch；没有原生插话只影响忙时策略 |
| 普通 shell | 不属于 Agent 会话 | 不把续接文本写成 shell 命令；不属于 waitFor 的受管 Agent 调用方 |

调度收信的两种唤醒路径由 `test/scheduler-wake-identity.mjs` 比对。`test/e2e/scheduler-wake-identity.spec.ts` 用本地模型和 Codex 协议夹具验证从 Worker 发信到调度续接的实际交接，接收方自己的[调用身份](agent-execution-context.md)决定工具权限。

ACP 的空闲续接复用 GUI `send`，与普通邮箱的空闲提醒相同，不需要声明唤醒能力。每次 `session/prompt` 绑定本次宿主输入 ID；匹配活动会话的正文、思考、工具活动或权限请求证明引擎已开始处理时，驱动只发一次 `turn-started`。成功的对应 RPC 响应也能确认没有输出内容的回合。写入 stdin、会话配置通知、错会话/无会话 ID 的通知、拒绝、取消后的迟到内容及断线都不冒充开始回执。回执沿通用 GUI 事件处理器消费原等待，不为 ACP 另建等待队列。

ACP 的通知没有标准 prompt ID，因此驱动仅接纳当前串行 prompt 的会话内活动，并隔离已结束 prompt 的 RPC 回调；无法识别一个违背协议、在下一轮活动期间向同一 session 发送旧轮正文的第三方引擎。断连后能否恢复同一引擎会话，仍由该引擎的 `load/resume` 能力决定，不能用新会话冒充恢复。

`src/main/agentSession/piInterject.ts` 是 Pi 公共插话实现；Pi GUI 的可信宿主事件继续通过隐藏 custom message，不将宿主事件伪装成用户输入；用户显式插话则走 Pi SDK `steer()`，沿 Host 既有技能装配路径处理。`src/main/agent/injection-registry.ts` 登记续接注入；catalog、HOST 协议及调度/Worker 提示同步描述等待方式。事件订阅本身的策略与持久邮箱仍见 [运行时状态流](runtime-status.md) 和 [会话邮箱](session-mailbox.md)。

定向回归覆盖四条件、忙时/空闲、身份与回执、超时、崩溃重挂、重投与迟到回执、快照和 Pi 插话。`test/session-delivery.mjs` 与 `resume-wait-service.mjs` 验证不声明唤醒能力仍能登记和投递；`resume-wait-runtime.mjs` 运行真实续接、邮箱、PTY 提交链，覆盖没有能力声明的 GUI、无原生通道的 CLI、重拉恢复、忙时边界及传输受理后不重复发送。`gui-host-lifecycle.mjs` 验证各类规范化活动和静默成功的共用回执，以及准备期、旧连接、错误、取消与断流的排除。`test/acp-resume-delivery.mjs` 使用真实 ACP driver、NDJSON RPC 与续接状态机，覆盖活动/零输出成功、拒绝、取消、断线、错会话和旧 RPC 响应，以及忙时等待、空闲续发、回执消费后不重复投递。夹具和离线模型不代表真实账号、生产事件或所有平台验收；实际引擎的真实场景仍须单独验收。
