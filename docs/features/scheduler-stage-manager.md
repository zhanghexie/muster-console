# 工作区对话台前调度

从左栏「工作区」栈头展开「工作区对话」。右下角的「并排模式」和「台前调度」互斥，当前模式高亮。按另一项切换并恢复该模式已保存的宽高，再按当前项会恢复该模式所有会话的默认尺寸，保留面板顺序和草稿。进入台前调度时突出最后点过或键盘聚焦过的并排列。没有该记录时使用当前单窗或活动工作区，随后按工作区顺序取首个符合筛选的面板。筛选隐藏中央面板时，按同一规则选出可见面板。会话从窗口顶栏下方开始。

中央展示可操作的完整会话。左侧有少量会话时用单列大缩略图。会话增多时按视口的可用宽高和可见项目数，在一至三列中选择排布，优先让更多卡片完整显示。单张宽度在 104 至 336px 之间，与主面板留出 16 至 30px 的横向间距。常见桌面尺寸下可一屏容纳工作区上限的 16 个项目（1 个主会话加 15 张缩略图）。短窄窗口中按最小卡片宽度保留可读的工作区名称，放不下的卡片可继续纵向滚动。主面板的默认宽度最多 1240px。拖动右上角或聚焦手柄后按方向键可调整宽高，缩短高度时锚定可用区域底边。换焦后的中央面板也可调整，原面板再次回到中央时恢复自己的尺寸。只有一个可见会话时，默认占满会话区。选择并排模式会将此前中央列带入视口。[工作区管理](workspaces.md)

左侧实时缩略图等比显示完整会话画面。卡片左下角显示 28px 的工作区图标，名称紧邻图标右侧。名称过长时单行省略，悬浮提示显示全名。点按整张卡即可换到中央，键盘可用 Tab 和 Enter。会话较多时左列可纵向滚动，中央面板贴住视口。[工作区图标](workspace-icons.md)

模式存于窗口的 `sessionStorage`（`muster.schedulerOverviewStage.v1`），收起整个展开视图再打开仍沿用。并排和台前调度分别按工作区 ID 将尺寸保存到 `localStorage` 的 `muster.schedulerOverviewSizes.v1` 和 `muster.schedulerOverviewStageSizes.v1`。尺寸超出当前窗口时按可用空间显示，窗口变宽后可恢复保存值。台前调度更换的是中央会话，工作台的活动工作区由原切区入口管理。

长按左侧缩略图约 450 毫秒后可拖动排序，触屏可从名称标签发起。聚焦缩略图后按 Shift + ↑/↓ 可上下换位，多列时也可用 Shift + ←/→ 左右换位。缩略图按行排列，Tab 沿相同顺序访问。拖动时从视口边缘自动滚动，落点线标出目标位置，Esc 取消本次拖动。拖动与落位期间只显示被移动项的名称和徽章，落定后恢复全部标签。各缩略图按钮仍有自己的无障碍名称，中央会话保持聚焦。并排与台前共用窗口会话内的面板顺序，左栏工作区列表使用自己的顺序。[并排对话](scheduler-panel-entry.md#并排对话)

通过右下角收起按钮、空白处或「关闭当前窗口」命令退出展开视图。裸 Esc 保留展开视图和中央会话，筛选或确认框按各自的 Esc 操作处理。

## 渲染与数据流

| 入口 | 职责 |
|---|---|
| `src/renderer/src/panels/AgentFloat.tsx` | 展开入口、在场阶段和窗口内的布局偏好 |
| `src/renderer/src/panels/SchedulerOverview.tsx` | 右下角控制、按工作区 ID 保活的槽位、焦点与筛选、缩略图按钮 |
| `src/renderer/src/panels/schedulerStageThumbnails.ts` | 按容器宽高和可见缩略图数量计算列数、行数与等比卡片宽度 |
| `src/renderer/src/panels/SchedulerOverviewResize.tsx` | 并排列和台前中央面板的指针及键盘尺寸调整 |
| `src/renderer/src/panels/useSchedulerOverviewPresence.ts` | 磨砂与前景的分阶段开合及关闭时保留工作区快照 |
| `src/renderer/src/panels/useSchedulerOverviewReorder.ts` | 长按、指针捕获、拖动位移、边缘滚动和键盘排序 |
| `src/renderer/src/styles/float.css` | 并排轨道、左列缩略图与焦点面板网格、滚动和缩放样式 |
| `src/renderer/src/panels/schedulerOverviewStageMotion.ts` | 测量绘制矩形和目标槽位，提交布局后的 FLIP 补偿与取消 |
| `src/renderer/src/chatSurface/ChatSurfaceView.tsx` | 用 `transcriptActive` 为不可交互的活面板保留转写测量和贴底 |

缩略图以内层 `transform: scale()` 等比显示，比例为单张卡片宽度除以主面板的默认宽度。卡边使用 `--border-subtle` 和 `--radius-card`，投影复用 `--shadow-card`，拖起时用 `--shadow-pop`。完整会话留在同一槽位，退到左侧时设置 `inert` 并屏蔽指针，由覆盖整张缩略图的按钮接管点击。两种布局、排序和换焦保留草稿、阅读位置及专家会话。会话沿用 `chat:*` 加载及 `agent:*` 消息事件。在台前调度中，只有中央可见会话消费完成回复的未读水位。

## 动画

切换前读取各面板当下绘制的矩形。新布局提交后取消上一轮 CSS transition，按目标槽位进行平移与两轴缩放补偿，从原画面位置继续过渡。中央和缩略图根据各自目标槽位衔接，返回并排一次提交已保存的列宽高。排序时同一个槽位跟随指针，松手再移动 DOM 顺序并从当前位置平移落位。动效使用 `--dur-panel`、`--ease-standard`。展开时磨砂快速覆盖工作台，主面板、控制按钮和首张缩略图随即一起进场。其余缩略图沿用[并排对话](scheduler-panel-entry.md#并排对话)的错峰节奏，边框与标签跟随对应缩略图。收起时这些界面元素先退完，磨砂再淡出。减少动态效果时即时完成切换和开合。[窗口背景](frame-backdrop.md)

组件回归验证两种模式的尺寸独立、换焦、过场反转及减少动态效果。Electron 用例通过指针和键盘调整真实面板，并逐帧检查磨砂、框色衬底和前景的透明度。[组件回归](../../test/unit/scheduler-overview.spec.tsx) · [Electron 回归](../../test/e2e/scheduler-overview-layout.spec.ts)
