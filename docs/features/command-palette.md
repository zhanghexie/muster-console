# 命令面板（Command Palette）

> 状态：实现说明，2026-10-01：文件/内容查询已贯穿多源根身份。普通多根创建入口仍待后续阶段开放。
> 代码主入口：`src/shared/commandPalette.ts`、`src/renderer/src/components/QuickOpen.tsx`、`src/renderer/src/App.tsx`

## 功能职责

Ctrl+P 打开分类万能搜（页签切换，不是多种互斥浮层）：

| 页签 | 内容 |
|------|------|
| 全部 | 空查询列出工作区和会话。有字时追加书签、面板、已开标签、命令、设置项和文件路径 |
| 会话 | 跨工作区的未归档会话 |
| 工作区 | 已打开工作区 |
| 文件 | 当前工作区全部登记源根的**路径**（每根模糊排序后交错取 40 条） |
| 内容 | 当前工作区登记源根的文件正文（ripgrep，`fs.searchFiles`）；空查询不搜 |
| 命令 | 快捷键目录 |
| 设置 | 设置页、分组、字段（含主题色盘项）。空查询列出目录。桌面端的「设备与连接」可通过 SSH、SFTP 或查找工作区定位[远程工作区](ssh-workspaces.md)，通过执行设备、允许接收任务或本机并发上限定位[跨设备调度](device-dispatch.md)，网页端过滤 `desktopOnly` 项 |
| 书签 | 内置浏览器书签，按名称、网址、描述和文件夹搜索。默认为当前工作区，可切到「所有工作区」 |
| 面板 | 定时任务、用量、记忆中心、扩展管理、调度、运行监视器、可用工作流和已启用扩展 |
| 已打开 | 当前作用域的右侧标签，包含网页、文件、Git、Diff 和停靠视图 |

- **Ctrl+P**（`palette.goto`，`notTyping`）：打开并停在「全部」。
- **Ctrl+Shift+P**（`palette.commands`，`always`）：打开并停在「命令」。
- **Ctrl+Shift+F**（`files.findInFiles`，`always`）：打开并停在「内容」。文案是「所有文件中搜索」（2026-10-07 报单③由「搜索所有文件」改），不是当前文件查找（那是 Ctrl+F 浮条）。
- **Files 工具栏 / `files.quickOpen`**：打开并停在「文件」。
- 行首 `>`：强制「命令」档；Tab 切走其它档时会去掉 `>`。
- **Tab / Shift+Tab** 循环页签。底栏：↑↓ 选择、Enter 打开、Tab / Shift+Tab 切换分类。路径/标题命中字蓝色高亮；内容预览命中 yellow soft。
- **Shift+Enter** 或底栏「在旁边打开」把所选会话、工具、书签、文件或已开标签送入其支持的分屏。现有格位优先聚焦，空格优先填充，双格可扩成三格；三格满载时右侧打开布局选择器，中央提示先收起一格。分屏保持原有内容实例和作用域。同一次查询内，异步加入的来源保留已选结果身份。
- 书签显示文件夹和网址，跨工作区搜索时另显示来源工作区。可从底栏复制链接，打开其他工作区的书签先切区。底栏复制操作与内置面板的名称、类别随界面语言显示，书签、工作流与扩展自带名称按原文展示。书签与浏览器主页共用匹配逻辑。跨区搜索通过 `workspaceBookmarks:peek` 只读查看已保存的收藏，读回前复核工作区，初始化和迁移仍由该工作区的正常浏览流程触发。
- 「内容」档底栏有 Aa 区分大小写。点击命中 → `requestOpenWorkspaceFile`（带 FileRef/行号）。多根结果显示 `根名/相对路径`，同名文件分别导航到自己的源根；文件行 title 保留完整来源路径。
- 「建议」：全部或会话档显示「新建任务」（有查询时标签带「query」，回车仍只打开新建任务，不预填名称）。
- 面板高度受视口约束，结果区内部滚动，筛选、空结果和防抖等待不改变外框。文件与正文首次读取使用骨架，后续查询在结果标题旁显示「枚举文件中…」或「搜索中…」。同一次打开、同工作区、根版本和筛选页内保留上一批文件或正文供阅读，旧行不能点击或用回车打开。全部页里的其他命中即时更新。
- 搜索面板以实底从窗口顶缘滑入和滑出，独立的磨砂层在后面淡入淡出。关闭时立即释放指针、焦点和 Esc。流程沿用 [动画系统](animation-system.md) 的 `mp-panel-fly` 和 `mp-scrim`。

## 关键文件

| 文件 | 职责 |
|------|------|
| `src/shared/commandPalette.ts` | 页签、命中、高亮切片、回车分流、正文预览切片 |
| `src/renderer/src/components/QuickOpen.tsx` | 浮层 UI、来源标签、公平候选与 Ref 导航 |
| `src/renderer/src/components/quickOpenResources.ts` / `paletteRightWorkspace.ts` | 书签、面板和已开标签的搜索投入，以及右侧工作面打开入口 |
| `src/renderer/src/components/useQuickOpenQueries.ts` | 按根版本与词条共享在途查询，空查询小缓存，关闭/切区取消，内容档防抖与晚到结果守卫 |
| `src/renderer/src/store.tsx` | `openCommandPalette(mode)` → 初始页签 |
| `src/renderer/src/keybindings/KeybindingHost.tsx` | handler 灰色 / 执行 |
| `src/main/workspaceQueries.ts`、`workspaceRg.ts` | 多根预算/并发/真实路径守卫与流式 `@vscode/ripgrep` |

