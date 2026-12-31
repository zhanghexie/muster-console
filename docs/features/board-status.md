# 看板状态与下一步

[全局看板](global-board.md)、左栏、手机网页版和原生端快照对同一份工作会话事实调用 [nextBoardItem](../../src/shared/boardNext.ts)。用户看到的分组、状态和计数按需计算。主进程继续保存原始执行信号、交付版本和决定记录。运行时判断、能力授权、自动化触发仍各走原来的检查，界面摘要不能授权任何决定。

## 展示规则

[跨设备调度](device-dispatch.md)的本机卡片保留原有阶段和验收操作。`BoardPanel` 从 `session.deviceExecution.label` 取出执行设备，`BoardCard` 以设备图标和主机名标明归属，非默认 SSH 端口一并显示。

| 人要找的内容 | 判断和出处 |
| --- | --- |
| 等你处理 | GUI、子代理、终端的有效请求按截止时间和请求时间排序，一个会话只取最紧急的一项，并显示其余项数。授权和回答分别使用 `approval`、`question`。显式等待终端输入、可恢复的写入故障、阻塞路由和未完成退出也有明确入口。有效交验排在阻塞执行的请求之后 |
| 进行中 | 在途执行、排队、启动、等接手、等待输出、前置检查、待核验、待调度处理、补做和合入。只有实际运行用动态执行图标。桌面看板、左栏和手机端统一将 `stored` 显示为「待调度处理」，表示本轮交接已有记录，仍需独立的核验开始信号才能显示「核验中」 |
| 最近结果 | 最近七天的有效回复、调度核验、人工验收或逐仓合入。只有本次人工通过或完整合入回执使用绿色。仅有模型声明、用户手工标记分别显示中性的「已报完成，未核验」「手动标记」 |
| 需核对 | 启动超时无信号、失败的交付回合、未确认或冲突的回执、无法确定的操作、部分合入。概览单列提示行，点开逐项核对。不会因未读、静默或断网推断失败 |
| 其他会话与归档 | 未开始的空会话、主动延后、取消、停止跟踪和过期的未归档结果归其他会话。归档独立可查，近期已验收或已合入的归档成果仍在最近结果出现一次。历史记录缺少依据时不补推成功 |

**判定顺序。** 先核对未过期的真人请求、确实需要恢复的写入故障和终端等待。未决操作及新在途执行覆盖旧成果。完成记录要匹配当前轮次、要求和当时被决定的版本，合入还要核对操作、目标数量、逐仓身份和可用的提交信息。重启为 `needs_you` 生成的接续快照不会把原验收变成故障。前置门运行时显示检查中，红灯仍在进行中。明确报交验但必需条件失败、缺证或尚未交付时显示「需决定如何处理」，只能核对或返工。详见 [Worker 交付](worker-delivery.md)。

**读取边界。** `SessionsService.project` 投影 `boardRequests`、`boardGatePending` 和 `boardVerifyingSince`。它们不作为重启后的活跃证明。队列通过 `boardQueues` 汇总已接收且尚未登记的顶层任务，每工作区只传数量和最早时间。列表渲染不读聊天历史、Git、磁盘或邮箱。GUI 在已有历史写入、恢复或读取末页时记录最近完整回复的 ID 和结束时间（`boardReply`），只看当前输入后的可见成功回复。新输入、失败、取消和清空会撤下该结果。仅 `boardReplyPreview` 有文字不能算作完成。[回复摘要](../../src/shared/boardReplyPreview.ts)从末尾跨文本片段读取最多 2048 个 UTF-16 码元，保留末句最多 240 个码点。分句避开行内代码、强调和链接里的标点，末尾是代码围栏时优先展示最后一行代码。新的用户输入和纯图片回复会截断向前查找的正文预览，即使末页很短也不拿上一页的旧文字描述当前结果。原生端首次读取尚未打开的会话末页时，从主进程重新取一次已补记的状态，标题和下一次列表快照使用同一条回执。手机调度摘要只取本条可见内容。当前问题只展示允许手机处理的简短题面，桌面专属请求不传预览。

