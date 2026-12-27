# 编排事件与调度唤醒

编排事件泵把相位、停滞、并发空位、合入风险和工作流事件归并成通知信。普通状态与自定义事件订阅统一使用 events.subscribe/unsubscribe；调度订阅命中后通过持久投递账本进入 PI 隐藏事件上下文，会话只显示数量提示，Worker 订阅继续使用邮箱。即时状态读取使用 sessions.observe。共享任务表、任务翻转、任务悬挂守卫和简报注入排空事件已经删除。

## 事件与范围

按会话产生的编排事件只跟踪 SessionMeta.orchestrated=true 的普通会话；隐藏、已删除或已归档会话不报。phase=done 后不再产生心跳、needs_you 超时、回合结束或失败提醒；进入 done 的相位转换本身保留策略和工作流观测能力（默认静音）。调度经 sessions.create 派活会自动置位；UI、扩展和 Worker 创建不自动收编，父子关系也不等于编排关系。调度可用 sessions.setOrchestrated 显式修改。排队派活保留捕获的调度身份。

| 来源 | 入口 | 默认行为 |
|---|---|---|
| needs_you / error 相位 | NotifyBus.onFlip → onFlip | 唤醒 |
| done 相位、回合结束 | onFlip / onTurnEnd | 刷新或清理守卫状态，默认静音 |
| 网络续作用尽 | onTurnFailed → turn_error | 唤醒 |
| 隔离树提交 | onGitReflog / onFsChanged | 默认静音 |
| 空位释放且仍有排队 | onSlotFreed | 唤醒 |
| 合入受阻、维度门红灯 | enqueue | 唤醒 |
| 路由交付不确定（Worker routing 进 `blocked`） | sessions.noteWorkerRoute → noteWorkerRouteBlocked（`worker_route_blocked`，attempt 去重） | 唤醒 |
| GUI 会话事件写失败 | writer 失败边沿 → `session_event_write_failed` | 每段持续故障唤醒一次，附会话 ID、原因与处理建议 |
| Worker 任务仓检查重试耗尽或快照失败 | workerTreeGuard → merge_blocked（worker-tree-guard key） | 同一持续问题去重后交调度，不回注 Worker、不刷新心跳 |
| 心跳 / needs_you 超时 | tickGuards | 唤醒，去重状态持久化 |
| 部分采纳、PR 已合并待核对 | settleNotify / prMergedWatch → settle_warn | 唤醒 |
| 工作流进展 / 待答 / 结束 | enqueueWorkflow | 进展顺带；待答、失败、中断、完成唤醒 |

会话守卫只读实际生命周期、相位、最后活动和忙状态，不查共享任务。活动时间保留于原 JSON，当前告警代号和 fired 以 SQLite 为准。工作区级的合入、并发与工作流信号不受会话编排标记过滤。

## 路由交付不确定（worker_route_blocked）

背景缺口：Worker 运行中路由进入 `blocked`（`delivery-unknown` 等）时，会话停在「交付不确定」，但心跳守卫只覆盖 working/quiet，`isSessionStallEligible`/`sessionHasStalled` 明确排除 idle/blocked，于是调度永远收不到信号，只能等 15 分钟 heartbeat 或人工发现（一次 Git 颜色 Worker 就这样静默卡住）。修法不是放宽守卫把 blocked 伪装成停滞——那会污染心跳语义和去重状态——而是新增一条专属事件。

