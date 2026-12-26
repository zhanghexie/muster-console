# MiniMax Bunny 与 Muster 调度机制对照

2026-12-26 · 调研及离线验证 · 未改动运行时

**建议让调度能追溯每次交付对应的用户要求、已审版本和剩余验收项。** 目前 Muster 能知道信已保存、Worker 已结束、看板已处理，也有独立的 Git 检查。普通派活时，这些证据分散在不同地方，不能仅凭其中一个状态断言其余步骤已经完成。

优先把普通 Worker 的回执和验收结论关联起来。另有两项宿主可靠性工作值得尽早做，分别保证重要告警在合并期间可恢复、承诺排队的委派能在重启后对账。随后再优化唤醒次数、原话传递和模型组合。保留会话制、专家朋友和图工作流，不恢复[已移除的共享任务池](../features/shared-agent-tasks.md)。

## 依据和范围

- ShiJie Xie 12 月 24 日的[中文文章](https://x.com/Shijie_MiniMax/status/2135958034560291222)通过[全文转载](https://article.hmyy.org/a/2673)核读，X 页面未能直接打开。数据口径另核对了 [MiniMax Code 技术报告 v1](https://arxiv.org/html/2612.13801v1) 第 3.5、4 节和附录 F。文章含桌面产品行为，论文的注意力实验使用 0.8.0。
- MiniMax Code [公开 main 快照](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967)，包版本 0.8.5，Bunny 标注 Preview。下文外部源码固定到该提交。核查了工具参数、装配默认值、任务存储、事件处理和结案分支，不能据此推断闭源桌面端与预览版完全相同。
- Muster 以本地 `dev` 工作树为准，基线 `2de3f92550d1`，含已有未提交改动。重点是交互调度发起的普通 Worker，另用工作流、专家和外部 Harness 对照。全部实验用临时合成数据，未读取个人工作区历史。没有用户使用频率或真实返工率数据。

## 先看一次返工

假设调度让同一个 Worker 出报告，第一版只写了 Windows，调度要求补 macOS 和 Linux。第二版完成时，用户正在和调度讨论另一件事。真正需要的是一条带第二版证据的待验收记录。打断聊天、重复创建 Worker、把上一封信再读一遍都解决不了这个问题。

| 环节 | Bunny 公开实现 | Muster 当前实现 |
| --- | --- | --- |
| 派给谁 | [校验派发者](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/assignment-refusals.ts#L27-L45)，限制 Bunny 的任务继续派同类任务。任务内部仍可能有辅助子代理 | [创建入口](../../src/main/capabilities/hosts/creation.ts#L69-L96)区分调度、父 Worker。调度可直派，也可让[专家朋友](../features/expert-friends.md)组织执行。父子身份来自宿主 |
| 何时开工 | [排队器](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/assignment-queue.ts#L97-L166)跨事项按入队时间选取，已提交待启动也占位，等人和待审不占位。[上限](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/contracts.ts#L41-L64)为 20 | [工作区并发](../../src/shared/sessionQuery.ts#L105-L138)默认 50，0 表示不限。空闲、已退出、归档、等人和完成不占位。另有[全局自治回合闸](../../src/shared/turnGate.ts#L15-L26)，默认 4 槽、15 分钟租约，限制的是后台调度回合 |
| 什么算新结果 | [回报服务](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts#L348-L374)用任务会话、执行回合、结果状态辨认完成报告，对失败另做归并。区分调度派发与用户直接发起的回合 | [普通派活 ID](../../src/shared/workerDelivery.ts#L15-L42)为 `worker:<sessionId>`，工作流为 `workflow:<runId>:<attemptId>`。普通会话保留最新轮次和交付信引用，宿主通知按派活 ID 去重 |
| 交付后谁接手 | [记录投递和验收回合](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts#L1009-L1045)，[重启时核对未报告的轮次](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts#L225-L273)，能区分报告已送达与验收仍在进行 | [WorkerDeliveryService](../../src/main/tasks/workerDelivery.ts#L45-L115)复用已存的 `handoff`，或在非人工 `done` 且对应回合成功后发待验收信。[启动补偿](../../src/main/tasks/workerDelivery.ts#L161-L179)会查缺信。[验收日志](../../src/main/sessions.ts#L2950-L2965)按会话记录时间、决定、备注 |
| 哪个状态可以合入 | Bunny 的普通任务结案和 Git 操作要分开看 | [看板验收资格](../../src/shared/boardReview.ts#L28-L44)只认待验收类 `needs_you`。[通过或打回](../../src/main/capabilities/hosts/sessions.ts#L537-L590)检查资格。隔离树通过可能直接触发合入，另有独立的 [integrate 入口](../../src/main/capabilities/hosts/sessions.ts#L765-L803)与[仓库身份、候选和目标校验](../../src/main/git/worktreeTaskIntegrate.ts#L93-L207) |

### 离线复现的两个边界

**同一 Worker 连续交付。** 在 [worker-delivery 夹具](../../test/worker-delivery.mjs)上模拟模型报 `done`、GUI 成功结束、等待第一封宿主通知保存，再清掉完成态、换回复 ID、再次报完成并成功结束。第二次结束后最新回复 ID 已更新，宿主完成通知仍为 **1 封**，指向第一条回复。再发一封新 ID 的正式交付信，正文保存且 `digest=true`。对照工作流尝试 `a1 → a1 → a2`，得到 **2 封**宿主回执。

这是回执身份的粒度差异。现有去重能挡住同一次交付迟到的信，但没有足够信息区分新一轮返工。该实验只经过回执服务，没有模拟真实调度决策。其他事件、主动查信、[observe](../../src/main/sessions/observe.ts#L112-L137) 仍能取回信息，不能由此推断每次返工都漏报。另一个容易误判的地方是，邮件中写着“待验收”时，Worker 可能已在 `done`，直接调用 `review(passed/rejected)` 未必符合看板资格。

**守卫触发后，合并窗口内重启。** 在 [guard-state 夹具](../../test/orchestrator-guard-state.mjs#L148-L201)中冻结投递定时器，触发心跳超时和等人超时，调用 `shutdown()`，在同一临时目录新建事件泵再扫描。重启前队列有两类告警，重建后队列为空。原因是[触发时先记 fired](../../src/main/orchestrator/events.ts#L564-L587)，[合并队列在内存](../../src/main/orchestrator/events.ts#L374-L389)，[写邮箱发生在 flush](../../src/main/orchestrator/events.ts#L713-L787)。旧状态仍满足去重条件，但这一批通知尚未进邮箱。此结论限于编排泵，已入库的邮件、独立订阅和其他通知来源各有保障。

## 值得借鉴的机制及落点

### 1. 让验收结论对应具体交付版本

建议只扩展 [WorkerDeliveryState](../../src/shared/workerDelivery.ts) 和 [acceptanceLog](../../src/shared/boardReview.ts)，由宿主维护少量可追溯字段。现有邮箱继续负责正文和投递，工作流继续拥有节点尝试。先在普通顶层 Worker 中验证。

1. **标明这次工作的起点。** 初派、明确要求返工、明确追加新交付时，由宿主分配交付轮次。追问进度、普通插话、重试同一请求、切换底层候选模型都沿用原轮次。用户直接在子会话开始的无关工作不自动算进调度验收。无法判定归属的回信保留为普通信，允许显式关联。
2. **关联本版证据。** 交付记录带派活 ID、轮次、来源消息引用、执行回复或交付信 ID、证据引用和检查状态。用于合入的代码再关联候选提交和目标快照。晚到的第一版信只补第一版证据，不得覆盖第二版。GUI 可用可信回合和消息 ID，CLI 缺少原生回合标识时用宿主投递标识与显式交付关联，不把终端静默当成验收成功。
3. **分别记录已送达和已裁决。** 调度读信只推进投递记录。验收结论必须指向当前交付版本，决定可以是通过、退回、暂缓或无需继续处理。沿用现有权限和看板操作，向后兼容旧记录。正在审第一版时收到第二版，旧结论只能留作历史，不能放行新提交。独立记录用户停止，不在后台自动复活。
4. **只补缺少的步骤。** 调度中断后，先对照最新轮次、投递记录和验收结论。已发未审只恢复待审状态，已审未通知只补通知，禁止重跑 Worker 或重放合入、发布等操作。没有新证据时，宿主仅修复本地记录，不消耗模型回合。保留 `notifyOnCompletion:false`、归档、取消及原有静默语义。

可以参照 Bunny [带身份校验的状态更新](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/session-system/assignment-tasks/repo/transitions.ts#L79-L97)和[复核失败的有限重试](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/verdict/review-give-up.ts#L25-L63)。**不建议照搬它的自动结案。** 公开版对某些普通报告，在调度复核回合成功结束、没有独立裁决门和在跑的后台任务时，即使没有显式结论，也可用报告摘要写入 `automatic: true` 的完成记录。[完成分支](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts#L619-L687)和[阻止条件](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/conclusion-facts.ts#L49-L65)均有体现。尤其不能把这一分支映射成 Muster 的验收通过或 Git 合入。

### 2. 先保存需要恢复的事实，再合并通知

文章用 Inbox / Outbox 解释整体架构。公开版中可以直接核实的保障分布在任务记录、待启动字段、回报键、复核记录和投递基线中。内存里的批次也会丢，重启时可以用持久事实重建。没有证据表明所有渠道的每一步共享同一个事务。

**告警。** 优先保护不可静音的底线事件。把一次持续故障的标识及待投递状态一起持久化。归并只决定什么时候投递，不能提前消掉待投递责任。投递成功凭邮箱回执确认。若邮箱写入后进程退出，在确认前先按稳定键查已存回执，不能让重新分批或随机事件 ID 造成重复。恢复时重新核对会话归档、已完成、故障解除和明确静音等条件。保留宿主诊断及退避，不给故障 Worker 注入自检任务。

**普通派活。** Bunny 的 [request_id 是可选参数](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/agent-tools/src/desktop/local-assignment-tools.ts#L257)，传入时[按派发方和请求 ID 查重](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts#L1113-L1123)。[启动时继续 pendingStart](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/assignment.service.ts#L462-L465)。Muster 的[普通委派队列](../../src/main/tasks/delegateQueue.ts#L32-L56)和出队中记录在进程内。模型发起的常规 [sessions.create](../../src/main/capabilities/hosts/creation.ts#L69-L102) 没有像[图工作流](../../src/main/workflow/graphEngine.ts#L246-L259)那样先持久化稳定创建键。现有 [delegateTask](../../src/main/tasks/delegate.ts#L579-L615) 已有按键复用 GUI 首信回执的能力。

建议由宿主根据可信派发身份和动作 ID 生成稳定键，同一轮批量派发还要区分子项。向调度确认 `queued` 前保存最小必要参数与受控引用。重启逐项区分未创建、已创建未交付、交付结果不明、已取消。重新验证工作区、物理路径、隔离组、父子关系与授权。未知结果沿用[路由 blocked](../features/worker-routing.md)与人工核对。不能按文字相同合并两次有意派发，也不能把 [waitFor 的至少一次续接](../features/resume-wait.md)推广到有副作用的操作。

### 3. 让原始要求和可检查条件随委派传递

[派发工具](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/agent-tools/src/desktop/local-assignment-tools.ts#L219-L233)要求 `content`、`user_words` 和非空 `done_when`。[工具实现](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/agent-tools/src/desktop/local-assignment-tools.ts#L551-L604)从调用参数取这些值，[首信渲染](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/coordinator-text/task-session.ts#L23-L45)拼装，任务执行时[补充约束与事项内容](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/execution-reminder.ts#L66-L109)。这保证了指定字段会随任务传递，仍不能证明模型填入的引文逐字对应用户消息。

Muster 已用[共用工作指引](../../src/shared/workerGuidance.ts#L19-L27)要求写清目标、范围和验收条件，GUI 和 CLI 都会交付调度写出的任务正文。建议再由宿主按可信消息 ID 提取与本次委派有关的原话及后续修正，限定工作区、接收者权限、引用范围及版本。附件沿用授权引用。不要复制整段 IM 对话、敏感输入或无关项目历史。调度写执行目标，宿主保留原话出处。用户把“可以上线”改成“仅本地验证”时，旧授权不能随历史摘要恢复，实际动作仍走权限检查。

Bunny 的[机检](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/review-checks/done-checks.ts#L217-L246)有一个值得直接采用的区分。用公开版函数检查合成文件 `r.md`，内容是标题 `result` 和一行 `TODO`，结果如下。

| 条件 | 实际返回 | 在 Muster 中的建议 |
| --- | --- | --- |
| 存在 result 标题 | 通过 | 记录已核对的产物版本 |
| 不含 TODO | 失败 | 将具体证据交给原 Worker 修复 |
| 交付清单中没有 no.md，要求该文件存在 | 未检查，`failedCheck=false` | 缺证据仍须处理，不能静默当绿灯 |
| 论证正确 | 普通文本条件不产生机检行 | 由调度对照证据判断，必要时派只读复核 |

[装配默认值](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/application/session/bunny-composition.ts#L1068-L1075)开启机检提示，独立复核的强制门 `verdictGate` 默认关闭。[检查计划构建失败时可以省略提示](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/review-checks/review-block.ts#L66-L87)。因此不能把“没有红字”当通过。

Muster 的[维度门](../../src/shared/dimensionGates.ts#L16-L22)已有 i18n、motion 两项，[触发点](../../src/main/sessions.ts#L3527-L3533)在编排会话进入 `needs_you`。建议另给交付条件记录通过、失败、未核验，按适用范围检查声明产物、测试回执和候选版本。只读既有证据，不能把模型传入的命令当自动检查脚本。对高风险或证据冲突的交付，让独立审查者只看目标、有效约束、验收条件和本版产物。没有理由给所有普通回答再挂一个审查模型。

### 4. 把“值得唤醒调度”和“值得打扰用户”分开判断

Muster 已经有三种不同的时机，不能把所有消息统一改成两秒。

| 路径 | 现在怎样处理 | 建议 |
| --- | --- | --- |
| 编排泵、即时订阅 | [默认合并 25 秒，最长 45 秒](../../src/shared/notifyQueue.ts#L34-L43)。[订阅策略](../features/subscription-policy.md)区分唤醒、顺带和静音，关键风险有不能静音的底线 | 保留策略。先补合并前的恢复能力 |
| 普通信与完成回执 | [邮箱初次调度默认延迟 120 毫秒](../../src/main/messages/wake.ts#L43-L83)，忙闲、准入和重试还会改变真正送达时间。订阅通知另有[准备和消费回执](../../src/main/messages/hostNotifications.ts#L16-L110) | 只在同一调度下对可合并的普通完工试验短窗口。等人、审批、明确阻塞和用户消息保持优先。不要给现有合并窗口再叠一层固定等待 |
| 对人表达 | [后台普通输出隐藏](../features/scheduler-prompt-injection.md#后台回合的可见性)，[scheduler_publish](../../src/main/agent/providers/schedulerPublication.ts#L27-L42)显式发布，提问走 `host.ask`。系统通知与远程来源另有策略 | 日常协调静默，变化摘要在桌面可查，决策、审批和用户约定的交付才按授权路由主动触达。跨回合按交付版本和原因去重，提醒到点仍按用户约定交付 |

Bunny 在[普通任务回报批次](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts#L848-L915)中等待约 2 秒，同一目标滚动 60 秒内送出 3 批后推迟，忙碌时等待。[按来源分批](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/origin-routing.ts#L19-L39)保证同一轮回复属于同一个对话。这个限速并非所有用户输入和独立裁决共享的全局限额。对 Muster 更重要的是确保同一工作区中的飞书群 A、私聊 B、本地桌面不会因合批而互相收到内容。内部可合并判断，对外回复必须分别验证来源、线程、接收人和权限。

文章的三级打扰策略可作产品准则。公开版的[约 450 字](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/assets/agents/bunny/system-prompt.md#L468-L476)见于提示指引，未据此确认所有出口都有硬性字数限制。[低额度暂停](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/application/session/bunny-memory-composition.ts#L657-L681)可在记忆提取、检查和事项整理路径核实，已知五小时或周额度有一项低于 20% 时跳过。Muster 使用多家服务商，额度未知不能当作还有足够额度或已经耗尽。可暂停非紧急整理，不能压掉审批、故障和已承诺的提醒。

### 5. 让调度知道上次实际看过什么

最有价值的上下文优化是 Bunny 的[投递基线](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/delivery-baseline.repository.ts#L21-L83)。首次给当前状态，以后只给变化。写入历史后才更新基线，准备期间有更新的条目不能被旧值覆盖。[任务变化](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/task-delta.ts#L15-L64)优先列需注意项、错误、结束、运行中，最多列 10 条。其余如果只报了数量，保留待投递。局部快照缺一行不能推断任务删除。换段或回退后[清除基线](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/assignment/state/delivery-baseline.repository.ts#L117-L135)。

Muster 的[态势快照](../../src/main/orchestrator/situationWriter.ts#L40-L86)已有需处理名单、排队量、未读量和事件深度。[Core](../features/core-context-compression.md)保留分支内原始证据和可回读的压缩来源，[调度记忆](../features/scheduler-memory.md)另管长期知识。可先把待复核、退回后新交付、未答问题和重要阻塞做成按调度会话与分支隔离的差量。只在下一次已有回合附上，优先显示需要判断的少数项，细节走 `sessions.observe`。原生上下文确认接收才推进基线。回退、切换 Harness 或无法证明继承时，重建有界全貌。模型收到信息和用户看过消息要分开记。

[工作状态](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/working-state/contracts.ts#L6-L31)把纠正、约束、未决问题和信息缺口分开，支持[替代与过期](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/working-state/working-state.service.ts#L138-L198)。文章描述按事项隔离和 70/30 预算，公开快照中[只有 context_gap 可带 space 范围](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/working-state/entries.ts#L47-L56)，[渲染按类别裁剪](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/local-runtime-v2/src/service/working-state/render.ts#L23-L35)。Muster 应优先沿用工作区、会话、派活轮次的权限边界。短期约束随工作结束失效，长期偏好仍走原有记忆确认流程。

压缩阈值也需要按模型窗口实测。实跑[预算函数](https://github.com/MiniMax-AI/minimax-code/blob/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/shared/src/segment-context-budget.ts#L28-L55)，输出上限同为 16,000 时，128,000 窗口得到软线 67,200、重建 13,440。1,000,000 窗口得到软线 590,400、重建 25,000，后者受上限约束。[论文表 6](https://arxiv.org/html/2612.13801v1#S3.SS5)中，同一压缩轨迹能否查原文对得分影响明显。先测用户改口、被否决的提议、切分支和多项目召回，再决定是否需要新增后台摘要调用。

## 模型配置和效果评估

[技术报告 §4](https://arxiv.org/html/2612.13801v1#S4)把人需要读写的内容和重新进入会话的次数折算成注意力时间。3、5 路实验共 24 题、384 次任务运行，使用模拟用户。[附录 F](https://arxiv.org/html/2612.13801v1#Sx1.SS6)还给出不同计时假设及质量变化。例如 5 路混合配置 G7 相对 G4，示例折算时间为 0.509 倍，但 16 道 GDPval 中少通过两道，综合质量差为 −0.0293。节省注意力需要同时报告质量代价。

[模型搭配实验](https://arxiv.org/html/2612.13801v1#S4.SS4)是另一组 111 题、每题 4 轮。M4 调度、Flash 执行的费用约为双 M4 委派的 23%–45%，质量分 0.676–0.689，对照 0.700。反向搭配示例费用 1.08 倍、质量 0.654。基准是相同委派方式下的全旗舰配置，不能据此推算 Muster 用户节省比例。单任务多花 31%–41% Token 是文章报告的结果，论文第 4 节说明存在单任务开销，表 9 展示的是 3、5 路实验。

保留[四档候选、用户明确指定和故障后继](../features/worker-routing.md)。一次紧耦合排障由一个负责人做到底。可独立核对的检索、格式转换、固定范围改动才试较低成本候选。跨仓设计、模糊约束和关键取舍让能力更强的模型处理。专家适合持续协调和反复判断，固定依赖与重试交给图工作流。保留并行写入时的 worktree 隔离，不能用其他团队的冲突率替代本仓风险判断。

## 如何决定是否上线

| 顺序 | 用合成数据验证的场景 | 验收标准 |
| --- | --- | --- |
| 第一批，交付版本 | 重复回执、要求返工、旧信晚到、用户直接进入 Worker、审查中断、新提交替换旧提交 | 同一轮只产生一条有效待验收记录，新一轮独立可见。旧版结论不能批准新版。恢复不重跑工作 |
| 第一批，重启恢复 | 入队后、建会话后、首信提交后、告警合并中、存信后未确认时分别退出 | 已确认排队的请求可定位，交付不明时可见且不盲重放。持续告警不漏不重，已解除的不再唤醒。自愈模型调用为零 |
| 第二批，来源和差量 | 12 项同时变化、两群一私聊、用户正在输入、切分支、同一约束先同意再撤回 | 只计数的项目下轮仍能取到，无跨来源泄露，无旧约束复活。记录用户消息到首次可见回复的 P95 |
| 第三批，经济性 | 同一批 1、3、5 路工作分别跑现状、只改合批、只改模型组合 | 分别统计每个验收通过结果的费用、用户追问和切换次数、前台可见字数、误结案、返工及等待时间。缺失用量单列，不能按零计 |

若只能先做一个改动，选**让普通 Worker 的第二次交付能独立进入待验收，并把结论绑定到这次证据**。第一版可以先只在宿主记录与观察接口核对，不新增模型回合。后续增加注入点先登记到 `src/main/agent/injection-registry.ts`，变更能力参数时同步域技能和功能文档。

## 本次验证范围

以下 8 个仓库离线测试通过。另用两处临时扩展夹具做了上面的同会话返工和合并前重启实验。Bunny 只执行了独立的 `runDoneChecks` 和 `resolveSegmentContextBudget`，其余为源码核对。

```sh
node test/run.mjs delegate-queue.mjs session-query.mjs board-review.mjs dimension-gates.mjs subscription-policy.mjs scheduler-background-turn.mjs orchestrator-guard-state.mjs
node test/worker-delivery.mjs
```

验证环境为 macOS 上的 Node.js 24.14.0。未启动两款桌面客户端，未实测 Windows、macOS、Linux 的真实调度链路，未运行全量测试、在线模型评测或真人计时。
