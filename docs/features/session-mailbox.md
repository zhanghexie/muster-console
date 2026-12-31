# 会话邮箱与宿主唤醒

普通会话、子代理、专家朋友和调度共享宿主邮箱。调度使用专家的会话 ID 寄信，专家通过 `scheduler` 地址回信。通信只依赖会话身份、寄信和主动收信，不要求共享任务表、子任务结果状态机或 harness 专用协作协议。会话互感由 `sessions.observe` 提供。 [会话目录](scheduler-observe.md) · [专家朋友](expert-friends.md)

人工发送或从交互部件发送时，已识别的宿主邮箱错误按界面语言展示；损坏索引、外部错误与路径细节保留，账本和模型工具的原始诊断不改写。

GUI 的宿主收信提醒开启执行回合，并保留当前看板 `phase` 及对应状态胶囊。模型可正常更新交付状态，新的用户输入仍沿用看板重置规则。

调度应用与订阅事实使用宿主事件通道：复用此处的持久队列、去重和空闲准入，按 hostNotification 元数据区分普通信件；实际材料直接写入 Pi 隐藏 custom message，计数留在后台记录。digest 顺带下一实际回合，事件进入上下文后才记消费。普通 `host.mail.read` 不再返回这类事件，历史信纸也不自动展开；跨 harness 普通信件及 Worker 事件仍保留原邮箱行为。事件信正文损坏时按失效退役（标读+日志），应用通知服务缺失时跳过该信留待后续重试，两者均不阻断同批投递。实现和信息预算见 [AI 应用通知](agent-apps.md#ai-上下文与人的活动提示)。

[跨设备调度](device-dispatch.md)的任务邮箱属于调度端。执行端无法使用自己的邮箱读取调度端的信件，因此 `wake.ts` 对带 `deviceExecution` 的收件人逐封传送直接寄给该任务的本地正文和主题，包括本轮返工指令。接收端没有调度端的邮箱查询权限。发出时复核任务与交付轮次，只在执行端原生输入得到确认后更新已读。助手占位、等待和投递未知均不作为已读证据。超过 120000 字符的正文、宿主通知、订阅事件和非本地授权信件不会转发。

## 交互合同

| 动作 | 实际含义 |
|---|---|
| `host.mail.send({to,text,subject?,kind?,replyTo?,idempotencyKey?,interrupt?})` | 正文先完整持久保存，返回 `receipt=stored`、`messageId`、`mailboxWorkspaceId`、`read`；保存不等于已读或已处理 |
| `host.mail.read()` | 默认批量返回未读正文，预算外的邮件保留未读。`hasMore` 标记当前是否还有下一页。`nextCursor` 记录续收位置 |
| `host.mail.read({includeBody:false})` | 只预览摘要、不标读，保留筛选与 offset |
| `host.mail.read({messageId,bodyOffset?,length?})` | 分页打开正文，跟随 nextOffset；只有收件 AI 打开才写 read/readAt，任一页打开即已读，不代表全文读完 |
| `host.mail.read({includeBody:true,unreadOnly:true,limit?,maxChars?})` | 主动一次取得若干封未读正文页；只有实际返回的正文页标读，预算以外的信件保持未读 |
| `host.mail.read({includeBody:true,cursor?})` | 立即从保存的位置读取邮件。`hasMore` 为 `true` 时继续使用 `nextCursor`。等待邮件、事件或会话状态使用 `host.waitFor` |
| `host.mail.read({box:"sent"})` | 列寄件记录和收件 AI 的 read/readAt；寄件人读自己寄出的正文不改变回执 |
| 界面读信 | 会话信纸按账本引用读取完整正文，包括会话里的跨工作区寄件，不代替收件 AI 标读；调度工具调用只看自身邮箱 |

### 远程调度的任务信

版本化 Worker 的任务往来与合成通知由宿主写入 `meta.deliveryScope`。桌面任务记录本地标记，远程任务记录[消息渠道](multi-channel-messaging.md)或 [Muster 手机 App](muster-mobile-app.md) 的配对摘要。该字段仅用于宿主过滤，单封正文、列表、批量页都不返回它。

`messages/read.ts` 沿用原有收件人和发件人权限。远程调度回合还须匹配真实工具调用的工作区、仍有效的配对身份和该信的来源。无来源、其他会话或已撤销配对的信不会出现在结果、数量、续收位置或已读回执中。列表、按 ID 打开、发件箱和批量续收使用同一规则。`messages/receive.ts` 的远程游标使用按配对和调度分支区分的身份，序号只在可见邮件中计算，异步写回执后再次检查授权。桌面和宿主继续按原权限查看，界面查看仍不代读。

普通邮件只在调度空闲时通过宿主提醒查收，不会把正文插入远程前台回合。任务信的读取不会自动向联系人转发。相关回归见 `test/mailbox-receive.mjs`、`test/mailbox-scheduler.mjs`。

### GUI 旧版首封任务

新版 GUI 委派通过[聊天发送首条任务](worker-inject.md)。此前保存的 `initial-assignment` 首信保留原正文、来源和回执，仍可继续投递或主动读取。

收到首信后，空闲 Worker 启动一次宿主回合。也可以由同时到达的第一条真实用户输入携带首信。发给引擎之前，宿主原子预留本次输入并附上来源、邮件 ID 和最多 3600 个 JSON 编码字符的任务正文。长信附 `host.mail.read({messageId,mailboxWorkspaceId,bodyOffset})`，后续使用 `nextOffset`。短任务的正文随第一次实际输入抵达。

引擎回执确认后写入 `initialAssignment.state=delivered`、`deliveredAt`、`turnMessageId` 与 `bodyEnd`。宿主受理、原生回执和主动打开正文分别记账。只有收件 AI 调用读信打开正文页时，`read/readAt` 才变化。投递与已读均不表示完成任务。

明确尚未提交的失败释放本次预留，可由宿主故障切换或显式重试。预留已写入但结果不明确时，邮件显示 `unconfirmed` 并保留正文供核查，重启也不自动重送。普通来信和打断仍使用原有提醒及主动读取。

接续同一逻辑 Worker 时，首信和用户补充信仍在原邮箱。更早的聊天与工具记录走 Worker 自己的只读 `host.workers.context` 分页，见 [Worker 创建与任务投递](worker-inject.md)。

Worker 邮件的回合约定：多里程碑任务持续做到全部完成或遇到需要用户决策的阻塞；中途进度使用 `notice`，发出后继续工作，不等回复或结束回合。`ask` 表示需要回信，可以结束回合等待；`handoff` 只用于全部任务完成后的最终交付，之后等待验收。类型是模型协作约定，邮件持久化和唤醒机制本身不强制这些回合行为。

普通派活的交付回执绑定任务、轮次、要求引用和实际执行回合。晚到的旧信留在历史中，`MailboxWakes.currentDeliveryMail` 在唤醒前排除已被替代和已经核验的自动回执。升级前没有执行标识的宿主通知还要核对原任务、轮次及实际回复，不能据此重新唤醒旧任务。幂等写入、旧键兼容和补记规则见 [Worker 交付](worker-delivery.md)。看板中的「待调度处理」表示交接已有回执，读信和显式开始核验分别记账。卡片不提供信件正文入口。

预览默认列表 12 条、最多 50 条，总预览输出约 6000 字符预算；正文默认每页 4000、最多 5000 的 JSON 编码字符预算。完整正文上限 262144 字符，超限明确拒收，不静默截断。支持跨工作区寄信，目标工作区保存；双方按可信宿主身份可查询相关信件，其他会话私信不可见。`scheduler` 规范为当前工作区的 `orchestrator:<workspaceId>`。

### 打断与事件通知

message 的 to 支持直接会话、scheduler 和 parent（由可信父关系解析）。调度可对任意会话管理器中的可用会话使用 interrupt=true（调度的虚拟邮箱不是普通会话目标），其他会话仅可对自己的直接子会话使用；先存信，再向当前接入表达打断类投递意图。SDK/GUI、CLI/TUI 和运行时注册接入并存，具体机制由接入实现，公共层不按供应商分流。

- 原生路径：接入收到轻量读信提醒和稳定标识，自行插话或投递。Codex TUI 向同一 app-server 的活动 turn 发 turn/steer；Claude SDK 的原生输入队列逐 result 收口，优先消息先请求 Query.interrupt、等 result 后才送入下一轮。Cursor GUI 使用通用 ACP 路径，不支持原生 steer。通用 worker 转发可选 receiveMessage，并兼容已声明的原生 redirect。受理写 interruption=accepted 和 deliveryMethod，不伪造当前工具已停止。
- 只有明确 unsupported（保证没有提交输入）才进入兜底：GUI await abort 后重验 busy，PTY 按当前进程绑定的 interruptInput（缺省 Ctrl+C，Claude 为 Esc）请求中止后等待实际 idle/退出，再提醒读信。普通 deferred 不是改走停止的许可。并发兜底信件仍共用一次停止，每封记录 requested/stopped；已 stopped 的幂等重试不再中断新回合。
- 原生请求开始前写 delivering；失败/超时/无效回执后保留不确定阶段，不重复插话、不切键盘。确定 deferred 恢复 pending，后续状态变化或有界重试可再尝试原生路径。原生成功记录提醒时间、不标读，同一信重试不再唤醒。受管兜底停止及 `sessions.interrupt` 在停止前记录中断快照。包含 stopped 信件的读信提醒附带状态与一行可选的 GUI 进度，完整任务和工具记录按需查原会话历史。[中断快照与带上下文续作](session-model.md#7-中断快照与带上下文续作r12)

内置变化和获准自定义事件共用 events.subscribe/unsubscribe，命中后通过 message 保存通知信；旧事实查询同一收件人多订阅合一封，新持久事件按订阅和事件分别幂等存信。失败不推进订阅位点。调度的持久订阅事件使用独立策略类别和合并窗口，digest 随后续实际通知捎带；Worker 走邮箱。邮件保存/已读不向订阅事件系统发布新事件；独立 Kernel 语义日志中的存信事实不触发订阅回声；session.activity/session.lifecycle 已不向订阅方投递，业务 phase/Git 继续发布。

### 主动收信与恢复

批量模式以稳定收件位置向前读，摘要列表仍按时间倒序与 offset 分页。默认批量返回未读正文；`includeBody=false` 只预览。`limit` 默认12、最多50；`maxChars` 为整个结果的 JSON 字符预算，默认8000、最多10000，含邮件头、正文和游标；单封批量页另受 `length`（默认/最多5000）限制。先规划完整响应再写回执，预算太小明确报错；只读摘要不标读。长信只在批次尾部留一个未完正文页，位置放进 nextCursor，续收不会因它已标读而跳到后面的信。

```js
// 第一次可只领未读；需要从头可指定 cursor: "start"。
const batch = await host.mail.read({
  includeBody: true, unreadOnly: true, limit: 8, maxChars: 8000
});
// 处理本批 messages 后保存 batch.nextCursor，供以后继续接收。
if (batch.hasMore) {
  const nextBatch = await host.mail.read({ includeBody: true, cursor: batch.nextCursor });
  // 处理 nextBatch.messages，继续检查 hasMore。
}
// 等回信时先武装一次续接，再继续其他工作。
host.waitFor({ condition: { kind: 'mail', from: childId }, note: '收到回信后核对结果' });
```

- `hasMore` 根据本次查询的快照判断剩余邮件与当前信件的正文续页。首次部分读取会将本工作区的安全位置推进到该信之前，续读不会回到此前跳过的已读信。越界正文位置不写已读。长信即使已写入已读回执，正文有剩余时仍返回 `hasMore: true`。最后一页和空页都返回 `hasMore: false`，并提供可保存的 `nextCursor`。脚本应设读取次数上限，收到 `reason: "empty"` 或游标未前进时也停止。等待新信使用 `host.waitFor`。
- 游标绑定可信邮箱、box 和 mailboxWorkspaceId，带每个存储工作区的单调 sequence、可选正文偏移和 since。重启后无需会话内存即可续收；新邮件、已读变化或系统时钟倒退不会挤动已有位置。多个工作区按队首时间合并，始终保持各自 sequence 前缀，不因时间回退漏信。
- `cursor` 可重放已读正文，`nextCursor` 记录下一次读取的起点。指定游标后不再按 unreadOnly 过滤，避免已写回执但响应丢失的信无法重取；首次无游标才按 unreadOnly 筛选。`since` 只在首次设置，游标续收沿用；批量模式不用 offset。cursor=start 的请求可重试，首次无游标响应丢失时也可从 start 或单封 ID 恢复。
- 计数有各自时点：读信提醒是该次通知批次的新信数，不是持续变化的总未读数；正文结果 `unread` 已扣除本次打开的未读信。预览列表 `total`/`unread` 则统计筛选后的结果；默认 inbox 只看未读。28 封未读打开 8 封后返回 20，再打开 3 封返回 17；游标取到此前已读的信时，未读数不下降。机械态势的 `scheduler unread mail` 只数调度普通来信，收信/已读落盘后合并刷新，旧上下文里的快照不是实时计数。
- 取消或断线与宿主感知取消之间存在网络竞争，已完成的读取/回执不回滚，原游标仍能重放。已读不证明模型已接收或处理，只有调用方接受并保存 nextCursor 才推进自己的接收进度。
- `phase` 是独立的看板状态，`busy` 和 `lifecycle` 描述运行状态；同一快照出现 `phase=idle` 与 `busy=true` 表示仍在执行，不是冲突。`busy=null` 表示无法确定，不能当成已停止；即便运行结束也不能据此判定任务成功或邮件已交付。
- `waitMs` 和 `watchSessionIds` 已删除，旧参数直接报错；等待改用 [host.waitFor](resume-wait.md)，会话结果仍由 `host.sessions.observe` 读取。

父收件人通过 host.mail.send({to:"parent"}) 由宿主推导；向调度提问用 to="scheduler"、kind="ask"，答复用 kind="answer"、replyTo=原信 ID，并寄给提问方。askScheduler/reportParent/reply 的工具定义、handler 和闲置 reply IPC 已删除。requestIntegrate 仍承担 worktree 安全门和合入通知，通知复用同一邮箱；问答关联不成为通信准入门槛，已读和任务完成各自独立。

### 前台收发信展示

GUI 会话里的宿主收信提醒独立于来信。提醒抬头显示[宿主图标头像](chat-message-avatar.md)和「收信提醒」，展开时只展示已有的提醒原文，不读取信件正文，不触发信封动画，也不改变已读状态。提醒与信件均通过 `ChatDisclosure.tsx` 逐条展开，互不影响。见[聊天转写](chat-transcript.md)。

调度调用 `host.mail.read` 时，正文随工具结果进入模型上下文，不另写一条用户消息。后台回合的读信记录随工具活动折叠，展开活动后再点来信抬头可查看主题和正文。已读回执按工具实际返回的正文页记账，前台展开或收起卡片不改变已读状态。

收发信共用 `ReadMailCards.tsx`，按原会话顺序逐封显示。来信行显示寄件人头像、名称和「来信」，发信行显示信封、「已发给」和收件人。寄件人 `sessionId` 为 `host` 时，来信行复用 16px 宿主图标，默认寄件人名随语言显示「宿主」或「Host」。同名代理仍使用自己的头像和名字。初次显示或重载历史时只挂载抬头，隐藏主题、正文和节选。长名字单行省略，保留方向和开合箭头。身份和收发标识随界面语言切换。寄件人带有角色 ID 且名称以对应的「角色名 · 」开头时，只翻译该前缀。单独的姓名、任务名、用户主题和正文保留原文。

点击抬头或按 Enter、空格，通过 `AnimatedDetails` 原位开合当前信件。可以同时展开多封，选取正文不触发收起。焦点在信件内按 Esc 回到抬头，专家对话会先收起这封信。主题和只读 Markdown 在同一张信纸里，正文较长时信纸内部滚动，上下渐隐提示还有内容。quiet 样式排除 `[data-mail-letter]` 内的信纸，保留背景、内边距和 `--radius-chat-card` 圆角。交互对照见[逐封展开原型](../prototypes/mail-disclosure/README.md)。

GUI Worker 读到正文后，聊天左侧出现来信行，工具折叠后仍可见。宿主在可信 Worker 工具调用开始时绑定当前会话和助手消息，读取成功后将正文页作为仅展示记录写入该消息；已取消的请求不附加。摘要、失败读取和提醒不生成来信行。同一条助手消息内，同一封信的分页结果合并为一行。历史回放兼容成功的 `sessions.readMessages` 工具结果，Codex 的 `mcp_tool_call` 从工具输入识别工具名，并在文本为空时保留结构化结果。发送时保存的身份快照用于来信头像与名称。入口是 `capabilities/hosts/mailbox.ts`、`mailReadPresentation.ts`、`ReadMailCards.tsx` 与 `ChatMessageView.tsx`。终端原生 TUI 暂不使用这条 GUI 展示记录。

Worker 的界面用信封展示收发。调度只在前台寄信时展示信封，Worker 来信和后台寄信留在后台，原 `SchedulerAsksBanner` 与 `messages:openAsks` 查询已移除。邮件的 ask 类型不产生待答卡片、回复输入框、看板风险或验收/归档阻拦；真实的人类审批和结构化提问仍沿用各自入口。

`MailEnvelopeViewport` 只展示信封和「发件人 → 收件人」。同批信封叠放，最上层汇总可见信封中的通信双方。封面不显示主题、正文、节选或页脚。动画不拦截输入，从聊天记录点开信件后，`envelope/mailExpansion.ts` 通知同方向、同邮箱、同信件 ID 和寄件人的视图收起已存信提示。待寄写入与另一侧分屏不受影响。

- 可见且允许动效的寄件视图通过 `messages:departure` 展示待寄信封。单封停留 1 秒，连续寄信按末封延长，最多再等 0.5 秒。最多叠四个信封，批次数量和实际邮件继续累计。到达上飞轨道起点时，`mailPresentation:depart` 释放真实存信。账本提交成功后信封继续上飞，失败时收起动画。幂等重试复用原存信操作。
- 正文和索引提交成功的新信发布 `messages:activity`。收件侧从此事件起先合并 0.5 秒，再反向飞入、开盖，信封停留约 2.2 秒。飞行和封盖沿用[原型说明](../prototypes/envelope-send/README.md)的统一时钟及 `.9` 速度。减少动态效果时只展示已存信件的静态信封。
- 窗口后台、寄件视图不可见、动效已减弱为静态或视图正忙时，邮件直接存信。切会话、窗口失焦/隐藏/最小化、关闭面板和渲染进程失效会立即释放已接受的待寄信并取消展示。渲染迟迟未回应时，宿主在 2.5 秒内放行，后台动画事件不回放。待寄预览在内存中，只有落盘成功后工具才返回 `stored`。收件侧占用期间最多合并一个待播批次。页面最终退出时，主进程在导航或关闭流程中释放视图，渲染层从非缓存 `pagehide` 开始不再重复注销。普通失焦和隐藏仍会注销。
- 邮件活动 IPC 仍携带最多 1400 个 UTF-16 代码单元的正文快照供聊天记录使用。动画不解析 Markdown，不补取全文，不标已读。
- 普通会话的 GUI/PTY 共用 `CenterPanel` 会话格覆盖层；调度共用 `AgentFloat` 覆盖层。分屏中各可见会话独立展示，无 harness 专用收发动画协议。

### 桌面对话中的已发送邮件

GUI Worker、专家朋友和前台调度在助手消息的寄信位置显示发信行。收发信都在用户展开后才渲染正文。若转写快照只含部分内容，使用 `sessions:readMailBody` 按账本工作区、信件 ID 和寄件人补取全文。并发请求合并，成功结果在该行挂载期间复用。读取失败或旧记录缺少可解析引用时，保留原有节选并提示全文暂不可用。有引用的信件下次展开会重试。该 IPC 只读，不改变 Agent 的分页、收件回执或唤醒。

`sessions.message` 在可信工具调用开始时捕获原助手消息及片段锚点。邮箱首次提交后附加 `sent-mail` 展示记录，随消息转写保存，切换、重开和窗口后台寄信均可回放。发生跨区寄信时，原会话持有展示记录，收件区持有邮箱账本。等待信封放行、保存失败和同一封信的幂等重试均不生成新的展示记录。终端 TUI 与调度后台回合继续沿用各自的邮件入口。

已缓存的旧寄件、没有活跃助手消息的 GUI 寄件仍使用 `StoreProvider` 接收的 `messages:activity`。桌面 `sentMailStore.ts` 按存储工作区和邮件 ID 去重，最多保留 100 条小型快照，`ChatTranscript` 按寄信时间定位发信行，展开时按需补取全文。已经进入转写的信件跳过该缓存。缓存写入失败时本次运行仍可查看，并提示重开后可能丢失。早于已加载转写的缓存条目随历史加载定位。

## SQLite v1 存储边界

邮箱文件由 `StorageManifest` 和 `safeScopedKey` 解析为 `userData/agent-messages/<key>.sqlite`，完整正文保存在同一 purpose 下的 `<key>-bodies/<sha256(messageId)>.txt` 不可变文件。消息状态、回执、已读信息和发送状态按消息 ID 在 SQLite 行表中增量更新，行内只保存正文预览和正文文件名；WAL、`synchronous=FULL`、事务和进程级写链覆盖写入与恢复。进程内复用每个 mailbox 的 SQLite 连接，追加只读取 sequence、重复 ID 和 replyTo 索引，不重建完整 ledger。`test/unit/node-main/mailbox-storage.spec.ts` 覆盖正文文件、10,000 条消息追加与恢复。旧 `.muster/messages.json` 只由发布前 reset 清理，运行时不读取、不迁移、不双写。索引损坏或数据库无法打开时保留原文件并返回明确错误，旧的内嵌正文列式 schema 直接 fail-closed。

## 唤醒规则

普通邮箱提醒与 [waitFor 条件续接](resume-wait.md) 均按收件方建立新回合。寄件人只参与投递、匹配和展示。调度收到 Worker 来信后仍在自己的工作区和分支执行，Worker 收到派活也只持有本会话权限。已配对的远程调度按宿主保存的 Worker 派单归属、工作区、实际调度分支和有效配对核对交付信，只有一致的信可以合并唤醒。代表 Worker 报告完成的宿主通知还需匹配当前交付轮次和执行记录。桌面和各配对分批唤醒。状态不符的来信保留在邮箱，不会凭信件文字或单独的作用域字段取得权限。详见[回合与工具调用身份](agent-execution-context.md)。

### 持久受理与退出边界

`runtimeKernel/semanticOperations.ts` 用现有 mail/message/request ID 记录独立会话语义事实，不重复保存正文或只读 UI 事件。同 key 的进行中调用共享 Promise；提交前先持久保存 attempt，明确受理后保存 committed。明确未提交的拒绝或失败保存 retryable，同 ID 可以重试；提交结果未知及重启留下的未决 attempt 不自动重发，并通过 `wakeUncertain`、错误回执提示检查原生历史。`accepted`、`queued` 表示宿主受理，不能证明模型执行或任务成功，也不承诺 exactly-once execution。

存信先提交 immutable body 与 mailbox ledger，再保存 `mail.stored` 或真实 child→parent handoff/answer 的 `subagent.result` 事实。后一步失败仍返回 `receipt=stored`，附带 `semanticError`，不能报成未发；同 ID 幂等重试可修复语义索引。唤醒 committed 已保存而 mailbox `notifiedAt` 更新失败时，下次规划先恢复旧回执，再选择新信批次，新增信件不会带着旧信重复投递。

调度的 `beforeStart` 仅检查当前准入条件；只有 durable 消息追加、队列受理或实际新回合受理后才调用 host-only `onAccepted`。因此追加失败不会因为“邮件仍未读”而返回成功，也不需要等整个模型回合完成才报告宿主受理。通知的 `accepted(batch)` 由 Pi 原生历史核验完成后调用：`scheduler.notification-consumed` 明确记 `boundary=native-context-persisted`，不是模型已处理的证明；其 `receiptStatus` 另记宿主回执是否落盘。原回执写入抛错时保留原异常，并追加 `scheduler.notification-receipt-failed`，不能据 consumed 事实假装 mailbox/app 已确认。

`MailboxWakeOwner` 先停止新请求、监听和 timer，并取消未完成原生插话；scheduler、GUI、后台任务各自释放后再 drain 已受理回执，最后才释放 SessionFactory。停止后不能通过一次新 request 重新创建服务。Pi 插话取消会卸订阅，迟到的缓存回调不能再确认消费；已经开始的本地回执写入仍须排空，避免用外层 Promise race 伪造资源释放。


新建 CLI 且有任务时，首轮直接通过已有任务文件/`appendPrompt` 管线携带完整任务简报；任务文件以 UTF-8 写入，短指令明确要求使用 UTF-8 读取，不先运行“暂无任务”的认宿主回合，也不再额外寄一封相同任务等待 idle。GUI 和已有会话的恢复仍走持久邮箱。`cli-prompt` 只说明启动输入已附带，`starting`/启动错误仍如实返回，不代表模型已执行任务。

Worker 可用 `sessions.setArchived` 归档或恢复自己的直接子会话，调用方身份由公共绑定层覆盖；父、兄弟和无关会话逐项拒绝。删除能力没有开放。

Claude TUI 的用户中断不会触发厂商 Stop hook。兼容停止可由当前进程绑定的 `prepareInterrupt` 在 Esc 前截取原生转录边界，仅接受其后新增、同 sessionId 的结构化 `interruptedMessageId`；历史、模型正文、新回合或转录换代均不确认。确认后以 `native-interrupt-confirmed` 更新 idle。没有证据仍返回明确失败；超时后真实 idle 到达会恢复 requested 信件的投递，不重复停止。实现集中在 `_claude-interrupt.mjs` 与 `messages/interrupt.ts`，不按静默时间判成功。

1. 普通信件仅在收件 Agent 已停止执行且仍有未读信时提醒；运行中由 Agent 自主收信，宿主不把普通提醒放入原生后续队列。GUI 使用 requireIdle 准入，CLI 先查空闲状态，Codex 的宿主提醒另外用 idleOnly 跳过原生队列。公共邮箱不占宿主普通输入队列。打断类消息由获准接入原生处理，缺少能力才走停止后投递。
2. 可用会话空闲或停止后：宿主合并约 120ms 内的新信，以 `host:true` 发一条「宿主收信提醒」。提醒只含新信数量和收信入口，没有正文、发送者指令或交付结论。
3. 提醒成功受理后，仅本批信件记录 notifiedAt；不标读。同一批即使仍未读、模型未处理或用户停止，也不反复唤醒。真正的新信可以触发下一批。
4. communication.ts 传递意图，当前连接或运行时脚本的可选 receiveMessage 实现原生通信。GUI 空闲仍复用 send 回合合同。没有原生通道的 PTY 使用键入或 relaunch-resume 兜底。停止的 CLI 经通用 respawn 按原生 ID 恢复，确认 idle 后提醒。缺少恢复能力或原记录时保留信件与失败原因。携带简报的 relaunch-resume 也检查原生 ID 和 cwd。唤醒不改变选中会话或焦点，blocked/quiet 不发回车。ACP 等接入复用既有宿主，无厂商专用协作工具。
5. 调度提醒继续经过自治回合闸，调度有待答提问卡时暂缓。延迟准入保留通知身份与 idle 条件，实际发起前重查未读。调度自己的 `needs_you` 相位允许空闲唤醒，开回合时在原始读信指令前附上用户待办及状态更新提示。调度处理后台事项时可以接收插话；用户或 IM 发起的前台回合、等待人工答复期间，信件保留到调度空闲再投递。
6. 调度正忙、等待用户回答或接入明确要求稍后投递时，未读邮件返回 `wakeDeferred: { reason, retryWhileUnread: true }`。宿主先按 500/1500/4000ms 退避，之后每 30 秒检查一次，直到受理、信已读、目标关闭或工作区退出。新信和 idle 边沿可以提前触发，相同原因复用现有记录。暂缓等候不计入投递失败次数。原生回执不确定时保留信件与 `wakeUncertain`，须核对收件会话。归档、删除和关闭工作区停止唤醒并保留信件，已删除会话仍可凭结束墓碑收信留档。
7. 普通信提醒明确未提交时，宿主记录 `wakeError`，最多再试四次。第五次明确失败后，只暂停该信的自动提醒（`wakePaused=true`），保留原信、正文和失败原因。计数按信跨重启保存。收件方仍可主动打开。寄件方用同一 idempotencyKey、收发双方、主题、正文、类型及回复关系重试，可以恢复已暂停的提醒并重置失败计数。无幂等键的信可通过原 ID 读取，不能用新键重寄来恢复原信。已读、已通知及结果不确定的信不重新启动提醒。旧版本已经删除的信保留删除标识。
8. 普通终端（`launchKind=shell`）不接收唤醒：投递扫描时对其信件写确定性 `wakeError`（「普通 shell 终端不接收唤醒」），不再静默滞留。

`deliveryState` 依次表达可观察到的存信或收信状态。stored 表示已存，deferred 表示暂缓，paused 表示自动提醒已暂停，uncertain 表示未能确认，queued 和 written 分别表示原生入队、通道写入，notified 表示提醒得到该路径的受理回执，read 表示收件人已打开正文。细分路径见 `deliveryMethod` 的 sent、steered、queued、stopped-and-sent 和 written。寄件人用 box=sent 或原信 ID 查询。已读后不再显示旧的唤醒诊断。

`processingReceipt` 独立记录原收件人向原寄件人显式 replyTo 的第一封 answer 或 handoff 的 kind、messageId、workspaceId、at。最终 handoff 优先于 answer。跨工作区先保存回复再更新原信，更新失败在 semanticError 中报告，可用同键重试修复。处理回执是收件方报告，任务验收仍由寄件方负责。无关联回复、自动提醒、已读及回合结束都不会代填处理回执。

GUI 普通提醒与空闲时的打断提醒复用历史消息 ID，分别通过 gui.delivery 和 mailbox.wake 的语义记录去重。宿主受理、进入驱动提交和原生回执分别发生。host.sessions.observe 详情的 communication.mailboxTurn 可查看正在等待确认的执行回合。匹配的原生开始、有效输出或正常完成才确认。冷启动明确失败可重试，准备期间已读时不再提交。等待原生确认上限 90 秒，打断的外层准入仍有 10 秒上限。超时或已提交但无法确认时不自动重放。

后台重试按意图分批。远程用户占用既有 GUI 回合时暂缓，不能打断远程输入。无权限的打断信单独记录错误。延迟后才返回 unsupported 的打断改在空闲边界提醒，不中止后来启动的回合。普通信的准入、失败计数和回执与原生打断分开。

路由暂停的 Worker 仍可收信。Core 首轮明确因参数被拒时，`wakeError` 指向 `host.sessions.recover({sessionId, retryInitialDelivery:true})`。调度修正配置后用它重试原任务。Worker 再次空闲时，未暂停的未读信沿正常路径提醒。[Worker 自动派活与候选池](worker-routing.md#运行与交接)

原生最终回复保留在原会话。调度派出的[版本化 Worker](worker-delivery.md)按会话串行判定信件、合入请求和合成完工通知。交付轮次、要求引用、执行关联与来源授权由宿主写入。已承担通知的同轮补充交付按 `digest` 捎带，保留正文和回复链。迟到的旧轮信仍归旧轮。未关联的信照常保存，原调度可用具体证据和理由申请补录。 单封、列表与批量读取在有权查看任务时按当前会话投影 `deliveryBinding`，其中 `status` 为 `current`、`superseded`、`unbound` 或 `closed`。信件是否属于当前交付与 `deliveryState` 所表示的投递进度独立。

打回、新一轮和更正共用 `mailbox_delivery_stage`，正式释放前暂存内容不进入收件、发件或唤醒队列。严格切换当前轮或要求后释放一封确定 ID 的信，再解锁唤醒。当前任务信单独产生可关联的唤醒，避免混入普通补充信。选择批次和实际进入引擎前均核对任务、轮次、有效要求与授权。已停止、已取代、来源失效和仅复核原产物的更正不能唤起旧任务。重启先核对暂存及正式回执，随后开放普通唤醒。

### 内置接入的实际路由

同一引擎的不同接入独立实现，不通过另起 SDK/ACP 进程冒充现有 TUI。空闲 GUI 均沿原 send 合同开回合；下表描述适配器底层能力，普通邮箱提醒不使用忙时队列，统一等真实 idle 并重查未读。

| 内置接入 | 普通消息 | 打断类消息 | 验证与边界 |
|---|---|---|---|
| Pi GUI | 等待空闲后重新检查未读并发送提醒 | 普通邮件沿原路径；host.waitFor 的宿主事件可经内置 Pi 隐藏 custom message 插话 | SDK 离线模型覆盖原生隐藏插话；外部 Pi 同样可用 host.waitFor 的普通发送，未声明抢占能力则等回合边界；完整 GUI Worker 链待真实验收 |
| Cursor GUI | 等 ACP `session/prompt` 收口后续发 | `session/cancel` → 原请求结束 → 同会话续发 | ACP 离线回放覆盖取消；当前账号无法验证成功推理和原生续聊 |
| Claude GUI | 适配器 FIFO，收到上一条 result 后再给 PromptFeed | Query.interrupt → result 确认 → 优先队列输入 | 多 result 回归，队列未清空不释放 Host busy；PromptFeed 不再冒充 steer |
| Codex GUI | 受管 app-server 在原 thread 续发 | 原生插话返回 unsupported，宿主确认停止后唤醒 | 回放和生命周期测试，不能借用同产品 TUI 的 steer |
| ACP GUI（OpenCode/Gemini 预设） | 等 session/prompt 响应后续发 | session/cancel → 原 prompt 响应结束 → 同 session/prompt | ACP v1 没有协商 queue/steer；NDJSON/权限/取消/关闭回放；未把 cancel 通知当停止确认 |
| Codex TUI | 普通邮箱设置 idleOnly，同一私有 app-server 确认 idle 后 turn/start | 原生 turn/steer + expectedTurnId | 已安装 0.162.1 真 TUI、本地模型请求和同终端回答；后台 MCP 环境与子会话身份也经真进程验证；不支持认证 remote 的旧 CLI 才退回兼容输入 |
| OpenCode TUI | 当前 TUI 自带 HTTP server 的 prompt_async；忙时等待 | 原生 abort → session/status 确认 idle → prompt_async | 真 TUI + 本地模型、API/终端相同会话，确认未用键入递送正文 |
| Claude Code TUI | 默认确认 idle 后键入；厂商已开放且显式启用 Channels 时用原生 MCP 通知 | Channels 没有 cancel/steer：默认 Esc → 确认 idle，再经选定通道递送 | 真实 CLI 2.1.308 + 本地模型验证默认 Esc 停止和原终端续发；MCP 初始化成功仍可能显示 Channels are not currently available；不得默认当原生通道已启用。MCP stdio/鉴权/去重/资源回收已测 |
| Cursor CLI TUI | 同会话 resume + 原生 argv prompt | Ctrl+C → idle/退出确认 → 同会话 resume + prompt | 已安装 CLI 的 agent acp 是独立接入；未发现能附着当前交互 TUI 的入站 IPC。真实通用 PTY 与恢复/argv 回归，未调用在线 Cursor 模型 |
| Gemini CLI TUI | 首条 -i/--prompt-interactive；后续确认 AfterAgent idle 后键入 | Ctrl+C → idle/退出确认 → 键入 | BeforeAgent/AfterAgent hooks 安装、旧会话恢复补装、保留用户配置、去重、卸载和 argv 回归；本机无 Gemini CLI，未作供应商真机验收。OSC 通知是出站，ACP 是另一接入 |

原生队列受理不切开正在输出的 assistant。支持消费回执的适配器（如 Claude）在开始下一条输入时发 native-message-start，复用稳定消息 ID 在真正消费边界切开转写；先消费后收到受理回执的竞态也只保留一条消息。原生队列由适配器维护到真正 settled，不复制进 Host 的普通输入队列。Pi GUI 当前不提交原生队列消息。

Codex TUI 使用带随机 capability-token 的私有 loopback app-server，TUI 自己创建/resume/fork 会话；新会话保留配置的权限参数，远程 resume/fork 则沿用服务端线程已保存的权限，不把 TUI 权限覆盖参数再传给 Codex（0.166.0 会拒绝并退出）；宿主发现该 server 唯一的实际 thread 并回填临时句柄，不先制造无法被 TUI resume 的空 thread。仅未要求 idleOnly 且支持原生队列的普通输入使用 thread/queue/add，稳定 clientUserMessageId 与队列回执匹配后才确认受理，空闲时由 server 自动启动。活动 turn ID 优先来自 turn/started；未收到通知时仅从 API 指定的原生 rollout 末尾最多 1 MiB 读取结构化 turn ID，再用 expectedTurnId 原子校验，不解析模型正文推测状态。thread/read 提供活动状态，不请求当前版本尚未支持的完整 turns；其绑定线程的快照也补偿遗漏的回合状态通知，直接经启动租约送宿主。后台继承该子会话的可信宿主环境，其 owned processIds 在 TUI 启动前登记入站 MCP 身份，随启动租约回收，避免消息已送达而读信工具归错会话。已有全局 daemon 不受管理；兼容启动在支持时使用 `--no-daemon` 防止复用共享后台，引擎会话由宿主句柄绑定，终端内手动另切 thread 不作为跨会话路由契约。

OpenCode 预分配与实际 TUI 的 server 都使用随机 Basic 密码，只绑定 127.0.0.1；请求固定 sessionId 与实际 directory。每次进程启动独立绑定 receiver/env/dispose；预检 probe 不开服务、占端口或落凭据。准备被取代、spawn 失败、PTY 退出/替换均回收；旧进程回调不能改新代句柄。PTY 自然退出也关闭 ConPTY 残留句柄，退出/显式关闭/替换按进程仅清理一次，已确认退出后不再按旧 PID taskkill。PTY 后端保持原配置。Windows 对已确认退出的 node-pty 1.1 进程，用能力探测跳过已失效的 AttachConsole 旧 PID 枚举，再经原 kill 关闭 PTY/conout worker；活进程保留原进程树清理。此兼容处理集中在 PTY 适配层，macOS/Linux 不进入该分支。Windows cmd 参数已转义时交给 node-pty 原始命令行，避免 URL/空格路径二次加引号；POSIX 保持 argv 数组。

Claude Channels 为厂商研究预览：仅在启动参数明确提供 `--dangerously-load-development-channels server:muster-mailbox` 时安装临时 MCP 配置与本地鉴权桥，保留 CLI 自己的预览确认、MCP 同意与组织策略。默认不自动申请预览资格。Bedrock/Vertex/Foundry 及不支持该参数的旧 CLI 明确走兜底。该协议没有消费 ACK，stdio 写完仅记 written，不能当作 channel 已被厂商启用、信已读或任务已执行；显式启用前应先在自己的账号确认通道可用，CLI 的拒绝提示必须处理。完整信件始终在公共邮箱，不另建第二套业务信箱。

### PTY 生命周期与兼容投递

2026-10-22 修复用户报告的 Stop 后尾随输出导致永久 quiet、任务信无法唤醒及中断无法确认的状态竞争：

- `sessions.ts` 的 PTY onData 与 `shared/sessionActivity.ts` 保留权威 idle/waiting_input，recap/ANSI 重绘不能撤销 Stop；真实用户按键或新的结构化执行信号撤销旧事实，启动/重启清理旧活动。
- 兼容键入前发布 host-prompt-submit 活动，避免下一回合仍继承 Stop；此活动保持宿主来源，不伪装真人使用。quiet 继续代表未知，静默工具不能被当作可输入或已停止。
- 既有 idle 边沿重试继续用于邮箱提醒；没有结构化完成事实的自定义终端仍可能需要接入提供原生通信或可靠状态，不能用延时凭空保证安全。

`board-execution.mjs` 提取真实 SessionsService 回调和方法，覆盖 Stop→重绘→长静默仍 idle、真实输入撤销；`session-activity.mjs` 覆盖纯函数，原有真实 Node PTY 中断专项保留。原生能力的外部依据见 CLI 子代理通信调研。Codex/OpenCode/Claude 真 TUI 与本地受控模型已逐项验证，各入口的实测边界见上表。

## 数据流与关键文件

```
各 harness 的共享工具桥
  → host.mail.send / 兼容入口 → messages/deliver.ts
  → 可播动效的寄件视图 → messages:departure → 折纸 → 上飞起点
  → messageStore（正文落盘 → 账本提交）→ stored 回执 / 寄件侧上飞
  → messages:activity → 前台收件视图合并、反向播放
  → messages/wake.ts（批次、idle、生命周期）
  → messages/communication.ts → 接入原生 receiveMessage / 既有 transport 兜底 → 轻量通知
  → 旧版 GUI initial-assignment → messages/assignment.ts → Native 回合正文预留与投递回执
  → 模型主动 host.mail.read → messages/read.ts → 正文页 / 收件人回执
```

- `shared/agentMessage.ts`：邮件头、稳定 sequence、旧格式解析和问答派生；新 ID 为 `mail-<UUID>`，旧 m-N 保留可读。无 sequence 的历史索引由原有 seq 与追加顺序稳定推导，新写入后持久化；不按消息时间戳定位。幂等键绑定可信寄件身份和收件地址，同一寄收双方、同键同内容返回原信，同键换内容或元数据明确冲突。
- `main/messages/mailbox.ts` 提供读取参数和寄件人身份解析。`read.ts` 的单封正文与 `receive.ts` 的批量收信共用这一逻辑。历史信缺少寄件人快照时，先查活动会话，再查已结束会话。
- `main/metaAgent/messageStore.ts`：`userData/agent-messages/<safeScopedKey>.sqlite` 保存邮箱行和可增量更新状态，同 purpose 下 `<safeScopedKey>-bodies/<sha256(messageId)>.txt` 保存不可变完整正文。每个 mailbox 进程内复用 SQLite 连接，正文文件先 fsync 再提交行事务。正文写入循环检查字节进度，异常清理未写完的文件。读取核对字符数，损坏时拒绝标读。首次打开旧库时自动建立寄件、收件、未读、待唤醒和 askId 表达式索引，单封、回复及已读更新按 ID 定位。重试耗尽在事务内复核状态并暂停提醒。旧的待清理删除标识仍兼容。邮箱不按旧 200 条上限淘汰历史。userData 目录由 `index.ts` 启动时注入；注入状态放 `globalThis` 进程级单例，不能退回模块级 `let`。旧 `.muster/messages.json` 只由显式 pre-release reset 清理，运行时不读取或迁移。
- `shared/runtimeCommunication.ts`、`main/messages/{communication,transport}.ts`：意图、回执校验、动态接入与兼容兜底；只有明确不支持才换路径，未知投递不重放。
- `main/messages/{deliver,read,receive,cursor,watch,wake}.ts`：统一寄信、权限过滤、正文批量/分页、游标、观察投影、批次调度。一次性等待与抢占投递分别位于 `main/resumeWait/`、`main/agentSession/delivery.ts`。GUI/PTY/ACP 的工具身份绑定继续复用 `shared/hostTools/meta.ts` 和现有能力鉴权。
- `main/messages/{departure,presentation}.ts`、`shared/mailActivity.ts`：寄件视图资格、等待上飞的待写入请求、超时和前后台回退、存信后的展示投影。`MailEnvelopeViewport.tsx`、`components/envelope/*`、`styles/mail-envelope.css`：前台注册、有界合并、阅读停留、原型共用纸封网格与双向轨道。
- `main/capabilities/executor.ts`：静态工具与动态工具均接收可信执行 AbortSignal。GUI/调度进程内桥直接传递；Shell API 和 ACP/Codex 共用 HTTP 网关将未完成响应断线转成取消；stdio MCP 按 requestId 处理普通 notifications/cancelled 并取消 HTTP。正常请求正文结束不视为取消，不依赖 API 原生 async 或 MCP Tasks 扩展。
- `main/agentSession/host/messaging.ts`：内部 host/messageId/requireIdle 选项，稳定通知 ID 防止重复回合；这些可信字段不从 renderer send 入参透传。
- `shared/guiWorker.ts`、`renderer/src/chatSurface/guiMessageView.tsx`：host 身份持久化和恢复，展示宿主图标头像与普通字号的提醒。
- `main/agent/injection-registry.ts`：`worker.turn-prefix.initial-assignment`、`both.event-wake.mailbox`、`both.tool-result.mailbox`；工具目录与 GUI 提示说明保存、投递、已读和处理的区别。

新提醒在 GUI/调度历史带固定 ID，同时邮件头保存 notifiedAt，重绑监听或重启不会因同批未读再次提醒。旧 inline 正文、delivered/session_ended 回执保留原义，不自动重放旧通知。旧数据迁移先保存新位置再清理旧副本；坏索引或迁移失败明确报错，保留原文件，不能伪造空邮箱覆盖。

## 验证与边界

- `test/harness-communication-matrix.mjs` 自动校核内置声明，使用宿主工具处理器和临时 SQLite 测试 GUI 与 CLI 模拟端点双向收发、并发幂等、取消、跨区权限、重开续页和 handoff 回执。各厂商真实接入仍需按 [接入验收](gui-harness-integration.md) 单独验证。
- `test/gui-host-lifecycle.mjs` 的 GUI mailbox receipt 组覆盖启动失败、远程占用、旧回执、未知结果及准备期间已读。`test/mailbox-scan-domain.mjs` 验证定向路径不解析无关信头。可显式运行 `node test/integration/mailbox-read-benchmark.mjs` 测量 0 至 10000 封无关信的单封读取耗时，使用临时邮箱。


- `test/builtin-native-communication.mjs`：真实 HTTP/WS/MCP 子进程，覆盖原生路由、身份与鉴权、旧版本、未知结果和资源回收。
- `test/integration/builtin-tui-native.mjs codex codex-legacy opencode claude-code`：显式运行已安装的真 TUI + 生产 PTY + 本地受控模型；临时 HOME/XDG/配置与假 key，不调用供应商在线模型。Codex 的私有 server 与 `--no-daemon` 兼容路径分别验证 MCP 可信环境和 PID 祖先身份，私有 server 另验证 Worker HTTP 不可用时的宿主 activity；Claude 模式验终端兜底，Channels 预览需另行显式开启。
- `test/inbound-mcp-pid-scope.mjs`：后台进程身份、PID 复用/跨实例覆盖保护、准备失败回收、Windows WMIC 缺失转 CIM 与 macOS/Linux 祖先查询分支。
- `test/mailbox-runtime-communication.mjs`：真实 RuntimeHost 的内置 TUI 通道，普通原生队列、父对子原生插话、同信并发去重、Pi 消息接收、deferred 恢复、未知/无效/换代回执留信且不切键盘。`gui-host-lifecycle.mjs` 覆盖 Host 路由、可信身份与迟到受理不制造幽灵回合。

- `test/mailbox-scheduler.mjs` 运行真实调度 send/gate 管线，验证延迟准入、固定通知 ID、满输入队列不接提醒和已读取消；`test/mailbox.mjs`：12 封信不占队列、长正文分页还原、读信身份、寄件回执、跨区回复、幂等、同批去重、失败留信、200 条以上保留、坏索引、停止 CLI 与 blocked 守卫。
- `test/mailbox-wake-errors.mjs` 验证 Worker 路由暂停的重试上限、按信件跨重启计数、保留正文和同键恢复，以及并发已读与不确定回执的保护。
- `test/mailbox-receive.mjs`：立即取信、末页与空页结束标记、断点续收、响应总预算、未返回信保留未读、长信游标还原、旧游标重放、跨区时钟倒退、旧索引序号稳定、超时/取消清理、回执写前取消、观察失败/启动/删除/调度收口和历史完成去重。
- `test/worker-initial-assignment.mjs`：空会话无唤醒、短信无需读正文工具、有界长信偏移、并发及换调用方重试复用首信、实际投递与已读分离、未知状态重启不重放、旧首信和普通来信兼容。
- `test/mailbox-interrupt.mjs`、`test/mailbox-interrupt-pty.mjs`：调度和父子权限、同信重试/不同信并发、先存信、GUI abort 失败；真实受控 Node PTY 的 Ctrl+C、idle/退出后读信和写入失败留信。真实外部 CLI 的状态上报差异须另验。
- `test/host-tool-cancellation.mjs`：真实 stdio 入口 + 官方 MCP 客户端 + HTTP 网关取消；请求 ID 隔离与清理、网关关闭中止、正常请求结束不误取消。`test/e2e/subagent-role-avatar.spec.ts`：隔离 Electron 经工具创建、寄信、读信与父对子打断；等待/取消边界另由离线真实网关测试覆盖。
- `test/sessions-message.mjs`：统一寄信、父子/调度问答路由、长问题、答复后待答收口、真实持久存储及旧格式迁移；`host-tools-simplification.mjs` 验证旧工具和处理器实际删除。
- `test/gui-host-lifecycle.mjs`：忙时不排队或插话、通知 ID 重复投递和历史恢复、不把 host 提醒当用户原话。
- `test/unit/chat-message-avatar.spec.tsx`、`chat-host-message.spec.tsx`：验证 GUI 历史中的宿主图标、点击展开原文和普通字号。
- `test/e2e/subagent-role-avatar.spec.ts`：隔离 Electron + 本地受控模型，经真实工具创建子代理、寄完整长报告、主动分页读信、保存读回执、去重、兼容汇报和 host 历史。受控模型证明宿主链路，不证明外部模型能正确组织复杂任务。
- `test/fixtures/mailbox-notice*.{tsx,mjs}`：生产组件/CSS，深浅主题与 780/390px 字号、换行、身份验收。
- `test/mailbox-presentation.mjs`、`test/unit/mail-envelope.spec.tsx`：待寄阶段无账本条目、上飞起点提交、提交失败时取消飞行、后台绕过同一账本的待寄邮件、幂等重试、合并上限、反向时钟、减少动态效果与清理。`test/fixtures/mail-envelope*.{tsx,mjs}` 在真实浏览器校验待提交时垂直轨道停在原位、双向飞行和收发全程只显示封面与通信双方。`test/e2e/mail-envelope-departure.spec.ts` 覆盖实际工具在分屏的收发顺序、隐藏窗口立即存信和切回前台不重放。

信件在本机 userData，跨机器或多宿主共享邮箱不在本次范围。未新增平台系统 API；各平台的 Electron 验证结果按实际运行环境记录。PTY 没有原生事务性消息 ID，进程在键入提交与写提醒回执之间崩溃时无法保证严格一次；正文与读取状态仍持久保留，失败不会假报已读。完整的会话邮箱由既有宿主工具查询，桌面对话按实际读信与寄件落盘事件生成信件行，展开后可读全文。

- `test/unit/sent-mail-history.spec.tsx` 覆盖实际 Worker 和专家入口、方向、落盘前后、重复事件、切换或重开和正文展开。 `test/mailbox-receive.mjs` 核对寄件续页、分箱游标与收件未读计数。 `test/e2e/mail-envelope-departure.spec.ts` 覆盖真实 Electron 分屏发信、落盘后展开，首次展开补取全文，以及重载后恢复收起的寄件行。


## 明确的分页参数

模型面以 listOffset 表示摘要列表行偏移（includeBody=false 或默认 sent），bodyOffset 表示 messageId 指定单信的正文字符偏移；均从 0 开始，nextOffset 回填对应字段。批量正文/等待统一使用 nextCursor→cursor，不与显式 offset 混用。旧 offset 仍由执行层按原语义接受，新旧偏移同时出现且不一致时报错；bodyOffset 缺 messageId、listOffset 用于正文/等待均明确拒绝。身份、读回执和取消规则不变。

## 设计初衷（2026-10-25 与用户确认）

- 为谁/什么场景：所有 Agent（调度、GUI/PTY Worker、子代理）跨会话、跨 harness 通信的唯一可靠底座。
- 为什么这样设计：一切先落盘（stored≠已读≠已处理，崩溃不丢信）；运行中的模型不被普通信打扰，空闲后一条合并提醒；打断类优先原生插话、兜底才停进程且绝不伪造结果；最终回复不自动转寄，交付必须显式寄信。
- 明确不做：共享任务表、无常驻待答卡、不自动转寄回复、不占对话队列、跨机器/多宿主共享邮箱。
- 已确认取舍（2026-10-25 问答卡片）：**wakeUncertain 保守优先**——不确定就不重投，正文始终可读，靠观察/人工兜底；不做有界升级重投，也不加可视化补课。

## 信件正文 Markdown 展示

`ReadMailCards.tsx` 仅在展开后挂载 `MarkdownBody displayOnly`，复用 GFM、数学公式和 CJK 强调修正。长代码在自己的 `pre` 内横向滚动。每封信独立解析，缺失全文时按现存页容错。未闭合的围栏止于当前信件，不推测页首缺失的上下文。

信件是外部数据。`displayOnly` 跳过 UI artifact 插件、链接路由、本地图片解析和 Mermaid。链接只显示标签，图片只显示 alt，原始 HTML 不渲染，Mermaid 围栏保留源码，代码块不挂复制按钮。不会执行文件 stat、加载图片或挂载 UI iframe。普通聊天和文件预览的默认行为不变。

`test/unit/mail-read-presentation.spec.tsx` 和 `mail-markdown.spec.tsx` 覆盖逐封展开、按需取信、失败重试、分页去重与只读 Markdown。浏览器夹具 `test/fixtures/mail-read.tsx`、`mail-markdown.tsx` 和 `current-turn-mail.tsx` 使用生产组件和样式，验证长信滚动、键盘、代码块、工具折叠与信件顺序。