- 入口唯一：`sessions.noteWorkerRoute()` 落库 `blocked` 后发一次；`workerRoute.ts` 的交付不确定、路由耗尽、`handlePtyExit` 三入口都走该漏斗，别处不得重复发。
- 内容包含会话 ID、名称、attempt 和 reason。有已确认的服务商错误时带脱敏的 HTTP 状态、错误码和消息。可重试的 Core 原任务首轮拒绝附设置修正及 `host.sessions.recover({sessionId, retryInitialDelivery:true})` 入口。
- 去重键：`worker_route_blocked:<ws>:<sid>:<attempt>`。同一 attempt 后到覆盖先到，重复 `noteWorkerRoute`/轮询不刷屏；新 attempt 天然重新武装；恢复成功进 running/idle 不再报；`sessionEventAllowed` 白名单拦掉隐藏、归档、非编排与 phase=done 会话（不再对已收口会话告警）。
- 策略：`builtin.default` 已让它默认 wake，同时在 `POLICY_FLOOR` 显式登记——用户规则写 mute 也会被底线升级为 wake（`floorOverride`），与维度门红灯同档。
- 该事件不刷新心跳活动（`enqueue` 的 touchActivity 缺省只对 phase/turn_end 生效），因此不会把「停在交付不确定」伪装成活跃会话。

回归：`test/worker-route-blocked-event.mjs`（首报唤醒、同 attempt 去重、新 attempt 再报、手工会话/hidden/归档/done 过滤、策略底线强制 wake、单漏斗源码守卫）。

## 会话事件写入故障

`session_event_write_failed` 经现有编排队列寄给工作区调度，范围包括可见的手工会话。重复写入失败由 writer 退避，同一段持续故障只入队一次。策略底线保留 `wake`。如果调度邮箱也写失败，编排泵保留队列并重试，诊断日志记录当次故障。故障检查、退避和收口由宿主完成，无需唤醒故障 Worker。

## 持久化与唤醒

会话信号在 enqueue 与 flush 两处检查当前状态，wake 与 digest 都过滤，避免告警入队后会话归档、旧告警仍延迟投递。终态扫描清除 needsYouSince 和两类 fired 键，取消归档或重新激活后可再次告警。已保存的邮件不追溯删除。phase、turn_end、turn_error、heartbeat_stale、needs_you_stale、worker_route_blocked 按会话白名单过滤；merge_blocked、dim_gate_red、settle_warn、并发补位和工作流属于独立风险或工作区信号，不因附带会话归档而丢弃；普通 facts 订阅的历史事实不在这里改写。

digest 的 phase pending 只保存事件 envelope 和顺序，正文继续以 `events` 表为唯一来源。打开旧库时会把仍由 pending 保留的旧正文恢复回 `events`，再移除历史重复列；保留中的事件不会被 retention 提前删除。

2026-11-03 排查：evaluateOrchGuards 原已过滤 archived/hidden，heartbeat 共用资格函数也排除 done，needs_you 判定只接受该相位。setArchivedOne 设置 archived/exited、保留历史 phase 是预期存档行为。已证实缺口是 flush 未复核终态，以及 onFlip/onTurnEnd/onTurnFailed 接受终态迟到事件。test/orchestrator-terminal-state.mjs 用可控时钟复现“超时入队→调度忙 hold→归档/done→flush”，覆盖两类守卫恢复告警及 digest 清理；还原修复后断言失败。未读取历史现场私有存储，不能断言指定历史邮件必然来自这一时序。

## 归并与重要告警恢复

`enqueue` 只在首次接收时更新活动、通知工作流旁听者、判定订阅策略。内置 `POLICY_FLOOR` 和守卫实际判为 wake 的告警交给 `AlertOutbox`。其他 wake 沿用内存队列，最多 40 项。digest 在内存保留至多 20 项，仅随唤醒捎带。mute 不入队。普通事件只有随重要告警封批后才获得该批次的恢复保障。

