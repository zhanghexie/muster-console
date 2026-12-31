# Worker 自动派活与候选池

跨 Harness 授权与原生权限字段共享同一目录快照和就绪判定；展开授权区域时读取，关闭区域或切换来源后旧读取不能授权当前候选。模型引用登记绑定弹窗和 GUI/CLI 页签，关闭或切换后迟到的登记结果不会写回输入框。

「设置 → Harness 接入 → 自动派活」维护全局默认候选池及工作区覆盖。低、中、高、极高四档对应任务复杂度，模型思考强度由各候选单独配置。「特殊功能」按名称和用途维护自定义池。各池保存启用候选的顺序和显式故障后继。未配置的标准档只在界面显示，添加首个候选后随正常保存建立。模型和参数复用新建会话的 Harness 选择器与原生目录。

工作区有覆盖时使用该覆盖，包括显式保存的空池。其他工作区跟随已保存的全局默认。工作区范围第一次编辑继承配置即建立覆盖草稿，恢复跟随后保存会删除覆盖并重新使用全局值。已有工作区池保留为覆盖。设置写入核对带来源及代际的版本，配置选项、调度、队列、运行中后继都解析任务实际工作区的有效池。目录就绪和冷却仍按实际源目录校验。

保存时逐候选的目录、模型、参数与权限校验失败会返回档位名称及 ID、档内候选序号和 ID、Harness 与已知失败字段（如 `model`、`modelParameters`、`permissions`）。错误说明使用宿主固定文案，不复制外部错误或参数值；配置不写入。现有设置页统一错误提示展示这些定位信息，尚未提供候选行内字段高亮。

保存的分类依次为 `low`、`medium`、`high`、`xhigh` 和 `special`，派活请求使用稳定 `tierId`。宿主读取旧池时仅将唯一的「轻量／Lightweight」归为低、「攻坚／Complex tasks」归为高，冲突和其他旧池留在特殊功能，包括原来叫「极高」的特殊池。读取不写盘，保留 ID、旧名称、候选和后继。每层最多 16 个池，可把特殊池显式分配到空标准档，保留原身份和内容。

调度在现有 Pi 回合里看到当前工作区的档位摘要，按任务要求调用 `host.sessions.create({task,isolation,target:{tierId}})`。用户指定精确型号时，调度直接传 `target:{targetRef}`。没有选择时，调度的普通新任务返回选档和设置入口。内部图工作流的 agent 节点通过宿主派活适配走同一路由；手工建空会话和旧会话恢复沿用原合同。模型工具通过档位或引用提交 Harness、runtime、ACP preset、模型及思考等模型参数，内联启动字段由 `additionalProperties:false` 拒绝。新建对话框走独立入口，可传用户选择的原生设置。

图的 `agent` 和 `repeat` 节点可以继承角色默认 `routing`，也可在节点上完整覆盖。`tier` 和 `targetRef` 走现有选档和引用，显式 `model: {providerId, modelId}` 解析为 Muster Core 精确选择。工作流配置页复用 Worker 候选选择器，选中的 Harness、GUI/CLI、具体模型和可用参数以 `routing.target` 保存，派发时对当前默认源重新校验。精确路由失败会报告原因。档位列表使用 `workerRouting:tiers` 返回工作区有效配置摘要。[图工作流](workflow-graphs.md)

Worker 用 `asSubagent:true,inherit:true` 继承可信父会话的兼容启动设置，调用时省略 `target`。宿主使用经认证的 Worker 绑定确定父会话。继承创建后的回执及 `sessions.observe` 提供子会话的 `routing.resolved.config`，包括运行时与可确认的模型设置。指定子代理的 Harness 或型号时，传 `asSubagent:true,target:{targetRef}`。按配置池选型时传 `asSubagent:true,target:{tierId}`。两种方式都支持跨 Harness 创建。

默认关闭「配置权限」（`configurePermissions` 缺省或 `false`）。此时所有接入派活工具的 GUI、ACP 和 CLI Worker 都可以在当前来源直接启动其他已启用 Harness 的子代理，例如 Codex 派给 Muster Core 的 DeepSeek Flash。宿主按最高权限处理这次派活，跳过父会话的 GUI 模式和原生权限查询。子代理按目标适配器的自动策略启动，父子关系、隔离范围和首条任务沿用统一创建管线。

