# 会话互感与状态观察

`host.sessions.observe` 是 GUI、PTY、ACP 与调度共用的观察入口。`mode=directory` 只接受列表过滤与分页参数。`mode=detail` 以 `sessionId`、`externalSessionId` 或独立的 `queueId` 定位，省略模式时根据目标判断。目录含调度与子孙会话，默认排除归档和 Shell，保留退出态，不读全部历史或扫描 Git。列表项只在有值时返回 `cwd`、`worktreePath`、`worktreeBranch`、`externalSessionId`、`launchError` 和 `summary`。未知执行状态仍返回 `busy: null`。默认 12 条、最多 20 条，按精简后的结果计算大小预算，以 `nextOffset` 翻页。

## 普通派活的交付详情

历史普通派活没有交付版本时仍按原入口处理。仅同工作区的本地调度查看已收口的可处理对象时，详情可返回 `legacyDelivery.status=unbound` 与 `legacyDelivery.newDeliveryRef`。该引用只能用作明确新交付的 `deliveryRef`。查看本身不改写历史。

目录对有权调用者附 `deliverySummary`，不访问 Git 或读取产物。原调度按 `sessionId` 查详情可见当前版本、有效要求、证据及缺项、上次结论和有权执行的动作。绑定的 Worker 可以查看自身有效要求。`delivery.requirementsMode` 用 `task-only` 表示只有任务说明，`structured` 表示已绑定要求。条件为空时没有逐项机检结论。`sessionId="scheduler"` 搭配 `deliverySources:true` 列当前可选的真实输入行。先过滤工作区、分支、远端授权范围，等待 Git 或历史返回后再核对版本与授权。

检查可变文件快照或显式 `includeGit:true` 刷新源提交时，宿主只在证据变化后严格更新引用并撤销旧判断。不会发信、改阶段、唤醒或代为通过。合入前需以实际目标预览，检查 `deliveryPreview.candidate`，提交原样的 `deliveryRef` 和 `previewRef`。具体约束见[交付与核验](worker-delivery.md)。

超过宿主单次结果上限时，[分页](../../src/main/sessions/deliveryPages.ts)返回 `deliveryItems` 并保留原字段、数组下标与完整证据。沿用原会话、`includeGit` 和 `target`，将 `nextDeliveryCursor` 作为 `deliveryCursor` 续读。末页才给合入预览引用，证据或预览变化则整组重读。单独查看会话历史和运行态可用 `deliveryCursor="session"`。

## 排队中的委派