- **接收**。事件泵沿用主进程传入的 `guardStateDir`，通过独立连接写入 userData 下现有 `event-log` 的 `orch_alert_*` 私表。守卫当前代号和待发项同事务提交，成功后才写内存 fired。持续风险按工作区和语义键合并，保留首次时间并更新最近时间与详情。回合错误、相位错误和会话日志故障各自保留发生 ID。持久项不占公共游标、不受事件日志 72 小时裁剪。
- **合并**。工作区按已存时间续算合并窗口，默认 25 秒、最长 45 秒。调度忙或有待答问题时延后，调度自身处于 `needs_you` 仍可存信。待发项超过 40 条时分批，未确认告警不会被内存上限挤掉。发送前再核对终态、活动时间、等待相位、路由的当前 attempt、实际排队和并发位。工作流问调度时按 runId 和 askId 查原运行记录，已回答的问题不重发。
- **投递**。每个工作区串行封批，冻结正文、事件、摘要和 `event-batch` 键。收件人固定为该工作区的调度。宿主调用 `deliverAgentMessage`，即使当前在工具调用链内也以 host 身份寄出。后到事件另排。重试先按确定信 ID 核对收件人、正文和 stored 回执。已存仅补确认，确认未存时才可剔除已解除成员并原子重封，查询失败或冲突保留原批。
- **确认与清理**。存信后立即释放批次正文。可辨认的来源保留最小回执，恢复时清理超过七天的回执。守卫代号保留至解除。仅有旧 fired 的快照无法证明存信，仍在持续的风险允许一次带 `[legacy recheck]` 标记的复核。恢复不会重跑 tap、规则命中或活动更新。关闭工作区冻结，重新打开复查，永久删除清理该区私表。
- **故障边界**。坏记录原样隔离在 `orch_alert_quarantine`，诊断只含定位信息。库不可写时不提前置位，保留内存重试并退避。强退发生在首次成功持久化之前时，无法承诺还原没有上游记录的瞬时事件。修复存储、重建守卫和核对回执均不调用模型。

邮箱统一发有界读信提醒；调度的自治回合准入继续在提醒发送处生效。收件人主动 sessions.readMessages 取正文，保存、提醒、已读和业务完成是不同状态。信件保存及已读回执不会变成新事件；防回声时间窗（原 noticeScope）已随邮箱与事件系统解耦整体废除，提醒引发的纯 lifecycle/activity 变化由 `dispatch.ts` 的事件面收敛过滤拦截（这两类事实不再向订阅方投递），避免循环唤醒；后续真实业务相位仍可发布。

## 统一事件订阅

心跳守卫与 pipeline 扫描共用当前执行资格及超时函数。已派过任务不再意味着当前仍在运行；dormant、idle、等待用户和明确在途执行不报停滞。每次 tick 读取会话自己的启动/输入/hook/输出时间，真实活动解除持久去重；告警入队不刷新活动。文件监听无法归属具体 Worker，因此不再将工作区文件变化广播为全体 Worker 心跳。needs_you 的待处理提醒仍独立保留。

awareness/dispatch.ts 匹配内置事实和已批准的自定义事件。默认工作区取可信订阅方；旧无工作区订阅按订阅方归一，不扩大到全部工作区。同事件命中多个订阅，每个收件人只寄一封，邮件保留源事件 ID、类型、数据、发生时间与订阅 ID。先保存成功再提交限频账，失败允许以同一事件身份重试。

调度缺省订 pipeline.verdict 和 session.phase=needs_you；Worker 默认无订阅。默认集只播种一次，退订后不自动复活。调度事实订阅仍过 scheduler.policy：编排会话相位由 phase 事件覆盖，避免重复；手工会话相位可按用户规则静音。digest 通知存信但不单独唤醒，mute 不寄信。

模型面订阅写入回执只返回本次新增的 `subscription`（含 ID 和归一化条件）或退订的 `id`，不附带整份订阅清单；可用 `host.events.list` 查询当前获授权的订阅。列表是查询时的当前状态，不是写入时的快照。跨会话订阅即使获批也不授予 Worker 读取目标其他订阅的权限。宿主内部调用仍保留原始结果。

`events.list({subscriptionId})` 接受 `kinds` 和 `source` 创建的订阅 ID。它在已有事件日志上分页，保持订阅的工作区、来源、种类、路径和关键词过滤，也排除自己的发射。新 `kinds` 订阅记录起始序列，旧记录用订阅创建时间作为下界。读取单条内容使用列表返回的事件 ID，同样检查订阅有效范围。回溯只读，通知仍由原投递路径生成。