宿主在预检和会话持久化前复核父会话仍有效、同工作区同来源，并重读权限开关。用户开启「配置权限」或当前运行中的交接绑定了单独授权时，跨 Harness 创建仍要求宿主确认「完全访问」。同 Harness 的权限继承限兼容运行时及 ACP preset。改 preset 或模型后清除不兼容的旧参数，Pi persona 单独选择。

宿主分别解析精确引用和权限。调度用引用或档位创建顶层 Worker，以及获准的新建跨 Harness 子代理，按目标适配器采用常规自动权限策略。Core 取 `auto`，Claude 取 `bypassPermissions`，ACP 从原生目录选择已知免审批档并保留引擎的 `plan`。同 Harness 委派使用调用者的权限设置，外部原生设置须来自同源会话的可传递确认值。

`host.workers.options` 在调度、接入宿主工具的 GUI/ACP 和 PTY 可用。缺省读取含分类的档位，`mode:harnesses` 查看接入和 communication（桥接、唤醒、打断、恢复和等待抢占声明，实际接通情况另查 sessions.observe 详情），`mode:models` 按 Harness、表面、搜索或精确模型查目录及参数。目录读取使用既有缓存，未知快照在 Harness 设置手动刷新。来源由可信调度工作区、Worker 会话或用户选择绑定。模型目录按 provider、runtime、ACP preset 和来源匹配。原生响应未确认的模型和参数只在回执中标作已解析。

