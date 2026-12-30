# 全局看板（跨工作区会话与代办看板）

## 代办（TODO）：只保存任务，不创建会话

`NewTaskDialog` 的普通新建入口（左栏、看板、服务页、分屏入口）提供「添加代办」。名称和任务正文保留原文、换行及首尾空白，同时保存所选工作区/源目录、GUI 或 CLI、Harness、模型/权限选项与隔离范围。正文或附件至少有一项即可保存，不依赖 Worker 可用、目录预检或模型发现；交接与定时任务编辑不提供此入口。目录预检失败或返回无效结果时保留草稿，显示原因与重试入口，阻止启动但不阻止保存代办；Git 状态未知（`dirty: null`）仍可继续。

代办（TODO）是独立数据，不进入 `SessionMeta`、`sessions:changed`、左栏会话树或会话计数，不拉起运行时、不产生提醒或「等你处理」通知。代办放在「工作概览」旁的独立入口。状态视图中新增代办会切到该入口，已过滤掉代办时保留原筛选。代办按工作区分组，遵循当前过滤菜单；仅附件的任务也可保存。自由视图把同一集合投影为代办节点，复用布局、拖动、选集、分组、缩放和自动布局，不提供 Fork/交接把手。任务全文保存在独立集合，状态与自由视图共用 `BoardTodoCard`，按 Markdown 显示名称与正文。正文最多展示两行，溢出显示省略号。

双击状态列卡片或自由节点打开原 `NewTaskDialog`，恢复名称、正文、附件和设置；状态卡片与画布卡片也可聚焦后用 Enter/Space 编辑。「保存代办」更新原 ID；取消不写入；「删除代办」仅删除该代办。点击「开始任务」仍走原派活管线，成功创建会话或进入队列后才移除代办；启动失败保留。若启动已接受但代办清理失败，显示错误并禁用当前弹窗的重复启动，可再点删除代办重试清理。由画布打开后启动的会话沿用代办的落点。

关键文件与数据流：

- `shared/boardTodo.ts`：代办（TODO）与任务表单设置类型；代办不增加看板生命周期枚举。
- `main/boardTodoStore.ts`：`<userData>/board-todos.json`，每次事务先读现有数据，复用 `atomicJson` 原子替换。附件先写入独立的不可变版本文件，再更新代办索引。更新成功或删除后清理旧版本。单条表单元数据限制 256,000 个 JSON 字符。
- `main/ipc/boardTodos.ts` → preload `boardTodos.list/loadAttachments/save/delete` → `boardTodos:changed`：主进程保存成功后通知看板重新读取摘要；编辑代办时凭 ID 和版本取回附件。
- `panels/useBoardTodos.ts`：初次读取、变更订阅、取消过期请求与可见错误；初次读取完成后才挂载画布，避免把尚未读入的代办位置误修剪。
- `panels/BoardPanel.tsx` / `BoardTodoCard.tsx`：状态列、工作区/面板多选过滤、双击编辑与独立卡片；画布传入代办的 `items` / `aliveIds` / `zones`，过滤不会修剪隐藏节点的位置。任务弹窗打开期间暂停画布手势，避免捕获后的双击误触空白新建。
- `components/NewTaskDialog.tsx` / `useWorktreeSelection.ts`：保存/恢复表单、恢复隔离范围；范围失效必须重选才能启动。

自动化证据：`test/unit/new-task-todo.spec.tsx`、`board-todos.spec.tsx`、`node-main/board-todo-store.spec.ts`；真实主进程/预加载桥/渲染链路与进程重启验收为 `test/e2e/board-todos.spec.ts`。均不调用真实模型。历史代办流程在 Windows 上验证过；本次带附件保存及重启恢复已在 macOS Electron 验证。代办不跨机器同步；工作区关闭后保留代办，源目录不可用时可继续保存文本，但启动仍受现有目录校验约束。

> 默认概览按下一步分三列。状态与自由画布共用会话判定，在主视图区内切换。
> 代码主入口：`src/renderer/src/panels/GlobalBoard.tsx`、`src/renderer/src/panels/BoardPanel.tsx`  
> 关联：状态来源见 [看板状态](board-status.md)，主题与排版见 `src/renderer/src/styles/board.css`，已读记录见 `panels/needsReadStore.ts`，自由画布见 [board-free-view.md](board-free-view.md)。

---

## 1. 功能与入口