**一致性。** [协议摘要](../../packages/mobile-protocol/board.ts)定义状态词、排序、色调和旧端降级。[调度对话](../../src/shared/schedulerBoard.ts)根据活跃提问、忙碌态和最近一条可见消息独立归类。它在手机可见，在桌面不作为工作会话重复计数。桌面、网页共享五秒时钟，侧栏和计数仅在请求、启动宽限或活动信号跨过有效期时刷新。

---

## 1. 运行与交付信号

`phase` 的三个值继续与旧客户端兼容。它表达上报或手动操作，直接影响旧运行态和通知触发。看板再结合交付和请求判断谁需要行动。

| 通道 | 字段 | 谁写 | 作用 |
|------|------|------|------|
| 运行阶段 | `SessionMeta.phase`（`value` + `source: model\|llm\|user` + `ts`） | 模型、宿主读屏或用户 | `idle`、`needs_you`、`done` 分别表达空闲、要求关注和声明完成 |
| 进度 | `liveStatus.label`、`summary`、`kind` | `sessions.setStatus` 或 CLI HTTP，标签最多 10 个 Unicode 码点 | 为进度摘要与详情提供补充，不能替换当前状态 |
| 通知 / 桌面气泡 | `ui.notify` | Worker / 调度 | 通知历史 + 桌面气泡 |
| hook activity | `SessionMeta.activity` | hooks 脚本 / GUI 宿主 | 第一档：`active` / `idle` / `waiting_input` / `blocked` |

模型上报的**工具面只有一个**：`sessions.setStatus`（GUI Worker 进程内 / 调度经 Catalog），`phase` 与 `note` 至少传一个——一次调用可更新原始阶段和进度；省略 `note` 时宿主按 `phase` 补默认胶囊（needs_you→等验收/waiting、done→已完成/done），粘性规则拦下 phase 写入时不补默认（不冲掉用户语境）。CLI Worker 的 HTTP 上报同样要求`phase` / `label`（或别名 `note`）至少其一。`liveStatus.kind` **退出推导**（旧 `{kind:"done"}` 兼容期仍折成 `phase=done`；HOST 新文案不再教 `kind`）。`summary`（可选长说明）仅 HTTP body 可带——合并时工具面有意不带此参数（取舍记录：`note` 已承担 Worker 侧说明职责，host 内部写入路径不受影响）。

**调度自身的状态通道**（v2.5）：调度落盘会话不是 `SessionMeta`，没有 `statusToken`。`sessions.setStatus` 在调用链是调度、且未传 `sessionId` / `externalSessionId` / `statusToken` 时，解析为合成 id `orchestrator:<workspaceId>`，写入独立的 `scheduler-status.json`（按工作区）。显式传 Worker `sessionId` 仍改该 Worker（调度代报 Worker 的老路径不变）。防呆：

- **不建 SessionMeta，不进入全局看板**，不走 `setPhase` / 脏树回注 / `afterNeedsYouReported`；后台 `scheduler-status.json` 仍供调度决策、唤醒和审批读取；
- 左下角工作区列表**不再显示调度状态胶囊**。调度实际 assistant 回复由 [调度回复气泡](scheduler-panel-entry.md) 订阅：未读且面板未打开时把对应工作区的「对话」按钮改为需要用户的黄色，悬浮才显示正文卡；折叠时按钮随隐藏行隐藏；黄点数字 **只计 Worker**；
- 调度对话入口不再进入全局看板，左栏工作区栈和调度对话面板仍保留。
- 调度自身切到 `needs_you` **不弹系统桌面通知**（`decideNotify` reason=`scheduler`）；Worker 的 needs_you 通知照旧；
- 合成 id 即使被模型写进 `sessionId` 也走调度通道，避免误造 Worker 卡片。

内置 CLI 走同一管道：spawn 已注入 `MUSTER_STATUS_URL`；Worker 按首条简报中的方式上报。没有 hook 合法，退化为模型上报 → LLM 读屏。