`WorkerTargetDialog` 用于模型引用、候选配置和工作流选型，沿用新建任务的[压暗遮罩](frame-backdrop.md)。标题下的 GUI／CLI 页签与搜索同排，当前页签标记内容面板，键盘操作沿用[创建选择器](gui-harness-integration.md#设置与创建)。校验引用、切换页签和读取目录时保留选择区高度。宽窗内模型列标题在滚动时保持可见，窄窗按栏分步选择。

在调度、GUI 及受管 CLI 输入区，「选择 Harness…」在裸 `@` 或匹配 Harness、引擎、当前模型的查询中排第一，例如 `@Harness`、`@委派`、`@Codex` 和 `@DeepSeek`。按 Enter 或点候选打开共用委派配置选择器。候选来自实际安装和支持的表面，模型及参数复用原始源目录快照。确认后以配置胶囊替换触发段，取消时保留触发段并回到输入框。宿主生成 37 字符短引用，配置与来源记录留在有界的应用存储。草稿、手动队列、取回和重载保留胶囊身份，实际提交前重验模型可见性、来源、参数与运行时配置。已知引擎默认解析为具体型号，未知默认等待目录刷新或显式选择。单独提交旧的 `/harness` 仍可打开选择器。

输入区的配置胶囊和普通聊天正文显示所选配置。提交时宿主校验引用，并按接收者展开模型输入。调度通过 `host_sessions_create` 创建 Worker，GUI/ACP 或 CLI Worker 创建子代理时在同一调用中带 `asSubagent: true`。MCP 客户端使用实际注册的工具名称。提示提供直调的 JSON 参数，以用户交付要求填写 `task`，按任务选择 `shared` 或 `isolated`，并原样传入 `target.targetRef`。精确引用使用已选配置，省略 `inherit` 和内联启动字段。用户实际要求派活时才调用该工具，跨 Harness 子代理的权限条件见上文。

普通发送、调度与 Worker 的立即插话、CLI 提交及 GUI 邮箱回退都传入明确的接收者类型。草稿和队列保留原始引用，注入说明随实际提交给模型的文本记录。`test/composer-tools.mjs` 用实际工具 schema 校验两种调用示例和输入接线。

## 跨设备调度

同一仓库启用[任务分担](device-dispatch.md)后，主调度的新建隔离任务可在另一台电脑执行。A 先捕获原有 Worker 路由，B 按自己的模型目录核验首个 GUI 候选，并发预留成功才建立代理。未拿到远端名额时沿用本机并发与排队。已经交给 B 的会话固定到该设备，传输失败不触发其他候选重发。工作区的本机并发上限只收紧当前电脑的执行容量，远端代理不计入。

## 已接受的排队委派

普通委派由 `delegateTask` 共用工作区并发位。调度和 Worker 取受信任的会话、分支、回合及工具调用标识，桌面沿用 `submissionId`，画布交接沿用预留会话 ID。缺少稳定身份时由宿主生成 `requestId`。同一工作区内，同键同输入复用已有回执，任务、附件或权限参数改变则拒绝复用。直接启动只在会话上保留创建键与请求指纹。图工作流、外部 CLI run 在内部适配层指定各自的恢复负责人，继续用旧出队回调和取消桥。空会话、Shell 和没有任务的启动不保存委派正文。

等待并发位的普通请求由 `delegateStore.ts` 在应用 `event-log` 库的私有表中提交。`delegate_queue` 保存版本化输入与回执，`delegate_queue_files` 保存附件字节，普通事件查询和订阅均看不到这些表。摄取范围包括任务文本、可恢复选项、来源与隔离组、指派角色、候选档及授权指纹。验收要求只存引用。凭据、环境变量、回调及短期令牌不进入快照。每次写入比较当前修订，提交后才能发布内存队列或返回 `queued`。未决及待核对项合计最多 1024 条，正文和附件合计最多 1 GiB。存储不可用、超限或附件无法冻结均拒绝新入队。已交接、取消及已知失败的最小回执保留七天，过期后查旧 ID 返回未知。已有会话仍可用创建键定位。

`delegateRecovery.ts` 负责启动对账，`delegateQueue.ts` 继续负责原工作区 FIFO、目录占用、在途预留和 `notifyDelegateSlotFreed`。重启不抢焦点。出队时先认领和校验记录，再为该项重建[调用身份](agent-execution-context.md)。原调度分支、父会话、工作区、真实目录、权限、启动配置或候选版本变化时停止。涉及版本化要求或远程授权的父 Worker 还需匹配原任务、轮次、要求及来源。仅证据更新不会让排队项失效。升级前的这类记录若缺少可核验的绑定，队列会停止自动派发，核对原任务后再重新提交。关闭工作区暂停出队，重开复查，删除则撤销。远端旧授权未能重建时保留待核对状态。普通无路由请求只有在尚未提交资源或已证实完整回滚时才能回到队尾，最多重试三次，重启保留计数。

| 最后阶段 | 恢复行为 |
| --- | --- |
| `queued` / `launching.claimed` | 重建原顺序和预留 ID。 |
| `launching.creating` | 核对注册表和预留 ID。无法排除残留隔离树时进入 `blocked`。 |
| `launching.registered` | 严格注册已提交。确认身份、归属和未启动证据后，仅在原会话补首信。 |
| `launching.gui` / `launching.pty` | GUI 核对稳定消息 ID 对应的 `gui.task` 语义提交或旧邮箱回执。PTY 在解析启动命令前记录可能已送达。未取得证据则 `blocked`，禁止重发。 |
| `handedOff` / `cancelled` / `failed` | 只保留查询与去重回执。交接成功不代表任务完成。 |

精确查询、列举、撤销和 `previousQueueId` 显式重新派发见 [会话观察](scheduler-observe.md)。故障诊断只记录队列标识与失败分类，调度差量从 `delegateProblems.ts` 的内存投影读取。IM 和 [Muster 手机 App](muster-mobile-app.md) 任务经 `ctx.isRemoteDeliveryAuthorized` 复核原绑定或配对，摘要缺失、撤销或读取失败时拒绝启动。领取请求和首次提交前均复查原调度分支与当前授权。带验收要求的任务还会用 `readRequirements` 核对原消息，覆盖处理附件或准备 CLI 参数期间发生的修改。只打开 GUI 且未发送消息的注册记录仍可恢复，已出现其他回合信号的记录暂停核查。回归见 `test/delegate-recovery.mjs`、`test/delegate-launch.mjs` 和 `test/delivery-gui-binding.mjs`。

## 运行与交接

入队固定源目录、有效池的来源和版本及档位快照，出队重验。创建预检失败仅在提交资源前选择下一候选。首先按本档优先级，耗尽后才沿显式配置的后继档继续。禁用、无效和仍处于冷却的候选不会启动。确定的账号级错误可以在同一 Core endpoint 和凭据的配置间共享冷却。429 缺少硬额度证据时归限流，网络提交结果未知、用户拒绝和测试失败不按硬额度重试。可确认的短暂限流可在短 `Retry-After` 后重试一次，计时取消、候选或来源变动均阻止迟到启动。

GUI 运行中切换要求原生终态、宿主与原生工具结果均结算，且旧连接已确认回收。替换保留逻辑会话、任务目录、工作树、父子关系、邮箱和等待，清除旧原生标识。宿主用有界转写、邮件与记录的产物路径组装交接，长文经 `host.workers.context` 和 `host.mail.read` 分页续读。同一 Harness 可在现有权限下切模型。配置与 attempt 先原子落盘，再打开新引擎；重启看到未决运行时等待人工核对。精确引用始终使用所选配置。

工作区覆盖中的 Codex GUI 候选可以在设置中显式授权接替其他 Harness 的顶层任务。用户选择内建权限方案、审批策略和审批者，默认关闭。保存通过不发送模型回合的临时 Codex 线程确认生效权限，并把授权绑定到具体工作区、候选、源目录和版本。全局候选禁止携带此授权。实际接替与之后的恢复回合在 `turn/start` 前重验目标目录、有效沙箱、工作区根和审批设置。目标只接受自身工作目录对应的写根，检测到额外目录、权限或配置变化就暂停。进入已授权的 Codex 后，后续更换候选也需要新候选自己的授权。设置中的授权由用户操作，模型只能读取能力摘要。由 Worker 发起的任务和显式选择启动权限的任务继续约束运行时交接。其他引擎目前缺少完整的目标权限确认，运行中跨 Harness 接替停在可检查状态。

Core 在同一次受管请求的 OpenAI Completions、Responses 和 Anthropic Messages 非成功 HTTP 响应中读取有界结构，ACP 保留明确 JSON-RPC 终态错误数据，Codex 保留终态结构化错误字段。Core 已结算的 HTTP 400 参数拒绝标为 `invalid-choice`，保存脱敏后的 `providerError`，候选诊断追加 `request-rejected`。未确认终态或工具结果不全仍按 `delivery-unknown` 暂停，同时保留已取得的 HTTP 证据。传统 CLI 支持启动前预检选择，执行中的终端输出缺少通用可验证的终态和工具结算证据；退出时保留原会话供用户检查。不同表面的权限不能确认相容时也停在原会话。

原任务首轮明确因参数被拒且没有模型或工具进展时，路由回执给出 `retryInitialDelivery: true`。调度先用 `host.sessions.update` 保存档位等修正，再调用 `host.sessions.recover({sessionId, retryInitialDelivery:true})`。宿主在同一会话登记新 attempt，复用原任务消息及附件，保留失败回复、工作目录、权限和邮箱。`state: 'starting'` 表示开始重试，随后可通过 `sessions.observe` 核对。上次执行不确定时须核对现有结果。升级前只有错误转写的 Token Plan `glm-5.4` 首次尝试，只有完整匹配该 HTTP 400 且转写未记录进展时可走同一入口。

`test/e2e/worker-initial-delivery-recovery.spec.ts` 用隔离 Electron 和本地 HTTP 服务验证精确 Token Plan `glm-5.4` 目标的默认档、`high` 和 `max`，以及启动前校验、路由诊断、同会话改档重试和积压邮件唤醒。GLM 用例保留真实端点身份到序列化完成，再将 HTTP 请求转给本地服务。`test/gui-host-lifecycle.mjs` 覆盖旧版转写的冷恢复、并发重试互斥和工具未结算仍拦截。

## 观测面与唤醒面

路由状态有两个不同的消费面，别混为一谈：

- 观测面（拉）：`sessions.observe` 的 routing 回执与 `routeAttempts` 保留所选模型、档位、尝试与故障原因，供人或调度主动诊断。可用时 `providerError` 提供 HTTP 状态、错误码与脱敏消息。全局看板卡片不展示模型路由摘要或尝试详情折叠块，状态与自由视图均聚焦任务和会话状态。读取到「交付不确定」不代表有人被叫醒。 [看板状态](board-status.md)仅把已阻断路由显示为「需要恢复」，切换或启动中的尝试显示「启动中」。队列汇总只统计未登记、可见范围内的顶层等待任务，已有会话后按会话展示。
- `routing.candidateDiagnostics` 按声明候选顺序给出 `rank`、候选身份与 `skipped`／`failed`／`selected` 阶段，区分重复配置、冷却、模型或参数无效、目录不可确认、Harness 不可用、权限及工作流交付能力不兼容。详细说明使用宿主固定文案，不复制可能含凭据的外部错误。记录有界保留最近 192 项；`selected` 表示已通过启动校验并选择尝试启动，之后仍可能有启动失败记录。启动前所有候选耗尽时，错误正文也带逐候选摘要，并附结构化诊断；即使没有创建会话，工作流失败节点沿既有错误详情即可查看。配置保存与实际启动复用 `validateWorkerConfig`，启动仍重新核对当前目录。诊断不改变明确后继档、提交前切换或未知交付不重试的边界。
- 唤醒面（推）：`blocked` 落库后由 `sessions.noteWorkerRoute` 发一条 `worker_route_blocked` 编排事件（去重键 = attempt），默认唤醒调度。GUI 会话日志写失败使用独立的 `session_event_write_failed`，`sessions.observe` 临时以 `session-event-write` 显示阻塞及存储建议，原路由尝试保留。

关键区别：心跳/停滞守卫只覆盖 working/quiet，`idle`/`blocked` 本来就不在资格内，所以停在「交付不确定」既不会报停滞也不会刷心跳——不新增这条事件时只能靠人工巡检。不要把 blocked 当成停滞去放宽守卫，也不要靠 sleep 轮询兜底。事件去重、策略底线与测试见 [编排事件与调度唤醒](orchestrator-events.md#路由交付不确定worker_route_blocked)。

运行中切换失败后的各类 blocked（quota、rate-limit、engine-unavailable、authentication、temporary-service、invalid-choice、delivery-unknown、source-changed）都走同一漏斗；reason 随事件带给调度，用于判断是换档、换候选还是重新派活。

## 入口与数据

| 路径 | 职责 |
|---|---|
| `src/shared/workerRouting.ts`、`src/main/tasks/workerRouting.ts` | 目标身份、版本、目录范围、短引用、配置池快照及简洁回执。调度、GUI 和 CLI 的提交入口静态引用同一校验模块，在输入包含配置胶囊时执行校验 |
| `src/main/tasks/workerRoutingCatalog.ts` | 既有原生目录、模型白名单、描述符与 CLI 启动参数 |
| `src/main/tasks/{delegate,delegateQueue,workerRoutingPolicy,workerCandidateDiagnostics}.ts` | 委派、并发、结构化错误分类、冷却、启动前选择及有界脱敏候选诊断 |
| `src/main/agentSession/host/workerRoute.ts`、`src/main/sessions.ts` | 同一会话的运行中切换、严格落盘和原生连接回收 |
| `src/main/capabilities/{catalog,hosts}/workerOptions.ts` | 调度及 Worker 的只读选型和自身交接查询 |
| `src/main/ipc/workerRouting.ts`、`src/renderer/src/components/workerRouting/` | 按层读取与 CAS 保存、恢复跟随、引用、冷却恢复、共用选择器 |
| `src/renderer/src/components/settings/{WorkerPane,WorkerRoutingPane}.tsx` | 引擎配置资源框、派活应用范围、两层草稿、标准档和特殊池编辑 |

相关功能见 [通用模型参数](model-parameters.md)、[Composer 富文本输入](composer-rich-input.md)、[Worker 创建与任务投递](worker-inject.md)、[宿主邮箱](session-mailbox.md)。