自由视图将 [Fork 时间线](board-free-view.md#fork-时间线)直接画在连线上。同一出端的分叉点按子会话创建时刻从左到右排列。悬停查看完整时间与两端名称，点击圆点打开原会话，滚动到分叉消息并聚焦，点击时间或线条选中分支。手动布局保留原位，点击「自动布局」可展开分支。

看板卡片聚焦任务名称、会话状态与最近回复，不展示 Worker 的模型路由摘要、指定档位或尝试详情折叠块。状态列取消向 `BoardCard` 传入 `workerRouting`，自由视图同样不增加路由展示。路由状态、模型及尝试记录继续保存在会话元数据，并由 `sessions.observe` 的 routing / routeAttempts 提供诊断；派活和故障后继行为不受影响。组件回归 `test/unit/board-worker-routing.spec.tsx` 从完整会话元数据渲染状态卡，验证路由内容消失而状态和回复保留。

状态与自由视图的会话卡片共用内联重命名输入框。Enter 和 Escape 在输入法组合期间交给候选操作，输入框检查原生 `isComposing` 与 `keyCode === 229`。普通 Enter 或失焦通过 `sessions:rename` 保存，普通 Escape 取消。组件回归见 `test/unit/free-canvas-rename.spec.tsx` 和 `test/unit/frontend-ime-actions.spec.tsx`。

GUI 会话记录写失败时显示「需要恢复」，卡片说明存储原因和处理建议。自由视图沿用同一判断。打开会话可查看转写和续作入口。

Worker 的交付、核验与返工仍使用[会话邮箱](session-mailbox.md)和版本记录。卡片直接显示任务状态和下一步操作，不展示交付信件或读取信件正文。未读、未回信或代理间提问本身都不构成人工待办。

待核验、待调度处理、核验中、检查未通过、调度已核验和待合入的未归档版本化任务直接显示状态与摘要，卡片保留工作区来源。必需检查未通过时优先显示失败数量和对应原因。只有缺少核验依据时才以缺项为主。点击卡片或用键盘激活标题进入原会话。完整检查明细在验收时按需读取。执行失败仍有「查看原因」入口。

全局看板只收顶层工作会话。子代理和孙代理保留在左栏父子树。Shell、调度入口和定时任务不单独占列。入口判断为 `isGlobalBoardSession`，再排除 `isWorkflowBoardSession`。

默认打开「工作概览」，三个主列各自滚动。每个工作会话在概览中只计一次。工作区名称在卡片底部，单工作区过滤时省略重复名称。

| 入口 | 计数与顺序 |
| --- | --- |
| 等你处理 | 一张卡对应一个会话。按最近截止时间优先，随后处理阻塞请求、需要决定的交付和验收。另标未读数、其他请求数和到期时间。只看等你可单列聚焦 |
| 进行中 | 顶层会话数加已接收且仍未登记的队列项。显示执行和等待数量，未登记的项按工作区合并显示，登记后自动让位给实体会话 |
| 最近结果 | 以本版结果时间倒序，七天内首屏五项，可查看全部或收起。已归档成果仍可见，打开不会恢复或重启执行 |
| 需核对 | 有异常才在概览上方显示首项和总数，点「逐项查看」进入按工作区分组的列表 |
| 代办、其他会话、归档 | 独立入口按工作区分组并可折叠。其他会话含空闲、搁置、停止跟踪和较早的未归档结果。新请求或新任务会按事实重新归类 |

工具栏集中为一行，标题居左，「状态｜自由」切换器几何居中，过滤和新建图标按钮居右。过滤弹层与调度并排视图共用复选框行和浮层材质。工作流 Worker 由派活元数据和保留运行的会话关联识别，仅在所属工作流展示。状态列、自由画布、归档、计数和「等你处理」探出均排除此类会话，已有看板布局的旧可见性偏好会被忽略。

工作区行显示复选框和名称。面板行沿用各列的颜色圆点，可选等你处理、进行中、最近结果、需核对、代办、其他会话和归档。两组可独立多选，分别提供「当前工作区」「全选工作区」和「全选面板」。弹层在可用空间内滚动，Esc 收起后焦点回到过滤图标。筛选项偏离默认值时，过滤按钮高亮。

「当前工作区」让状态和自由视图中的会话与代办跟随激活工作区。`freeViewStore` 只保存跟随模式（`filterActiveWorkspace: true`），不锁定当时的 ID；重启后按当时的激活工作区过滤。勾选具体工作区则保存固定集合，即便只勾了当前工作区也不会跟随，菜单只在跟随模式下选中该快捷项。「全选工作区」清除这两种限制，不影响面板筛选。旧版已存为固定单选的范围仍按固定集合处理；要改为跟随，请重新点一次「当前工作区」。

[首次设置的工作台导览](first-run.md)先指向顶栏的「全局看板」，同时介绍鼠标中键和当前 `globalBoard.toggle` 快捷键。快捷键标签通过 `useChordLabel` 跟随用户改绑和平台格式；未绑定时保留中键提示，并引导到「设置 → 快捷键」配置。打开后将提示移至「状态｜自由」切换器，可操作真实视图。离开该导览步骤时收起看板。

切换器沿用控件小圆角和中性明暗反色。左右方向键可切换视图，输入态与看板外焦点由各自控件处理。顶部工具栏固定 60px，两视图共用，窄容器的管理动作横向滚动。「新建」打开 `NewTaskDialog`，可添加代办、派活或打开空会话。若当前在自由视图，新节点落在画布取景点，双击空白时沿用双击点。

**工作面与主题**：全局看板外壳、工具栏、列底和底栏共用 `surface-board-column`（直接复用会话区域 `surface-canvas`），外壳描边使用与会话区域同源的 `surface-edge`，不再绑定 App 的 `surface-frame`；状态列保持实底以遮住通知 Beam，但不画独立轮廓或投影，视觉上融入同一工作面。自由画布沿用此底色，不再绘制内层圆角或轮廓，与状态视图一样呈现连续工作面；自由视口取消左右留白，放大后在面板两侧内缘裁切，相机逻辑不变。主题解析器保留会话 canvas 作为看板底色，卡片独立派生：先从已经过工作区染色的 canvas 向主题 ink 轻混（深色 2.5%、浅色 4%），深色卡片再向 ink 混入 4%，浅色卡片向 canvas 回混 85%。`surface-board-card` 不再复用 input。卡片普通边框、轻量 hover/pressed、文字、状态、焦点均由 resolver 配对生成，支持自定义主题与工作区色开关，不新增可编辑主题字段。当前会话以卡片左侧短中性色标记，不改变卡片底色和边框；自由画布的节点选中仍使用 `board-card-border-focus`。未读用标题字重和圆点提示，不再叠黄色整圈边框。

**看板外壳裁切**：Beam 根容器 `.g-board-peek-beam[data-beam]` 使用 `overflow: clip` 覆盖库的 `overflow: hidden`。隐藏自由视图向右平移时会扩大 overflow 范围；允许程序化滚动的 hidden 容器可能被控件聚焦带到右侧，使整个状态页移出视口。clip 保持相同裁切且禁止此类滚动。真实 Electron 用例断言添加代办 后卡片仍在可视区域内。

**布局与列内滚动**。概览使用等宽网格，左右留白和列间距各 20px。每列有独立的 `BoardColumnScroll`。宽度不足时允许横向滚动，容器小于 530px 时改为纵向依次阅读。其他会话、归档、需核对和代办才使用可折叠的工作区标题。范围切换使用 `BoardPage` 与 `usePresence`、`xfade`，退出页禁用交互。

**卡片与左栏**共用 `SessionRowContent`、`SessionRailContent`。状态图标、会话名、状态、相对时间在首行。标题过窄时看板允许长状态另起一行。悬停时可见 Harness 和归档工具。卡片优先显示当前请求、必需检查的缺项、合入数量或故障原因，其次显示进度或回复摘要。操作按钮与标题都支持键盘触发。

**卡片 Markdown 预览**。标题、当前问题、进度、回复和验收说明复用 [MarkdownPreview](../../src/renderer/src/components/MarkdownBody.tsx)。普通短文本直接显示，单个字段最多取前 2048 个 UTF-16 码元参与预览。渲染沿用正文的中文强调、GFM 和数学定界符，[共享转换](../../src/shared/markdownPreview.ts)把标题压成加粗，保留强调、删除线、任务勾选状态和行内代码，表格按行拼接，公式和代码块显示为行内源码。卡片只显示链接文字和图片说明，不嵌入可操作控件。正文最多两行，点击仍进入原会话。编辑时载入原文。

归档卡片显示 worktree 清理中、已清理或有保留项。可从详情打开目录和安全重试，悬浮垃圾桶和右键都先预览永久删除范围。失败时展示具体原因。未登记但仍存在的任务目录可从失败弹窗选择强制删除，经准确路径预览和单独确认后执行。仅从删除会话进入时，强制删除目录后才重新打开会话删除确认。安全检查与保留分支规则见 [隔离 worktree](isolate-worktree.md#4-创建删除与归档收尾)。

待验收时「查看交付」打开确认框。右键还可验收、打回重做或稍后验收。选择「稍后验收」会将本版收进其他会话。在其他会话可重新打开交付。停止跟踪或标记已处理走原归档流程，不记作验收。

开关途径（顶栏按钮 / 中键 / 快捷键三种触发 + 收起路径）：

- 顶栏设置按钮旁「全局看板」图标钮（`IconBoard`，toggle，`aria-pressed`；2026-10-07 报单①a 由工作区胶囊右侧文字钮改来）；快捷键写在按钮 `title` 悬浮提示里（默认 `Ctrl+Shift+G`，设置里可改）。
- **鼠标中键**：应用内任意位置按下即开 / 关（toggle 语义，看板内点中键也是关）。
- **快捷键** `globalBoard.toggle`（默认 Ctrl+Shift+G）：见 [keybindings.md](keybindings.md)。
- Esc（`overlay.close`，可改绑）、**点面板外空白**收起——点外时若仍有未压制的 needsYou 项则**收回到探出条**（通知还在，全部恢复才彻底消失），否则完全隐藏；探出态点外不响应（提醒不能被顺手点掉）。
- **「等你处理」探出**：参与提醒的会话进入 needsYou 区后，面板从窗口顶缘探出与普通底栏同高的 28px 薄边，上下轻浮并叠加 Libraries.dev 的 `border-beam` 提醒。底栏与普通态完全共用数量摘要，不轮播具体会话、不直接跳转或标记已读；没有右侧下拉箭头。探出时 `.g-board-peek-trigger` 以透明的原生按钮覆盖整张 sheet，文字、两侧和中间留白等所有露出区域都统一请求展开，支持 Enter/Space；被覆盖的 `.g-board-content` 设 inert/aria-hidden，隐藏卡片与工具栏不可被键盘或指针激活，展开后恢复。顶栏图标、中键和快捷键仍可开关，悬停不会自动展开。面板文字 `user-select: none`，圆角沿用 `--radius-modal` 与全局超椭圆。

  Beam 直接包裹真实 BoardPanel 内容；首次 presence 实际挂载后保留唯一光效外壳与样式，不在应用启动预挂。完整退场后外壳 hidden/inert/aria-hidden，显式 display:none，strength=0 且无装饰循环；BoardPanel 仍按 presence.mounted 挂卸，退场中重开保留原业务状态，完整关闭后销毁业务内容、重开重新初始化。仅在通知探出且 presence 落定后通过 data-board-beam-active 启用装饰，参数集中在 `GlobalBoard.tsx` 的 `PEEK_BEAM_PROPS`：`size=line`、`colorVariant=colorful`、`strength=1`、`brightness=1.4`、`saturation=1.8`、`glowSize=1.5`，底边流动周期取 `MOTION.breathMs * 1.5`（默认 2.7 秒）。通过库的实例 `css` 扩展将光效层横向宽度放大 1.6 倍：根层保存动态 `--beam-w-{id}` 到 `--board-beam-base-width`，描边/内光/光晕继承计算值后乘 `--board-beam-width-scale`，保留原有宽窄变化与位置动画；这调的是光带本身，`glowSize` 仍控制模糊范围。显式固定库 line 默认内部 `borderRadius=16`，禁用 children 自动半径探测，避免卸掉 BoardPanel 后读取 bloom 并重写样式；真实根/伪层/bloom 圆角与裁剪继续由 CSS 继承 `--radius-modal`，不由该内部默认值决定。line 模式不启动库 pulse 专用 JS RAF。为避免 line 自带的白色光芯/中性内阴影被高亮放大后冲淡彩色，描边和柔光使用实例彩色渐变，移除中性内阴影，彩色层倍率为 stroke=3、inner=2.4、bloom=0.6；不靠整体增亮来提高显眼度。这是代码参数，设置页未新增控件。Beam 容器为完整面板内容高度（sheet 内缘），继承整张面板的圆角，光效随整张面板浮动；不再添加空 span 或单独的底栏光效块。只有装饰伪元素/光晕不命中指针，透明触发层在装饰之上；实际内容展开后照常交互。主题通过 `subscribeAppearance/getResolvedAppearance` 跟随应用实际外观，不跟随系统主题猜测。上下浮动采用 `--peek-bob=20px` 和 `--peek-breath=calc(var(--dur-breath) * 1.75)`（默认 3.15 秒），底栏自身高度不变，浮动时整个 sheet 多探出最多 20px（最大露出 48px）。展开、提醒消失或退场立即关闭装饰和全部循环，BoardPanel 保持挂载直到整体 presence 卸载，之后只保留隐藏外壳与样式；hover/focus-visible 同时暂停浮动与 Beam 的流动/边缘/呼吸/闪光与颜色动画，光效淡入仍完成。暂停浮动选择器必须覆盖 bob 动画 shorthand 的优先级；line 根有六条动画，暂停列表的前五项为 paused、最后的淡入为 running。不能用库的 `active=false` 实现暂停（该版本实际会淡出）。减少动态时关闭浮动和 Beam 动画，只隐藏伪元素/光晕，绝不隐藏包住实际内容的 Beam 容器；数量摘要、展开后的面板内容和入口保持可用。开合继续用原 `usePresence` 与 token transition。颜色绘制回归命令 `node test/global-board-beam-color-visual.mjs`（2026-11-29 随发布前套件瘦身退役，仅存历史结论） 使用真实生产组件、mock IPC、深浅主题及两种宽度，比较三个动画相位与无光效基准的实际像素，断言明显彩色像素占比，并以灰度负控防止仅检查 colorful 配置；同一浏览器用例还验证各层真实圆角跟随 token、完整关闭无内容/焦点/运行动画、重新打开业务子树重建，以及 Beam/style 身份与样式文本全程不变。

  光效层级由低到高为 sheet 底板、Beam 装饰、看板纸面与卡片、透明点击入口。Beam 容器通过 `isolation: isolate` 建立局部层叠上下文，装饰层使用 z-index 0；其内部的 `.board-panel`、`.board-grid`、`.board-free-body` 仅在此容器下透出底板，列纸面、自由画布和会话卡片保留不透明背景，自然遮住经过的彩光，其他 BoardPanel 使用场景的底色不变。`board-beam-color` 视觉回归还对同一动画帧开关光效，逐像素确认露出的列纸面内部完全不变、底板仍有彩色光带。

共享时钟每五秒推进显示状态。没有新广播时，启动超过 90 秒无信号进入需核对，不计作未读人工请求。

探出的**持续语义**：只要还有**未读**的 needsYou 项目就一直探出——展开、关闭看板都不打断提醒，关闭后若仍有未读项探条自动回来，全部已读才收回；Esc 显式收起后压到下一个新 needsYou 边沿再探出；启动存量不触发（对齐 notify 门闩）。独立磨砂层随展开状态淡入淡出，探条稳定后只显示面板露出的部分，工作台保持可交互。

**已读与待办**。跳转到会话页时 `jumpToSession` 或 `sessions:reveal` 标记已读，点开看板、展开列表或打开验收弹窗不会代答。`useBoardNeedsEdges` 追踪状态、有效请求 ID 集合及交付版本或完成回复 ID。相同请求下的时间戳、进度文字变化不清除已读。新的待答请求会重新提醒。手动标为未读只改提醒。已读的待办继续留在「等你处理」。

呈现为顶栏下方的居中浮层，高 84vh、顶边 72px。宽度优先 75vw、最小 760px，受窗口两侧各 16px 约束。标题工具栏为 grid `minmax(0,1fr) auto minmax(0,1fr)`：标题居左、状态/自由切换器同行几何居中（两侧列严格等宽），过滤与管理动作统一右对齐，关闭按钮已移除；窄容器内动作横向滚动，固定工具栏高度不变；三列最小 220px，展开归档后在网格内部横向滚动，面板不向外溢出。面板用 `usePresence` + `mp-panel-fly` 保持实底滑动，后方 `mp-scrim` 独立跟随展开状态，两层过渡均可中途反向。探出态与展开态共用待处理/未读数量摘要，底栏高度与内容不随状态变化。

点外关闭用 document `pointerdown` 捕获 + 豁免（AgentFloat 同款）：只认左键；先问 `isInsideOverlay`（portal 浮层根，见 [keybindings.md](keybindings.md)），再豁免 `.g-board-sheet`（面板自身）与 `.modal-mask` / `.app-confirm-mask` / `.new-task-overlay` / `.ctx-menu` / `.quick-open-mask` / `.chrome-gboard-btn`（顶栏切换入口）。外壳和磨砂层透传指针，展开态顶栏仍可点击。点「全局看板」直接切换，点其余顶栏按钮会先关看板再执行。

---

点击卡片进入原会话。审批、问题和恢复分别指向原操作位置，卡片不直接批准工具。验收预览、确认和退回由 `boardAcceptance.tsx` 及打回弹窗负责，提交失败保留可核对的错误信息。

### 人工验收与交付版本

- 普通 Worker 带 `workerDelivery.deliveryRef` 时，选择验收先调用 `sessions:deliveryPreview({sessionId, deliveryRef})`。沿用 `AppConfirmDialog` 显示交付轮次、实际动作与逐项检查结果。无逐项条件时明确标注。隔离任务逐仓列出仓库、源分支及提交、目标分支及提交。预览尚未完成、版本不符、缺少合入预览引用时不能确认。取消后迟到的预览不会重开窗口。
- 必需机检项失败或未核验时禁止通过，建议项单独提示。人工条件在同一确认框选择宿主列出的依据并填写理由。提交时只传条件 ID、依据引用和判断理由。强制跳过维度门另填原因，仍须满足其他必需项。
- `sessions:review` 绑定预览时的交付引用，隔离合入额外传 `previewRef`。主进程在执行前复查资格、证据与候选，过期须重新打开验收。维度门打回沿用原有意见框，提交原交付版本。右键标记完成并归档通过 `sessions:markProcessed(id, confirmed, deliveryRef)`，中断确认沿用原版本。批量入口 `sessions:completeAndArchive` 支持按会话传 `deliveryRefs`，没有新增看板按钮。
- 无交付版本的会话沿用普通验收确认。新验收记录保存可信调用者，合入同时记录目标数与逐仓结果。历史记录无法区分操作者时不补绿色。仅要求调度核验的交付进入中性结果，明确需要人验收时仍进入「等你处理」。列表不预先扫描仓库。

回归见 [看板验收](../../test/unit/board-review.spec.tsx)、[维度门](../../test/unit/board-dimension-gate.spec.tsx)、[真实桌面 IPC](../../test/e2e/global-board-status.spec.ts)。

## 2. 关键文件

看板卡片、工具、提示与新建任务弹窗使用共享颜色角色；每个 board-card/raised/overlay 表面及选中态只在自身范围绑定对应前景。当前选择与业务状态分开，中性填充标识选择，状态用共享胶囊表达；自由画布的数据连线与笔记语义继续保留。字体、布局、卡片动作和 presence 流程不因配色迁移改变。

| 文件 | 职责 |
|------|------|
| `src/renderer/src/panels/GlobalBoard.tsx` | usePresence 浮层；needsYou 边沿、启动存量/Esc 压制；探出区域整条点击或键盘展开，隐藏内容 inert |
| `src/renderer/src/panels/globalBoardPeek.ts` | （已删）原探出态悬停唤出判定；随悬停展开一起下线（2026-10-07 报单①b） |
| `src/renderer/src/panels/BoardPanel.tsx`、`boardCardCopy.ts` | 共享分组、屏幕范围、工作区筛选、卡片说明与操作，独立入口按工作区分组 |
| `src/renderer/src/panels/BoardColumnScroll.tsx` | 无可见滚动条的原生列内滚动；可聚焦且带列名称 |
| `src/renderer/src/panels/BoardStatusTicker.tsx` / `boardClock.ts` | 两态共用数量摘要，无轮播与会话跳转；单一 5 秒时钟驱动时间与无信号边沿，关闭时仍有效 |
| `src/renderer/src/components/boardAcceptance.tsx` / `src/shared/deliveryReview.ts` | 人工验收预览、判断表单、冻结交付与合入版本的 IPC 参数 |
| `src/renderer/src/panels/BoardCard.tsx` | memo 卡片；复用会话行及归档按钮；待验收摘要 `review*` 原始值 prop；`needsUnread` |
| `src/renderer/src/sessionJump.ts` | 跳转会话唯一入口 `jumpToSession` + `subscribeRevealNeedsRead`（主进程 reveal 已读兜底） |
| `src/renderer/src/panels/needsReadStore.ts` | 「等你处理」已读记录（模块级小 store + `useSyncExternalStore`）：`markNeedsRead` / `markNeedsUnread`（新边沿）/ `retainNeedsRead`（修剪）；落 `muster.needs-read.v1`；订阅方 GlobalBoard（探出）与 BoardPanel（底栏未读数 + 卡片/列头已读观感） |
| `src/renderer/src/components/ChromeBar.tsx` | 顶栏入口按钮（props `globalBoardOpen` / `onToggleGlobalBoard`） |
| `src/renderer/src/App.tsx` | `globalBoardOpen` state；document 中键监听（挂一次）；`sessions:reveal` 只切页/收板（已读不在此）；渲染 `<GlobalBoard>` |
| `styles/board.css` | `.g-board-overlay` / `.g-board-sheet` + presence transition / `.board-card-ws` 徽标 / `.is-needs-unread` `.is-needs-read` 已读观感 |
| `styles/chrome.css` | `.chrome-gboard*` 入口按钮 |

---

## 3. 数据流 / IPC

`sessions:list` 与 `sessions:changed` 返回开放工作区会话和 `boardQueues`。`sessions:changed` 包含实时请求、门状态和核验中的派生字段。`StoreProvider` 复用内容不变的会话引用。工作区和面板过滤只影响渲染，不改 IPC、不修剪画布位置。代办沿用独立 IPC，调度回复仍由左栏 `SchedulerReplyBubble` 订阅。

点卡片跳转会话（`BoardPanel.select` → `jumpToSession`）：

```text
跨工作区卡片 → 同帧并行启动：
              1) onClose()（看板 200ms 平滑退场动画立即开始）
              2) WorkspaceTransit arm → to-skel（360ms 工作区滑动过场，命中布局缓存 0ms 同步启动）
              3) sessions.prepareJump(id)（后台只读预热冷 GUI 会话历史，不改当前可见工作区）
            → 骨架盖满后单次 workspaces:switch(wsId, { targetSessionId: id })：
              主进程跳过冗余全仓 watcher 同步，原子选中目标会话并附带会话快照 + 发 sessions:reveal
            → StoreProvider 直接消费回执快照（免二次 sessions:list），骨架淡出（160ms）
            → markNeedsRead(id)（切区成功后；若旧协议未返回 targetSessionActivated 则回落 sessions.select）
```

同工作区卡片跳过第一步。渲染层跳转（左栏 / 看板卡片 / 命令面板 / 回放）都走 `jumpToSession`；系统通知点击走 main `sessions.select` → reveal → StoreProvider 兜底。带版本的验收先读 `sessions:deliveryPreview`。决定通过 `sessions:review` 提交，右键「标记完成并归档」走 `sessions:markProcessed`。右键菜单（标记完成〔或取消完成标记〕 / 归档 / 强制重启 / 放弃 worktree / 删除〔仅归档态〕）走 `sessions:setPhase`（source=user）/ `setArchived`（未完成的隔离会话先弹归档确认，见 isolate-worktree.md）/ `respawn` / `close` / `discardWorktree`，与左栏同一套分流逻辑（`useArchiveFlow`）；卡片与左栏共用的归档按钮通过 `archiveFromCard` 查会话后分流。

左上角热区已于 2026-09-25 移除（老是误触；旧实现是盖在窗口左上角的 no-drag L 形 + 驻留 280ms 自动展开，恢复参考 git 历史）。

中键监听：App 挂 `document mousedown`，`e.button === 1` → `preventDefault()`（顺带禁掉中键自动滚动）+ toggle。

**关闭工作区**：会话登记和历史保留，关闭的工作区及会话从看板隐藏。重开原管理目录恢复原工作区身份。启动清理仅移除没有任何已打开或已关闭工作区登记的孤儿。

---

## 4. 与左栏 / 实用功能的关系

项目看板（左栏「实用功能 → 项目看板」、`utility.board` / Ctrl+Shift+B、CenterPanel `'board'` 分支、`BoardPanel` workspace 变体）已移除。会话状态只通过本全局看板查看；当前工作区子集用工具栏过滤菜单（工作区与面板多选，并提供当前工作区、全选工作区、全选面板快捷入口），不要再做一个中栏 utility 面板。

---

## 5. 已知边界

- **扩展面板内中键无效**：扩展面板是沙箱 iframe（无 `allow-same-origin`），iframe 内部事件不冒泡到父文档，该区域内中键不触发开关（浏览器安全限制）。
- **探出入口层级**：`.g-board-peek-trigger` 使用 `--z-overlay`，高于 `board-utility-panel` 的 `--z-sticky`，覆盖浮动时的全部可见区域；内容层保持挂载但 inert，避免隐藏控件被激活。
- **已读语义的边界**：Esc 压制只是暂时不探出，未读项在展开时仍会计入未读摘要（点开看过才算已读）；跨工作区跳转失败（switchWorkspace 被拒）`jumpToSession` 不标已读、也不 select；仅打开看板浏览「等你处理」列而不点进会话，探条收起后仍会回来。**搁置**（`reviewDeferred`）的需要你卡片仍在列内，但不进探出提醒与底栏未读计数。
- **层级**：浮层 `z-index: var(--z-menu)`（200，与 QuickOpen 同档）——高于 modal（100）、低于 confirm（300）；确认类弹窗与**新建任务对话框**（`.new-task-overlay` 用 `--z-confirm`）压在看板上。右键菜单 `.ctx-menu` 用 `calc(var(--z-menu) + 1)`，否则与看板同档时 Electron 命中测试会落到 `will-change:transform` 的 sheet 上，菜单看得见但点项等于点外关闭。展开态 overlay 让开顶栏后，点顶栏非「全局看板」按钮会关看板（点外关闭），再执行该按钮。点新建对话框或其通过 `data-overlay-root` 标记的选择器浮层不关看板。
- **原生标题栏命中**：`.g-board-sheet` 必须设置 `-webkit-app-region: no-drag`。通知条位于窗口顶部，覆盖 `.chrome-bar` 的拖动矩形；Electron 原生拖动命中独立于 DOM 层级，只增加透明按钮或提高 z-index 无法排除标题栏吞点击。2026-10-16 在生产组件与 mock IPC 的隔离 Electron 原生窗口中，使用 Windows 真实鼠标对照：移除该声明时中部点击后仍为 peek，加回后相同位置进入 open，未读数保持；`global-board-peek-bob-css.mjs` 守该原生排除规则，组件回归另守整条点击/键盘/已读语义。Chromium/CDP 点击单独通过不能替代这层验证。
- 浮层必须渲染在 **App 根层级**：`.h-strip` 的 `transform` 会劫持内部 fixed 定位的坐标系（同 ContextMenu 的 portal 理由）。

---

## 6. 列表布局

没有工作会话时，进行中列以 `.ui-empty.board-empty` 展示品牌图标与两段引导，按内容自然撑开高度，并保留列内原生滚动。不能复用左栏的 `.session-empty`：该类专用于固定 38px 高的单行占位，会把看板的 56px 图标与多行文字压缩裁切。组件回归见 `test/unit/board-workspace-groups.spec.tsx`，实际几何与裁切由真实 Electron 空看板场景验证。

状态列容器 board-column 不叠加额外内边距，列表内部留白取左侧工作会话列表的 left-pad-x（默认 9px），卡片间距也取相同的 left-pad-x（默认 9px），给内部列表留出呼吸空间。

滚动条横向位置由列表内边距、列容器内边距和 12px 点击轨道共同计算，使 4px 可见滑块位于卡片右缘与容器外缘之间的正中。

列表滚动视口 board-column-body 的留白走自身 padding（左右和下方共用 board-list-inset=left-pad-x）。留白必须在裁切区内：滚动容器沿 padding box 裁切墨迹，外侧 margin 会把卡片投影在 body 边缘切平（底部阴影两端直线截断、侧影消失），padding 方案滚动中位置不变。裁剪圆角为 radius-card 减列表留白。

`.board-grid` 保持卡片与固定列头的留白。窄屏下滚动由网格承接，完整状态可以换行，卡片操作保持可见。

## 外壳主题色边缘

.g-board-sheet 的边框使用 resolver 派生的 frame-edge，与 surface-frame 配对；启用工作区色时边缘轻染同色，关闭时回中性。列容器仍使用同源 material-rim，不影响焦点/状态边和通知 Beam。验证见 test/global-board-edge-visual.mjs（2026-11-29 随发布前套件瘦身退役，仅存历史结论）。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D04-D05.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 顶层会话按「等你处理、进行中、最近结果」呈现，代办、其他会话、归档分别查阅。
- 模型文字可以解释进度。展示位置由请求、实际执行和交付事实决定。进入会话才算阅读，剩余的未读请求继续提示。
- 明确不做：代理邮箱不参与人类待办判定（未答复/未读邮件不产生问题、不阻止验收——D02 定稿）；探出条不轮播具体会话、不直接跳转、不标已读（要看细节必须展开）；子代理不进看板列/自由视图/布局存活集合/统计/探出；左上角热区已删（误触教训）不复活；扩展面板沙箱 iframe 内中键无效（浏览器安全限制）。
- 歧义点：子代理/孙代理不进看板是长期口径吗：A=长期（看板=顶层工作会话全景，层级细节走左栏树；review 不把「看板看不到子代理」当 finding）／B=未来加层级视图（卡片可展开子代理状态）。推荐 A——口径刚于 2026-10-20 统一并全链共用，改口径波及 isGlobalBoardSession 全部消费方。

主题与布局试看验证使用 `node test/board-surfaces-visual.mjs`（2026-11-29 随发布前套件瘦身退役，仅存历史结论）。测试加载生产 GlobalBoard 与主题发布函数，模拟 IPC，覆盖深浅主题、1920/780 窗口下不同卡片宽度的两行正文、工作区染色、自定义 canvas 种子及切回原主题。截图在 `.tmp/ui-captures/board-surfaces/`。

看板代办列表按变更事件刷新；较早查询迟到时不会覆盖新列表，读取失败保留上次已加载的数据与布局。

会话卡片进入重命名时，可见视图的输入框聚焦并全选原名称。继续输入时保留用户的光标和选区。

看板提醒边沿由专用资源在会话快照提交后协调已读记录：初始空列表不修剪记录，新状态边沿重新标记未读。画布交接草稿由看板持有，关闭任务窗口或看板卸载时取消，避免重复清理。