**验收入口**见[全局看板](global-board.md#人工验收与交付版本)。审核走 `sessions.review`，仅收尾走 `sessions.markProcessed`。GUI 输入框中的模型建议只用于编辑回复，详见 [suggestion-capsules.md](suggestion-capsules.md)。

**交验前置门**（R-14，详见 [dimension-gates.md](dimension-gates.md)）：编排会话报 needs_you 时宿主先跑机械维度门（i18n/动画），**红灯的会话不进「等你处理」列**（卡片留工作列带徽标，`sessions.review` passed 同步硬阻断）；逃生门=看板右键「强制验收（跳过维度门）」+ 验收账本 `dimension-gate-override` 留痕。手工会话不进门，人验即终局。

---

## 2. 底层运行态的推导优先级

`deriveBoardStatus` / `boardStatusOfSession` 用于运行控制、通知触发和展示推导的输入。

```text
未恢复 dormant → 保留 phase=done/needs_you，否则 idle
  → 进程 exited → done（已有完成标记）或 error
  → hook blocked / waiting_input（粘性等待）
  → phase=done
  → scheduled
  → GUI 在途回合 / 未结束 shell / 新鲜 active（<30s）→ working
  → phase=needs_you → waiting
  → phase=idle
  → lifecycle working / quiet / blocked
  → starting 超 90s 且无 firstSignalAt → no_signal
  → 默认 idle
```

要点：

- `phase=done` 可盖过退出和普通工具 hook。上报完成的 HTTP 请求本身也可能触发 shell 信号。hook 的 idle 不清完成声明，新的用户回合和明确的新任务会清掉旧阶段及搁置标记。
- 进程退出、用户手动标记、真实在途执行和请求在展示层各有独立含义。普通未完成退出提示恢复，已交付的待核验版本继续按证据判断，已归档项不会产生待答请求。
- **用户手动标记（source=user）最高权威**：普通模型/LLM 状态信号不能覆盖用户完成标记。用户可右键取消；实际新回合会撤销完成标记并保留验收账本。
- 输出启发式保留：750ms 内恢复输出进入 working；无执行事实且 working 静默满 30s 降为 quiet。明确 idle/stop 才判空闲。GUI 宿主回合与 `shell-start/end` 在途工具不按 5 分钟过期；无 id 的旧 shell hook 使用配对计数，Stop 清空执行事实。重启清执行事实，并用 runtimeStartedAt 重新计算无信号宽限。
- 用户开启新回合时清掉所有旧 `done`，以及非 `user` 来源的旧 `idle` / `needs_you`。手动设置的 `needs_you` 会在执行中临时让位给实际工作，结束后恢复为「待验收」，由人工解除或处理。新回复本身不能代替这次决定。人工输入提前解除模型的 `needs_you` 时一并清理旧胶囊和验收延后标记。GUI 宿主收信提醒只更新时间和执行状态，保留看板阶段和胶囊。activity、phase、lifecycle 一次性发布，连续同 lifecycle 的信号也广播。

---

GUI 会话的事实日志写入故障优先显示为「等你处理」中的恢复项，卡片显示存储原因与处理建议。有写入故障的会话暂停待验收。故障解除后按原状态信号重新推导运行、审批和验收状态。详见 [GUI 事件写入故障](runtime-status.md#gui-会话事件写入故障)。

## 3. 模型上报（第二档）

GUI、CLI、默认调度提示和 `sessions.setStatus` 工具说明共用同一句话。

> 能继续就继续。必须用户行动时，报「需要你」并说清等什么。明确任务已交付并核验、用户无需再操作时，报「完成」。普通对话自然结束即可。

普通对话结束时，GUI 的回合结束事件和 CLI 的 Stop 或原生回合信号让宿主将活动判为空闲，并清除该回合的临时进度文字。同一回合显式上报的 `needs_you` 或 `done` 及其文字会保留。没有可靠结束信号的终端只凭静默显示「等待输出」。

HTTP 上报示例

```json
{"phase":"needs_you"}
{"phase":"done"}
{"label":"等 API key"}
```

- 工具和 HTTP 都只接受模型主动上报 `needs_you` 和 `done`。`phase=idle` 会报错，已保存的旧 `idle` 仍可读取。宿主 hook 继续使用 `activity=idle`。
- 只带 `label`（或别名 `note`）时只更新进度。
- 模型文案去除首尾空白后按Unicode码点计数，最多10个；工具schema标明maxLength=10，工具和HTTP入口共用normalizeModelStatusLabel，超长明确报错且不写phase、不消耗通知预算，不静默截断。emoji不按UTF-16拆成两个字符；组合字符按码点分别计数。
- 不再生成或消费statusVocabulary：sessions.create参数、工作区默认配置和任务简报均无建议词表；旧工作区JSON中的遗留字段不读取，也不为此改写用户文件。省略note时仍按phase补宿主默认胶囊，hooks只报activity，生命周期推导不变。
- 旧 body `{kind:"done"}` 兼容折成 `phase=done`。
- `activity` 留给 **hooks 脚本**；模型协议不再提这四个词。
- Catalog：`sessions.setStatus` 是模型上报唯一入口（`phase`+`note` 至少一项，见 §1）；内置脚本更新仍要求 `allocate`+`resolveLaunch`，可选 hook 必须用 `_helpers.mjs` 的 `agentHookCommand`，只报 `activity+event`。

例如，用户要求先审批再合入时，隔离分支准备好后报 `needs_you`。

---

## 4. Hook（第一档）

不学 AO 把 Cursor `beforeShellExecution` 映射成需要你。

- **Claude**（已有）：Submit→active，Stop→idle，PermissionRequest→needs_you（内部仍写 `activity`）。
- **Cursor**：`sessionStart` / `beforeSubmitPrompt` / `preToolUse` / shell 前后 → active；`stop` 继续装着但不指望。`builtinScriptVersion` 10。
- **OpenCode**：不支持外部 hooks；改由 runtime 脚本（宿主进程内）轮询其原生 session server 的 `/session/status` 权威回合状态，经 `MUSTER_STATUS_URL` 上报 `activity`（event=`opencode-turn`，与 hook 同通道同纪律）。首帧上报基线、翻转必报、busy 持续每 20s 心跳；新回合开始（active）与 user-prompt-submit 同语义地清掉旧 `done`。这消除了 pty 启发式把 TUI 重绘字节（底部状态动画、resize 全量重绘）当工作的误判——结构化 idle 高于输出字节，重绘不再能把空闲会话打回「工作中」。纯决策画在 `opencode.mjs` 导出（`openCodeSessionBusy` / `nextMonitorReport`），回归见 `test/opencode-status-monitor.mjs`。
- **Codex**：官方 app-server WS 的 `turn/started` / `turn/completed` 通知和绑定 thread 的 `thread/read` 快照共同提供权威 activity；宿主通过当次启动租约的 `onActivity` 直接接收，不依赖 Worker MCP 或 HTTP 状态上报。每 3 秒校准可补漏通知，仅认可匹配 thread 的 `active` / `idle`，较旧的异步快照不能覆盖新通知；active 每 20 秒心跳不清交付 phase，也不覆盖审批等待。回合开始 event=`codex-turn` 与 user-prompt-submit 同语义清旧 `done`；回合结束不代替模型交付。旧宿主未订阅时保留原 HTTP 回退。没有认证 remote 的旧 CLI 没有这条权威通道，静默只能是 quiet。回归见 `test/codex-status-fallback.mjs`、`test/cli-workspace-context.mjs` 和真实 Codex 夹具。
- Hook 脚本 POST `activity+event`，可带 `toolUseId` 用于配对 shell 执行，**不写 phase、不写 label**。

---

## 5. 无头 LLM 读屏（第三档，绝望兜底）

不跑 Worker CLI、不进调度对话。主进程用现有 OpenAI 兼容配置（`openaiClient.ts` / `config.openai`）做一次非流式短补全：输入终端尾部纯文本（截 ~12k），输出只能是 `idle|needs_you|done|unknown`。`unknown` 丢弃。

**何时才调**（`shouldScreenClassify`，全部满足）：

1. 会话仍在跑、未 exited。
2. **前两路失效**：超过宽限（90s）没有任何 hook activity，且没有 `source=model` 的 `done|needs_you`；或 hook/model 信号已过期（普通信号 5min，泛化 active 与生命周期/看板共用 30s）。已收到明确的 idle 信号时直接使用宿主判定，直到新活动到来。有在途执行事实、新鲜 hook active 或 model `done|needs_you` 则不准调。未恢复 PTY 不启动、不读屏。
3. **内容变了**：pty 尾部文本 hash ≠ 上次评估 hash；不变直接跳过。
4. **节流**：每会话最少间隔 45s、全局同时只 1 个 in-flight；失败冷却加倍且**不写 lastHash**（冷却后可对同一屏重试）。无 API key / baseUrl，或没有可用的文本模型（空串 / `default` / `undefined` 等占位名）则整档停用、不出网。输出上限 8 tokens 的字段按端点选：官方 `max_completion_tokens`、兼容端点 `max_tokens`；兼容端点若以 `unsupported_parameter`(`max_tokens`) 拒收，则切一次 `max_completion_tokens` 重试（只切一次，401 与超时不被掩盖）。

请求开始即节流；结果返回后重验会话对象、分类代次、activity/phase 引用、最近输出时刻和当前屏幕 hash。新输入、信号变化、重启、退出、移除、换屏会丢弃旧结果；旧失败也不污染新代次冷却。

500ms 轮询**没有 TOML 热路径**（`pollOutputLifecycle` 不再 `evaluateManifest`）。`cursor.toml` 等文件先留着不删，避免误以为还在扫屏；blocked 改由 Claude hook 或模型 `needs_you` 或 LLM 兜底。

---

## 6. 关键文件

| 文件 | 职责 |
|------|------|
| `src/shared/boardStatus.ts` | 底层活动、退出、阶段与信号置信度 |
| `src/shared/boardNext.ts`、`packages/mobile-protocol/board.ts` | 工作会话的分组、状态、排序和安全摘要 |
| `src/shared/schedulerBoard.ts` | 手机版调度对话的请求与回复判断 |
| `src/shared/screenClassify.ts` | LLM 门控纯函数（hash / 宽限 / 失效） |
| `src/main/sessions.ts` | `applyActivitySignal` / `setPhase` / `setLiveStatus` / `clearDonePhase` / `markProcessed` / `recordAcceptance` / `integrateWorktree`（成功后 phase=done、延迟归档） / 廉价轮询 + LLM |
| `src/shared/boardReview.ts` | 验收动作资格、探出条过滤、打回简报和验收日志截断 |
| `src/main/capabilities/hosts/sessions.ts`、`src/main/tasks/deliveryDecisions.ts` | 审核、验收、合入、返工及停止跟踪 |
| `src/shared/confirmDialog.ts` | 危险确认门摘要：`sessions.review` 按本次 decision 写清动作/后果/按钮，查会话快照展示隔离树与备注 |
| `src/main/sessions/screenClassifyLlm.ts` | 非流式 chat/completions |
| `src/main/protocol/statusBody.ts` | `phase` / `label`（别名 `note`）/ `activity`；`kind=done` 兼容 |
| `src/main/protocol/shellApi.ts` | `POST /v1/s/<token>/status` |
| `src/shared/setStatus.ts` | `sessions.setStatus` 纯决策核（校验/默认胶囊/粘性不覆盖），单测 `test/set-status-plan.mjs` |
| `src/shared/schedulerStatus.ts` | 调度通道解析 + 黄点只计 Worker，单测 `test/scheduler-status.mjs` / `test/unit/workspace-needs-bubble.spec.tsx` |
| `src/main/schedulerStatusStore.ts` | 调度状态落盘 `scheduler-status.json` + `scheduler:status` 广播 |
| `src/shared/notifyDecision.ts` | 推送决策纯函数：翻转/45s 账本/免打扰/权限（needs_you 不可关），单测 `test/notify-decision.mjs` |
| `src/main/notify/bus.ts` | 通知总线：setPhase/applyActivitySignal 上报翻转 → 决策 → 桌面 toast + 订阅者（T1.2/T1.3），自测 `test/notify-bus.mjs` |
| `src/main/capabilities/catalog/sessionsOps.ts` + `catalog/runtimesTerminalChat.ts` + `catalog/api.ts` | `sessions.setStatus`、runtime 脚本合同、Worker 白名单（2026-09-26 catalog 按工具组拆分，`catalog.ts` 为再导出垫片） |
| `src/shared/workerBrief.ts` | CLI 首条简报和状态上报说明 |
| `src/main/runtime/builtins/scripts/cursor-cli.mjs` 等 | allocate 时装 hooks（claude-code/.claude/settings.local.json、cursor-cli/.cursor/hooks.json、codex/.codex/hooks.json、gemini/.gemini/settings.json 的 BeforeAgent/AfterAgent；Gemini 恢复旧会话也补装；OpenCode 无 hooks，改由脚本内 monitor 轮询 /session/status 上报，见 §4）；`_agent-hook.mjs` 上报 |

左栏读取后仍保留正在执行、等待核验、需要答复或有异常的状态。结果、空闲等已读项仅收起胶囊，悬停可以查看。通知总线用原始翻转做去重，用当前展示状态生成推送，见 [通知系统](notification-system.md)。

## 7. 等你处理与验收资格

`boardReview.ts` 分开判断验收资格与探出提醒。问题和授权优先，等待用户操作也可能只是终端提示。主进程收到 `passed`、`rejected` 或批量归档时重新校验。缺少必需依据不能用跳过维度门放行。已读只影响未读数，搁置才会移出当前待验收。

## 8. 已知边界

- Cursor CLI 的 `stop` 在 print 模式不一定开火；收到原生回合结束信号时判为空闲，缺少信号时仍有读屏兜底。仅静默输出只能确认 quiet。
- codex（T5.3）有 hook 信任门：写入 `.codex/hooks.json` ≠ 生效，需用户在 codex TUI `/hooks` 里 trust 一次（且项目 `.codex/` 层需被 trust）；支持认证 remote 的 Codex 另有上述私有 app-server 权威状态通道，兼容旧启动仍依赖 hook、模型上报或 LLM 读屏。codex/gemini 均不接受外部指定 session id（allocate 返回 `codex-pending-`/`gemini-pending-` 占位），宿主 relaunch 降级新会话，真实 UUID 存在时（`canResume` 探测 `$CODEX_HOME/sessions` rollout / `~/.gemini/tmp/*/chats`）才走 `codex resume <id>` / `gemini --resume <id>`。
- hooks 是 best-effort：宿主未起/端口变化直接放行，不影响 agent 本体。
- 不再接 TOML 扫屏。
- `error` 表示未闭环退出，胶囊 kind 仍不驱动列。
- `sessions.setStatus` 的 phase 被 user 粘性拦下时只写显式 note、不补默认胶囊——用户手标语境优先于模型文案。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D04-D05.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 本节保留执行信号的设计依据。当前会话展示还依赖请求、交付、操作和结果记录，规则见本文开头。
- 为什么这样设计：phase 三值定死+胶囊自由文案（≤10 字码点计数，超长明确报错不静默截断）分离——列的严肃性与表达力分开；粘性规则全部来自真实噪声教训（Cursor preToolUse/shell 会打回 done、Claude Stop 会把已完成打回空闲→「done 只属于模型/LLM 兜底且盖过 hook active」；用户手标 source=user 最高权威）；LLM 读屏五重门控（仍在跑/前两档失效/内容变了/45s 节流+全局单飞/结果返回后重验代次）防扫描风暴；调度走 `orchestrator:<workspaceId>` 合成 id 独立通道不建 SessionMeta（防模型编造造卡、防呆已核）；无 hook 合法（无 hook 时退化为模型上报→读屏）。
- 明确不做：不学 AO 把 shell 执行映射 needs_you；无 TOML 热路径扫屏（cursor.toml 留着不删防误读，blocked 改由 hook/模型/LLM 兜底）；仅静默输出只显 quiet 不推断空闲；codex hooks 信任门是引擎侧行为宿主不代劳；hooks best-effort（宿主未起/端口变化直接放行）；调度 needs_you 不弹系统桌面通知（decideNotify reason=scheduler，Worker 照旧）。
- 歧义点：LLM 读屏第三档是长期保留还是过渡方案：A=长期保留（hooks 永远是 best-effort——codex 信任门、Cursor stop print 模式不开火、部分内置 CLI 无 hook，兜底有真实需求；review 把门控失效当缺陷、把兜底存在当正常路径）／B=过渡方案（hooks 覆盖改善后退役，review 关注收敛节奏）。推荐 A。
