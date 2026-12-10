# 调度面板入口与未读回复气泡

> 状态：工作区行右侧的对话胶囊承载实时状态与未读标记。全局看板展示 Worker 会话。

输入框底栏的「模型与参数」可为本工作区选择已启用且通过预检的 GUI Harness、模型与参数，等当前回合结束后确认。选择在重启后保留，调度面继续显示同一工作区聊天。引擎运行及接续见 [调度会话存储](scheduler-session-storage.md#交互调度切换-harness)。

## 功能职责

每个工作区都有独立的调度对话。左栏工作区行打开单窗。悬停或键盘聚焦工作区标题栏时，加号前的小按钮出现，打开所有工作区的并排对话。以触控为主的设备可直接点按该按钮。调度对话由工作区列表承载，全局看板展示 Worker 会话。

`Ctrl+Shift+D` 开关调度单窗，打开时使用活动工作区；在并排视图按下会转到活动工作区的单窗。`Ctrl+Shift+O` 开关并排对话，收起回到此前单窗或工作台。两项可在设置的快捷键页改绑，也会作为命令出现在 Ctrl+P。

- 行内主体始终显示工作区名。关闭对话时，右侧按钮默认显示最近一次 `ui:bubble` 的非空闲状态和共用状态图标，空闲或无状态时显示「对话」。鼠标移入按钮后显示「对话」，移出后恢复最新状态；触控和键盘聚焦保留状态。打开对话后，按钮持续显示「收起」。两态都使用常驻的 `StatusBadge` 底色。胶囊按内容收紧并锚定行右缘，状态与操作文案切换时行宽和名称起点不变；最长占行宽的一半且不超过 88px，超长文案保留原文并以省略号截断。鼠标从状态胶囊进入时暂时保留进入前的按钮命中范围，避免收窄后指针落在按钮外而反复切换；移出后释放。
- 调度会话出现前台助手回复或显式发布的后台结论后，如果对应面板没有打开，右侧胶囊使用未读黄色；鼠标悬浮工作区行时才显示正文预览卡。预览卡只显示回复正文。
- 预览卡的横向位置在工作区行右侧，底边始终对齐对应胶囊底边；卡片按正文自然撑高，正文超出视口时在卡片内滚动。工作区名由纵向位置表达，不重复写进卡片。
- 预览卡最大宽度 360px；卡片内容完整显示，靠近窗口底部时向上增长，但底边仍贴着当前工作区胶囊底边。
- 悬浮预览不会改变已读状态；点击预览卡或打开调度对话才写入已读水位。新消息使用稳定 message id 重新触发提醒；打开其他工作区不会清除它们的未读标记。
- 工作区列表折叠时，隐藏工作区的黄色对话按钮随行隐藏；展开后各工作区恢复自己的未读标记。
- 调度主动上报的持久相位供主进程唤醒、审批和运行逻辑使用，左栏入口消费的是实时 `ui:bubble`。[看板状态](board-status.md)

## 关键文件与入口

| 文件 | 内容 |
|---|---|
| `src/renderer/src/panels/AgentFloat.tsx` | 工作区栈、对话按钮、折叠状态、面板打开状态、未读水位接线和气泡层入口 |
| `src/renderer/src/panels/workspaceBubbleLabel.ts` | 实时文案、空闲回退和共用状态图标的映射 |
| `src/renderer/src/panels/SchedulerOverview.tsx` | 工作面级并排视图、可见列已读水位、每列重置、尺寸偏好与整理过渡 |
| `src/renderer/src/panels/SchedulerOverviewResize.tsx` | 每列调整宽高的指针和键盘交互 |
| `src/renderer/src/panels/SchedulerOverviewStatus.tsx` | 面板状态圆点、状态筛选与类型编辑 |
| `src/renderer/src/panels/schedulerOverviewStatuses.ts` | 本机状态类型、工作区标记和筛选偏好 |
| `src/renderer/src/components/FilterCheckbox.tsx` | 调度筛选与全局看板共用的原生复选框行和颜色圆点 |
| `src/renderer/src/panels/SchedulerConversation.tsx` | 单窗和并排列共用的会话视图接线、工作区标识与本地命令 |
| `src/renderer/src/panels/SchedulerPanelHeader.tsx` / `SchedulerMemorySheet.tsx` | 单窗与展开视图共用表头和记忆子面板 |
| `src/renderer/src/panels/SchedulerReplyBubble.tsx` | 调度历史尾部订阅、正文提取、纵向锚点测量、展开态/折叠态气泡渲染 |
| `src/renderer/src/panels/schedulerReplyRead.ts` | `workspaceId → assistant messageId` 已读水位，存储在 `localStorage` |
| `src/shared/boardReplyPreview.ts` | 提取最后一句正文和稳定 `messageId`，句末表情随正文保留 |
| `src/renderer/src/styles/float.css` | 对话胶囊的宽度、未读色、调度面板磨砂遮罩、悬浮正文卡和 reduced-motion/presence 视觉规则 |
| `test/unit/agent-float-chat-toggle.spec.tsx` | 名称、实时状态、鼠标悬停、胶囊底与开合交互 |
| `test/fixtures/workspace-capsule-fit.tsx` / `test/fixtures/workspace-capsule-fit-scenario.mjs` | 真实组件与生产 CSS 的浏览器夹具：宽度、右侧锚点、截断和状态切换，覆盖深浅主题及窄视口 |
| `src/renderer/src/panels/BoardPanel.tsx` | 只渲染 Worker 会话；不再创建调度卡 |
| `test/unit/agent-ws-scheduler-entry.spec.tsx` | 正文-only、纵向位置、折叠汇总和点击展开回归 |
| `test/unit/board-scheduler-entry.spec.tsx` | 看板不再生成调度卡和调度胶囊回归 |
| `test/unit/scheduler-overview.spec.tsx` / `test/e2e/scheduler-overview.spec.ts` | 开合反转、草稿恢复、状态标记与筛选、尺寸调整、整理中间帧和实际调度 IPC |

## 数据流

```
workspaces（store）
  └─ useSchedulerReplySnapshots
       ├─ getOrchestratorSurface(wsId) / ensureOrchestratorHistory(wsId)
       ├─ agent:history / agent:message / agent:token → 最新 assistant 正文 + messageId
       └─ schedulerReplyRead（localStorage 水位）→ unreadReplyIds

ui:bubble → store.bubblesByWs → WorkspaceStackItem → 对话按钮的实时文案和图标
unreadReplyIds → WorkspaceStackItem → 对话按钮的未读底色
  └─ 悬停工作区行 → SchedulerReplyPreviewCard（正文，mp-pop）

点击正文气泡 → openScheduler(wsId) → AgentFloat 面板打开 → markRead(wsId, messageId)
```

`getOrchestratorSurface` 只保留调度尾部所需的历史窗口；气泡不读取全量转写，也不把调度消息写入 `SessionMeta`。历史或 IPC 暂时不可用时，不显示伪造提醒，连接恢复后由 surface 更新触发重算。

## 调度面板与记忆子系统

单窗由 `AgentFloat` 管理，使用 `usePresenceValue(chatWorkspaceId)` 驱动可打断的开合。单窗、并排和台前调度共用表头，左侧依次为重置、记忆子系统和专家朋友，工作区名居中，手机入口在右侧。展开视图在手机左侧保留状态标记，在右下角统一收起。记忆面板覆盖所选工作区的对话正文，复用 `ChatSurface` 转写和纯文本输入，按 workspace/purpose/generation 隔离草稿与阅读位置。并排时各列独立管理自己的手机、记忆和专家，手机悬浮在对应列内。可以同时打开多列的手机。同一工作区内切换这三项会收起上一项。单窗与台前调度使用锚定到会话面板的手机浮层。

记忆旁的专家朋友入口从正文底部打开所选专家的会话。专家对话复用 GUI 会话的转写和输入，按专家 ID 隔离历史、草稿和发送。并排列从各列的表头切换本工作区的专家。 [专家朋友](expert-friends.md#桌面入口)

单窗、并排对话与手机调度聊天都将调度回复显示为左侧工作区头像和气泡，气泡底色与普通会话阅读面一致。连续回复共用首条消息的头像。桌面对话前台等待正文时在调度的回复气泡内显示「处理中…」，首段正文在同一气泡接续。提问卡、计划卡、轮次交付和失败反馈显示在对话内。原生手机 App 在输入框上方显示实时回合和排队状态。 [调度会话存储](scheduler-session-storage.md) · [手机会话交互](muster-mobile-app.md)

重置继续使用 `ChatResetDialog`、`usePresenceValue`、`mp-panel/mp-scrim`；确认后才清空当前调度对话，记忆提示词只追加到草稿，不自动发送。

### 后台回合

- 单窗和并排对话在消息流末尾显示「调度正在后台处理」和排队提示。后台回合结束时移除这条提示，下一轮默认收起。关闭再打开窗口时，`chat:state` 恢复该工作区的当前回合状态。
- 展开复用 `AnimatedDetails`、`ChatMessageView` 和普通会话的工具卡、来信卡。桌面端展开期间，`orchestratorSurface` 通过 `chat:state(workspaceId, turnId)` 读取还在运行的原始 assistant 消息。按工作区及回合身份匹配，收起后结束读取。这条临时内容属于当前转写视图，聊天历史、查找和未读预览继续使用前台消息。
- 组件回归见 `test/unit/scheduler-background.spec.tsx`，Electron 的唤醒、展开、排队和回合结束清除见 `test/e2e/scheduler-background.spec.ts`。

### 并排对话

- 每个已打开的工作区默认按左栏顺序显示一列。整行能放下时居中，溢出时从首列起横向滚动。各列转写独立纵向滚动。初次展开把当前单窗或活动工作区带入视口。
- 长按列标题约 450 毫秒可横向拖动排序，也可聚焦列标题后按 Shift + ←/→。拖到视口边缘继续滚动，松手按落点线移动会话，Esc 取消拖动。筛选隐藏的会话留在各自的顺序位置。并排和台前共用该窗口会话内的展示顺序，左栏保有独立的工作区顺序。
- 每列默认宽度约为并排区域可用宽度的四分之一，常规窗口最低 448px，窄窗口内缩至能显示整列。默认高度占满可用高度，各列底边对齐。拖动一列右上角，或聚焦该处使用方向键，可独立调整宽高。拖动期间只更新该列槽位的布局，松手按 `workspaceId` 保存调整过的轴。再次按已选中的「并排模式」恢复各列默认尺寸。
- 「并排模式」和[台前调度](scheduler-stage-manager.md)互斥。台前调度在中央显示可调整尺寸的聚焦会话，左侧显示其他实时会话缩略图。两种模式分别记忆尺寸，共用已挂载的会话和草稿。
- 每列标题栏的圆点标记工作区的手动状态，预置待处理、进行中、已完成、阻塞及未标记。悬浮、点击或键盘聚焦圆点展开一排可选颜色，各色悬浮提示其含义。右下角漏斗向左打开筛选，按状态多选筛列。筛选隐藏的列保留会话、草稿和尺寸，停止消耗该列的未读回复。
- 筛选弹层支持直接新增、改名、更换颜色和删除状态类型。删除类型会清除使用该类型的标记，相关面板回到未标记。类型、标记和筛选按本机偏好保存，与调度运行状态及发送 IPC 分开。
- 视图覆盖虚拟屏工作面。与全局看板一样，磨砂铺到窗口顶边，应用顶栏入口和原生窗口按钮保留原命中区。会话列表从窗口顶栏下沿开始，筛选、并排模式、台前调度和收起按钮在右侧工具栏内水平居中，整体停在栏的下端。遮罩与调度单窗、运行监视器共用磨砂材质，会话卡保有实底。Mica 和 Vibrancy 的框色衬底随最后一层遮罩淡出，见 [窗口背景](frame-backdrop.md)。
- 磨砂先淡入，再由 `mp-panel` 让各列从左下工作区栏方向错峰进场，缩放原点对齐工作区行或折叠入口。收起时前景先退场，随后磨砂淡出。槽位独立于动画，供横向滚动和可见性测量。退场停止交互，中途重开保留列和当前位置。减少动态效果时即时开合。
- 点击遮罩或列间空白即可收起。一次点按的起点和终点都须落在同一处空白，面板内操作、跨越面板边缘的拖动和取消的触控手势保持展开。右下角的收起按钮和「关闭当前窗口」命令也可收起。裸 Esc 由筛选、确认框等内部控件处理，展开视图保持。
- 每列使用对应 workspaceId 的原调度会话、草稿、发信和重置。省略目标的划词插入定向写入活动工作区调度草稿。并排视图使用现有 `chat:*` 与 `agent:*` 链路；打开视图只装配会话，不产生模型调用。
- 至少一半位于横向视口内的并排列会写入已完成回复的已读水位。台前调度仅消费中央可见会话的未读回复。收起回到此前显示的单窗或工作台。工作区行也可直接打开对应单窗。

## 交互与边界

- 气泡只以 assistant 消息为来源，排除 `local`、`host`、用户输入、工具日志和思考片段。
- 单窗打开时仅消费当前工作区的未读。
- 单窗绑定左侧工作页并随虚拟屏胶片移动。磨砂向上延展到窗口顶边，顶栏下的工作面空白可点击关闭单窗。面板、应用顶栏和工作区切换入口保留各自的命中区。右侧 Git/文件页激活时，单窗随左页移出视口并移除磨砂遮罩。
- 工作区折叠时隐藏行的黄色「对话」按钮随行隐藏；展开后恢复各行标记。
- 多个悬浮卡不常驻，也不使用独立排序列；卡片只在当前鼠标行旁出现，纵向位置直接取工作区行坐标，窗口缩放、滚动和栈开合时重新测量，不因靠近底部而整卡上移。
- 全局看板仍用于 Worker 会话。调度回复气泡在看板展开时由既有面板层级覆盖策略处理，不生成额外看板卡片。
- `scheduler-status.json` 与 `scheduler:status` 仍服务后台状态语义；它们不再是调度入口的视觉来源。

并排面板状态的新增、筛选、分配和删除在用户操作时更新本地偏好；连续操作基于最新状态合并，持久化失败通过提示显示。

工作区行的回复预览在悬停延迟后显示，并在滚动或窗口尺寸变化时重算锚点；行卸载会取消待显示计时。工作区栈的动画计时可被连续操作替换，卸载时取消。安全面板的开合状态按当前调度工作区限定。

并排面板尺寸在拖动结束或整理操作时直接保存；可见列由交叉观察资源跟踪，只有显示、可见且已完成回复的工作区会标记已读。面板停用后忽略旧观察回调。

记忆子面板外点关闭会拦截同一轮点击，避免误触背景；再次点击恢复正常。确认弹窗内部操作不触发外点关闭，工作区切换会重置待拦截的点击状态。

调度面板作用域负责按展示工作区加载历史，并在概览可见或面板卸载时清除消息回退工作区。开面板或切区后，下一帧给输入框焦点并保留滚动位置，过期帧会取消。转写独立定位到上次阅读的消息或最新回复。

面板打开请求由当前 Store 的请求通道按工作区和用途传递；请求保持最新值，消费者挂载后可恢复，清除后不再投递。