独立 `FindInFiles` 面板已撤：跨文件搜索只走本浮层「内容」档。当前文件查找仍是 `FindFloatBar`（见 [search-bar.md](search-bar.md) / [chat-find.md](chat-find.md)）。

## 数据流

```
Ctrl+P / Ctrl+Shift+P / Ctrl+Shift+F / Files 工具栏
        │
        ▼
openCommandPalette(goto|command|file|content) → 全部 | 命令 | 文件 | 内容
        │
        ▼
页签 + 查询
        ├─ 工作区 → switchWorkspace
        ├─ 会话 → 必要时先切工作区，再 sessions.select
        ├─ 文件 → fs.listFiles({ indexed: true, query, max: 40 }) → requestOpenWorkspaceFile({ path, fileRef })
        ├─ 内容 → fs.searchFiles → requestOpenWorkspaceFile({ path, fileRef, line })（防抖 280ms）
        ├─ 设置项 → 打开设置弹窗并切到对应页（可滚到字段）
        └─ 命令 → runAction（切模式 id 仍走同一层换页签）
```

## 边界

- 全部档空查询只显示工作区和会话。文件档以及全部档输入查询时，主进程从与 Composer 共用的路径索引筛选最多 40 条文件。工作区、根版本和查询词相同的在途请求共享，最后一个消费者退出才取消。模块缓存仅保留空查询预览，最多六份，每份一分钟清理。实际请求关闭、退场、切区或根版本变化后取消，过期结果无法覆盖当前查询或模块缓存。旧裸路径接口在多根工作区仍拒绝歧义。
- 根级失败/超时保留其他根结果并显示来源，截断提示缩小范围；总体预算、固定根份额及共享 2 个 rg 的边界见 [文件面板](files-panel.md)。失败后关闭重开可重试；不把已截断列表称为全量结果。
- 方向键与悬停按候选身份保存选择；同一查询内新增会话或结果重排不把已选文件换到另一项。查询、分类、工作区、根版本或打开序号变化时同步复位；原候选消失时选首项。复位不依赖延后的 effect，避免覆盖刚按下的方向键。
- 「全部」对新增三类来源各显示最多六条。文件正文走 Ctrl+Shift+F 或「内容」档。
- 已归档会话及可确认归属它的右侧标签在结果汇集前过滤。会话恢复后可再次通过搜索进入。
- 无 `@` `#` `:`、无 MRU。建议行标签可带当前查询，回车仍只打开新建任务，不预填名称。
- 会话在已关闭工作区：switchWorkspace 失败则提示、不 select。
- 上次查询 / 分类不持久化（2026-09-20 拍板：瞬态搜索；见 [ui-state-persistence.md](ui-state-persistence.md) §4）。每次打开空白。
- 内容搜索字面量子串，不支持正则（与当前文件查找一致）。上限 200 条。

## 验证

`quick-open-resources.spec.tsx` 覆盖按书签文件夹搜索、英文「Copy link」入口、面板定位、按身份聚焦原标签、归档与恢复、分屏的原格复用和明确替换。`workspace-bookmarks.mjs` 验证跨区读取已有与旧格式收藏，以及查找期间关闭工作区的失败路径。`right-workspace-split.spec.ts` 用本地真实网页验证跨工作区打开与在旁边显示，检查原网页实例保活并记录深色、浅色和窄窗口截图。

`quick-open-content.spec.tsx` 与 `quick-open-roots.spec.tsx` 覆盖空查询、防抖、键盘导航/行号、同名来源、异步新增会话后保留所选文件、查询往返复位、部分失败/截断、根版本变化、A→B→A 的晚到结果及已加载缓存恢复、共享请求最后消费者取消；`quick-open-roots.spec.tsx` 另守住 `mp-panel-fly` 与磨砂遮罩骨架。查询后端回归见文件面板文档。独立 Electron E2E 通过文件工具栏实际打开文件/内容搜索，以原生方向键和 Enter 打开第二根文件，验证文本与磁盘隔离。Chromium 生产组件夹具的深浅主题与 390px 截图位于 `.tmp/ui-captures/quick-open-motion/`，已逐张查看；真实 Electron 截图本轮因已有同 userData 实例占用单实例锁未完成。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D07.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：Ctrl+P 以一个浮层跳转、执行命令、打开书签与功能面板、切换现有标签，以及搜索多根文件。Ctrl+Shift+F 打开 ripgrep「内容」档。
- 为什么这样设计：「全部」档空查询只给工作区+会话（默认不搜文件/正文——正文贵且抢位置，要搜走专用档）；多根结果带根名消歧义、同名文件各回各根；方向键按候选身份保存选择（结果重排不换已选项）；根级失败保留其他根结果并标注来源、不把截断当全量；在途请求按根版本共享+最后消费者取消。
- 明确不做：无 @ # : 语法、无 MRU、内容档不混进「全部」、不支持正则（与当前文件查找一致）；上次查询/分类不持久化（2026-09-20 拍板瞬态搜索）；会话在已关闭工作区切区失败只提示不 select。
- 歧义点：无真决策（内容档隔离、瞬态、无正则均为明文取舍且有修因报单支撑）。