自定义来源的 events.register/review/emit 保留 pending 审核、合法发射者和订阅资格。发现目录只说明可用入口，不提供审核权。旧 schedulerFactSink/enqueueFact 第二投递路径已删除。

事实事件写入持久日志时，投递 ID 由事实字段 ID 和完整 payload 摘要共同组成。同一事实的完全重复写入保持幂等，字段值变化会产生新的事件记录，避免复用稳定字段 ID 触发 `Conflicting event delivery ID`。

## 关键文件与验证

| 文件 | 职责 |
|---|---|
| src/main/orchestrator/events.ts | 编排归并、守卫、策略、存信与恢复 |
| src/main/orchestrator/alertOutbox.ts / guardStateStore.ts | 重要告警私表、守卫代号、旧快照迁移和活动时间 |
| src/shared/notifyQueue.ts / orchestratorGuards.ts | 归并和纯判定 |
| src/main/awareness/dispatch.ts / store.ts | 统一匹配、去重、默认订阅 |
| src/main/messages/wake.ts | 空闲提醒、自治准入（防回声时间窗（原 noticeScope.ts）已随邮箱与事件系统解耦整体废除；回声防护单点在 `awareness/dispatch.ts` 的事件面收敛过滤） |
| src/shared/subscriptionPolicy.ts | 用户规则、默认、底线、阈值 |
| src/main/agent/injection-registry.ts | 邮件与读信提醒的注入登记 |

端到端存信、封批重启、故障与迁移回归见 [orchestrator-alert-recovery.mjs](../../test/orchestrator-alert-recovery.mjs)。其余验证见 subscription-policy、orchestrator-default-subscribe、orchestrator-guard-state、facts-subscribe-workspace、events-register 和 mailbox 相关测试。工作流 tap 在策略判定前取得原始事件，供图的事件触发和等待节点匹配。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D01.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：调度 Agent 的多 Agent 感知主通道——相位翻转、停滞守卫、并发空位、合入风险、维度门红灯、工作流进展/待答归并成通知信；wake 唤醒进回合、digest 随下次唤醒顺带、mute 不投递；Worker 订阅继续走邮箱。
- 订阅策略单点决策，归并窗口 25s、最长 45s，持续风险同 key 合并，每批 wake 最多 40 条，顺带最多 20 条。flush 在调度忙或有待答提问卡时保留队列重试，保存失败恢复队列并报告错误。邮箱发有界读信提醒，收件人主动 readMessages 取正文。事件面过滤纯 lifecycle/activity，防止提醒回声。守卫按实际生命周期、相位和活动判定停滞，真实活动解除持久去重。
- 明确不做：共享任务表、任务翻转、任务悬挂守卫、简报注入排空事件已删除；工作区文件变化不广播为全体 Worker 心跳（无法归属具体 Worker）；done 相位/回合结束默认静音；一次 turn_end 不推断任务完成；手工会话相位事实默认仍通知（与编排会话由 phase 事件覆盖不同）。
- 重要告警跨重启恢复至邮箱存信确认。普通观测继续按原策略合并，done 与回合结束可通过用户规则设为 wake。

## 退出所有权

事件泵`stopAdmission()`关闭新事件、tap和调度，`shutdown()`等待已经受理的邮箱投递结束，最后尝试提交待写项并关闭私表连接。迟到投递完成不重挂定时器或通知态势写入器。Git reflog watcher 按物理 Git 目录去重并打开原生监听。启动时尚无 `worktrees` 目录会做一次延迟复查，覆盖原生监听注册期间漏掉的建目录事件。路径解析失败时记录诊断。监听用共享`WatcherLifetime`跟踪原生close，替换或停用后的句柄继续归属owner，`GitReflogWatches.shutdown()`等待其实际关闭。原同步stop/dispose仍可请求暂停，最终应用退出必须等待异步屏障。相关回归为`runtime-observers-shutdown.spec.ts`、`orchestrator-turn-end.mjs`和`workspace-fs-watch-roots.mjs`。