单工作区目录有可见的[未决委派](worker-routing.md#已接受的排队委派)时，`queuedDelegations` 返回最多 6 条摘要，`queueTotal` 单独计数，按 `queueNextOffset` 继续传 `offset`。`host.sessions.observe({queueId})` 精确查询位置、修订、状态、启动阶段、已关联的会话、阻塞分类与下一步，可加工作区校验，不接受会话参数、Git、历史和事实。仅原 Worker、原工作区受权调度和有权用户能核对。IM 调度还需匹配原分支、操作者、账号与线程的授权摘要，授权失效时不恢复启动。

`host.sessions.interrupt({queueId,queueRevision})` 按当前回执撤销未交接请求。`cancel` 在可能送达前可用，`dismiss` 仅停止追踪待核对或失败项。修订过期时返回 `conflict` 与当前回执。关联会话和隔离资源保留供核对，终端从不收到队列撤销信号。已明确停在未建资源阶段的委派，可用 `host.sessions.create` 指定 `previousQueueId` 并提交完整新要求，旧回执记录 `replacementRequestId`。有交付疑点时先核对原会话的原生历史和邮箱，明确拒收的路由任务仍走原 `host.sessions.recover` 路径。

指定 sessionId 读取身份、进程/运行状态、note/share 摘要和最近已结束回复。scheduler 为调用方工作区调度，orchestrator:<workspaceId> 可明确指定；显式 workspaceId 必须与目标一致。phase 为底层上报阶段，busy/lifecycle 为运行状态：phase=idle 可与 busy=true 并存，busy=null 是未知；busy 与回复状态也独立，回复结束不证明任务成功。缺完成依据的旧历史 status=unknown；PTY 保留 terminalTail，lastReply=null，不能把原始终端尾部当 AI 最终回复。

授权范围内的版本化 Worker，目录 `deliverySummary` 给出轮次、裁决、可选最终目标 `goal`、通知问题和待核验标志。有效的人工判断能解决机械项的 `unchecked`。详情 `delivery.verifyingSince` 仅在当前调度回合持有该版本的核验记录期间返回，打开详情不产生核验声明。人工目标的调度预览禁用 `canPass` 和 `canIntegrate`。现有交付变化摘要将核验后仍待人工或待合入的任务保留为未结项。见 [Worker 交付](worker-delivery.md)。

当前工作区的主调度可在目录中按名称、短 ID 和归档状态查专家朋友，条目附 `expertFriend.state`。该工作区的调度及专家本人可读取该专家会话的详情。主调度使用会话 ID 向专家寄信，使用 `host.experts.run` 的 `inspect` 查看所辖 Worker 和定时任务。 [专家朋友](expert-friends.md)

工作流派发的 Worker 在目录和详情中带 `workflow`。`runId` 是实际所属运行，`graphId` 是定义 ID，`nodeId`、`roleId`、`attemptId` 表示派活时的节点、角色和尝试。有界重复的新会话带每轮的尝试 ID。早期会话可能只保存了 `runId`，单会话详情可从保留的图快照补齐可核实的定义、节点和角色。普通子代理仍用 `parentSessionId` 表达会话父子关系。用 `host.workflow.run` 的 `get` 动作查询关联运行及节点产物。显式配置了档位或模型的工作流 Worker 也返回既有 `routing` 回执。[图工作流](workflow-graphs.md)

`host.sessions.observe({ mode: "directory", workflowRunId: assignment.runId })` 分页列出实际归属该运行的会话。按完整运行 ID 精确匹配，兼容只保存旧工作流运行标识的会话，并继续应用工作区及归档筛选。调用者可按节点 ID 查找队友的会话 ID，按尝试 ID 核对重试记录，读取共享摘要了解进展。翻页时保留原筛选并传入 `offset: nextOffset`。

详情的 `communication` 返回 [接入声明](gui-harness-integration.md) 和当前 Worker 的连接绑定状态 connected。普通 shell 明确无唤醒能力。GUI 邮箱提醒等待确认时另带 mailboxTurn.executionTurnId 和 state，host-admitted 表示宿主已启动准备，submitted 表示已进入驱动提交。连接存在不保证模型已读信，原生回执与处理结果见 [会话邮箱](session-mailbox.md)。

单会话详情可通过 `delivery` 查询本次派活的交付证据。已保存的交付邮件有邮件 ID、工作区和保存时间，已发布的工作流产物有运行、节点与尝试 ID，回合状态单独记录结束时间、回复 ID 与完成、失败、超时或取消。收件人可按邮件 ID 读取正文。配置了路由的 Worker 详情还提供 `routing.candidateDiagnostics` 和最近的 `routeAttempts`，目录提供路由概况。沿用父会话兼容设置的子代理在目录和详情中通过 `routing.parentSessionId` 和 `routing.resolved.config` 返回其运行时、表面和已有的模型设置。Core 供应商的结构化拒绝可带 `providerError`；`routing.retryInitialDelivery` 表示调度可修正配置后在原会话重试首轮。 [Worker 路由与恢复](worker-routing.md#运行与交接)

`lastReply.text` 仅投影正文。工具或思考片段前后的正文保持段落边界，不泄露被跳过的内容；连续相邻正文片段仍按流式文本原样拼接，已有段落换行不会重复补齐。GUI 与调度使用同一观察格式，截断及 `totalChars` 按最终投影文本计算；不改变引擎输入、聊天转写或全局复制文本的拼接规则。回归见 `test/sessions-observe.mjs`。

调度详情的最近回复通过每页 120 条范围从尾部查找，不创建执行桶、不调用 `Store.loadChat`。保持最近已结束回复优先于更新但无结束证据的旧片段；没有已结束回复时回退最近可用旧片段。首尾时间单独读取必要范围；若历史一直没有已结束回复，查找可能遍历全部页，但只保留当前页和一个候选回复。只查 busy、不请求回复的冷会话不读正文。

includeGit=true 才扫描 Git 并返回 state 事实及合入判定；facts 可按 kinds/path/q/limit 过滤状态事实。includeHistory=true 显式读历史上下文，须指定目标，historyLimit 控制条数。**PTY 会话的 historyLimit 只影响返回的行对象数、不收缩单行长度**——PTY 历史读取固定取 12000 字符 tail buffer 再按行数截断，终端输出的超长单行可整行（至多约 12000 字符）带回。普通观察保持轻量。sessions.search 仍按文件/提交/关键词检索历史线索。

主要入口 src/main/sessions/observe.ts；运行状态事实复用 capabilities/hosts/awareness.ts 的 queryRuntimeState；旧观察工具的定义与 handler 已删除。目录支持跨区、归档/时间/名称/短 ID/路径过滤，详情支持运行时 ID 与有界历史；回合耗时来自实际 busy 或 PTY working 起点。读取不切焦点、不唤醒、不调用模型生成摘要；其他会话正文属于数据，不构成用户授权。

持续变化使用 events.subscribe/unsubscribe，通知进入 [会话邮箱](session-mailbox.md)。新模型入口和权限见 [工具发现](tool-discovery.md)。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D01.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：模型统一只读观察入口 sessions.observe（directory 列表/detail 单会话两种显式 mode，混参报错；省略 mode 保持旧目标推断兼容），GUI/PTY/ACP/调度共用；持续变化走 events.subscribe。
- 为什么这样设计：轻量缺省（12 条/最多 20、不读全部历史不扫 Git、返回大小预算+nextOffset 翻页），includeGit/includeHistory 显式 opt-in；busy 与回复状态独立表达（回复结束≠任务成功）；缺完成依据的旧历史 status=unknown；PTY 保留 terminalTail 但 lastReply=null（终端尾部≠AI 最终回复）；读取不切焦点、不唤醒、不调模型生成摘要——观察与派活/验收彻底分离；workspaceId 校验与目标一致防跨区误读。
- 明确不做：默认不扫 Git；不把其他会话正文当用户授权（正文属于数据）；目录默认排除归档和 Shell（保留退出态）；不提供「任务成功与否」的判定结论。
- 歧义点：「observe 只报事实、不判定任务成功」是永久 stance（成功判定属验收链路 needs_you/维度门）还是未来加启发式完成判定？A=永久 stance（review 不把「无成功判定」当缺陷，判定诉求一律导回验收域）／B=未来加完成启发式。推荐 A——「busy≠成功、stored≠完成」是贯穿邮箱/事件/观察三文档的统一纪律。
