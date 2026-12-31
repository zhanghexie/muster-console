# 文档

从[产品介绍与快速上手](../README.md)开始。按功能找入口用下方地图，按文件名查实现范围用下方功能表。

## 能力地图（一眼版）

- **上手与工作区**　[首次设置](features/first-run.md) · [工作区](features/workspaces.md) · [SSH 工作区](features/ssh-workspaces.md) · [分类图标](features/workspace-icons.md) · [本地演示](features/demo-mode.md) · [会话回放](features/session-replay.md) · [双语官网](features/product-website.md)
- **布局与导航**　[虚拟屏](features/virtual-screen.md) · [专注模式](features/focus-mode.md) · [中央区分屏](features/center-split.md) · [会话栏](features/sessions-dock.md) · [面板历史](features/panel-history.md) · [界面状态](features/ui-state-persistence.md) · [命令面板](features/command-palette.md) · [搜索条](features/search-bar.md) · [快捷键](features/keybindings.md) · [菜单与提示](features/menus-and-tooltips.md) · [系统托盘](features/tray.md)
- **会话与看板**　[会话模型](features/session-model.md) · [会话检索](features/session-search.md) · [全局看板](features/global-board.md) · [看板状态](features/board-status.md) · [自由视图](features/board-free-view.md) · [连线建会话](features/free-canvas-create.md) · [桌面通知](features/notification-system.md) · [调度入口](features/scheduler-panel-entry.md) · [台前调度](features/scheduler-stage-manager.md) · [运行状态](features/runtime-status.md)
- **协作与交付**　[回合与工具调用身份](features/agent-execution-context.md) · [会话邮箱](features/session-mailbox.md) · [条件续接](features/resume-wait.md) · [子代理角色](features/subagent-characters.md) · [专家朋友](features/expert-friends.md) · [Worker 启动](features/worker-inject.md) · [自动派活](features/worker-routing.md) · [跨设备调度](features/device-dispatch.md) · [交付与核验](features/worker-delivery.md) · [交验前置门](features/dimension-gates.md) · [隔离工作树](features/isolate-worktree.md) · [图工作流](features/workflow-graphs.md) · [触发任务](features/prompt-tasks.md) · [后台任务](features/background-tasks.md)
- **调度与记忆**　[调度会话存储](features/scheduler-session-storage.md) · [调度观测](features/scheduler-observe.md) · [调度提示词](features/scheduler-prompt-injection.md) · [调度事件](features/orchestrator-events.md) · [订阅策略](features/subscription-policy.md) · [宿主上行消息](features/orchestrator-uplink-messages.md) · [调度记忆](features/scheduler-memory.md) · [记忆系统](features/memory-system.md) · [记忆中心](features/memory-panel.md) · [全局行为规约](features/agent-rules.md)
- **聊天、输入与审批**　[ChatSurface](features/chat-surface.md) · [聊天转写](features/chat-transcript.md) · [会话内查找](features/chat-find.md) · [消息头像](features/chat-message-avatar.md) · [富文本输入](features/composer-rich-input.md) · [回复建议](features/suggestion-capsules.md) · [发送队列](features/send-queue-panel.md) · [多模态附件](features/multimodal-input.md) · [提问与审批](features/human-interactions.md) · [待办提醒](features/session-reminders.md) · [中日韩强调](features/markdown-cjk-emphasis.md) · [数学公式](features/markdown-math.md) · [智能界面](features/intelligent-ui.md) · [轮次改动](features/turn-checkpoint.md)
- **引擎与工具接入**　[GUI Worker](features/gui-worker-session.md) · [Harness 接入](features/gui-harness-integration.md) · [运行时注册](features/agent-runtime-registration.md) · [Runtime Kernel](features/runtime-kernel.md) · [运行时预检](features/runtime-preflight.md) · [工具安装](features/settings-npm-tools.md) · [Qwen Code](features/qwen-code.md) · [ACP 驱动](features/acp-gui-driver.md) · [Pi 模式](features/pi-modes.md) · [上下文压缩](features/core-context-compression.md) · [模型请求](features/model-request-viewer.md) · [透明模式](features/trajectory-view.md) · [宿主工具](features/tool-discovery.md) · [技能](features/skills.md) · [MCP 设置](features/mcp-settings.md) · [入站 MCP](features/inbound-mcp.md) · [外部 CLI](features/cli.md) · [桌面控制](features/desktop-control.md) · [Node REPL](features/node-repl.md)
- **终端、文件与 Git**　[终端控制](features/terminal-control.md) · [Shell 环境](features/shell-env.md) · [文本实体识别](features/text-entity-recognition.md) · [大爆炸选词](features/selection-bang.md) · [右侧工作面](features/right-workspace-tabs.md) · [文件面板](features/files-panel.md) · [文件预览](features/file-preview.md) · [Git 仓库树](features/git-repo-tree.md) · [Git 操作](features/git-operations.md) · [GitHub PR](features/pr-loop.md)
- **扩展与内置应用**　[内置浏览器](features/builtin-browser.md) · [调度手机应用](features/agent-apps.md) · [扩展工作台](features/extensions.md) · [扩展中心](features/extension-center.md) · [扩展创作](features/extension-authoring.md) · [扩展宿主](features/extension-host.md) · [实例编排](features/extension-runtime.md) · [领域运行时](features/extension-domain-runtime.md) · [源码布局](features/extension-source-layout.md) · [激活校验](features/extension-development-trust.md) · [代理资源](features/extension-agent-resources.md) · [模型与媒体](features/extension-model-media.md) · [内置图标](features/extension-icons.md) · [工作日报](features/daily-report-extension.md) · [代码动画](features/code-animation.md) · [媒体创作台](features/dsh-media-desk.md) · [歸藏设计](features/guizang-design.md) · [书房阅读器](features/library-reader.md) · [中国象棋](features/xiangqi.md) · [五子棋](features/gomoku.md) · [魔方练习室](features/rubiks-cube.md)
- **远程与互联**　[网页访问](features/web-access.md) · [手机网页版](features/mobile-surface.md) · [原生手机应用](features/muster-mobile-app.md) · [多渠道消息](features/multi-channel-messaging.md) · [客户端与租约](features/client-mode-lease.md)
- **设置与外观**　[设置页](features/settings.md) · [账号与同步](features/account-sync.md) · [模型服务商](features/model-providers.md) · [模型参数](features/model-parameters.md) · [能力管理](features/capability-management.md) · [反馈审核](features/feedback.md) · [文本工具](features/text-tools.md) · [使用统计](features/usage-stats.md) · [本机存储](features/local-storage.md) · [主题系统](features/theme-system.md) · [窗口背景](features/frame-backdrop.md) · [界面层级](features/surface-elevation.md) · [多语言](features/i18n.md) · [动画系统](features/animation-system.md) · [加载反馈](features/brand-loading.md)
- **开发、诊断与发布**　[性能](features/performance.md) · [运行监视器](features/process-monitor.md) · [崩溃诊断](features/crash-observability.md) · [测试](features/testing.md) · [临时产物](features/tmp-lifecycle.md) · [界面截图](features/ui-capture.md) · [IPC](features/ipc-contract.md) · [产品身份](features/product-identity.md) · [安装包](features/packaging.md) · [自动更新](features/auto-update.md) · [发版手册](features/release-process.md)
- **已移除功能与迁移**　[共享任务池](features/shared-agent-tasks.md) · [共享任务授权](features/capability-auth.md) · [CodeGraph](features/code-analysis.md) · [动态工具](features/dynamic-tools.md) · [飞书独立桥](features/feishu-remote-bridge.md)

## 功能实现说明（features/）

| 文件 | 实现范围 |
| --- | --- |
| [account-sync.md](features/account-sync.md) | 登录、设备迁移和模型凭据保护 |
| [acp-gui-driver.md](features/acp-gui-driver.md) | 连接、会话操作与工具调用 |
| [agent-apps.md](features/agent-apps.md) | 在工作台操作待办、提醒、Channel 收件与 RSS |
| [agent-execution-context.md](features/agent-execution-context.md) | 触发方与执行者、跨回合隔离、工具授权和失效时机 |
| [agent-rules.md](features/agent-rules.md) | 设置规则及其在调度、GUI 和 CLI 中的应用 |
| [agent-runtime-registration.md](features/agent-runtime-registration.md) | 内置运行时、启动脚本和接入步骤 |
| [animation-system.md](features/animation-system.md) | 统一时长与曲线、可打断进出场和减少动态效果 |
| [auto-update.md](features/auto-update.md) | 更新检查、下载、安装和升级验证 |
| [background-tasks.md](features/background-tasks.md) | 子代理、后台终端、定时唤醒与取消 |
| [board-free-view.md](features/board-free-view.md) | 拖动、框选、分组、连线和自动布局 |
| [board-status.md](features/board-status.md) | 从运行、交付与验收记录判断下一步 |
| [brand-loading.md](features/brand-loading.md) | 启动占位、发送与停止状态 |
| [builtin-browser.md](features/builtin-browser.md) | 原生网页标签、后台 DOM 操作与会话归属 |
| [capability-auth.md](features/capability-auth.md) | 随任务池移除。其他权限和用户审批继续生效 |
| [capability-management.md](features/capability-management.md) | 查看技能、MCP、应用与宿主接入 |
| [center-split.md](features/center-split.md) | Snap 布局、分屏引用、全屏切换和扩展保活 |
| [chat-find.md](features/chat-find.md) | 搜索当前与历史会话并跳到消息 |
| [chat-message-avatar.md](features/chat-message-avatar.md) | 解析工作区、用户和代理头像 |
| [chat-surface.md](features/chat-surface.md) | 调度、Worker 和记忆会话共用的渲染接口 |
| [chat-transcript.md](features/chat-transcript.md) | 消息分段、工具卡、长列表和滚动定位 |
| [cli.md](features/cli.md) | 安装命令、确认身份、派活和查询结果 |
| [client-mode-lease.md](features/client-mode-lease.md) | 连接模式、投递配置和运行归属约定 |
| [code-analysis.md](features/code-analysis.md) | 索引已移除。保留文件搜索和行号导航 |
| [code-animation.md](features/code-animation.md) | 选择风格、预览和制作动画 |
| [command-palette.md](features/command-palette.md) | 搜索会话、文件、书签、面板与文件内容 |
| [composer-rich-input.md](features/composer-rich-input.md) | 引用、斜杠命令、粘贴和编辑 |
| [core-context-compression.md](features/core-context-compression.md) | Core 历史摘要、输出截取和上下文恢复 |
| [crash-observability.md](features/crash-observability.md) | 日志、转储、窗口恢复和故障通知 |
| [daily-report-extension.md](features/daily-report-extension.md) | 日历、日志、日报生成和派活 |
| [demo-mode.md](features/demo-mode.md) | 创建演示场景、管理副本和保护原项目 |
| [desktop-control.md](features/desktop-control.md) | 开发中。查看各平台的截图、输入、授权与限制 |
| [device-dispatch.md](features/device-dispatch.md) | 同仓库的设备授权、并发和任务派发，执行设备如何交回提交与状态 |
| [dimension-gates.md](features/dimension-gates.md) | 机械检查、阻断条件和人工决定 |
| [dsh-media-desk.md](features/dsh-media-desk.md) | 编辑媒体、管理成稿和调用领域操作 |
| [dynamic-tools.md](features/dynamic-tools.md) | 旧扩展工具声明已退役。查看现行替代入口 |
| [expert-friends.md](features/expert-friends.md) | 邮箱协作、委派 Worker 和定时任务 |
| [extension-agent-resources.md](features/extension-agent-resources.md) | 实例级提示词、技能和 MCP |
| [extension-authoring.md](features/extension-authoring.md) | 草稿、校验、发布和面板 SDK |
| [extension-center.md](features/extension-center.md) | 安装、更新和工作区激活 |
| [extension-development-trust.md](features/extension-development-trust.md) | 内置包来源、启用本地包和开发重载 |
| [extension-domain-runtime.md](features/extension-domain-runtime.md) | 注册工厂、实例复用和命令执行 |
| [extension-host.md](features/extension-host.md) | 包目录、面板实例与生命周期 |
| [extension-icons.md](features/extension-icons.md) | 图标发现、预览与标识兼容 |
| [extension-model-media.md](features/extension-model-media.md) | 多模态网关与媒体存储 |
| [extension-runtime.md](features/extension-runtime.md) | 连接扩展领域、Agent 和面板 |
| [extension-source-layout.md](features/extension-source-layout.md) | 全局包、项目包与运行数据的存放位置 |
| [extensions.md](features/extensions.md) | 扩展清单、发现、能力和运行边界 |
| [feedback.md](features/feedback.md) | 查重、人工审核、网页提交与回执核对 |
| [feishu-remote-bridge.md](features/feishu-remote-bridge.md) | 已改用 Channel。查看旧连接兼容与重新接入 |
| [file-preview.md](features/file-preview.md) | 按文件格式选择预览与编辑方式 |
| [files-panel.md](features/files-panel.md) | 浏览文件树、定位、搜索和文件操作 |
| [first-run.md](features/first-run.md) | 检测本机工具、选择模型、创建首个工作区和重学导览 |
| [focus-mode.md](features/focus-mode.md) | 并排显示会话和 Git，拖动分隔条与恢复原布局 |
| [frame-backdrop.md](features/frame-backdrop.md) | Windows Mica、macOS Vibrancy 和实色回退 |
| [free-canvas-create.md](features/free-canvas-create.md) | 从空白位置分叉、交接或创建便签 |
| [git-operations.md](features/git-operations.md) | 暂存、丢弃、同步状态与失败处理 |
| [git-repo-tree.md](features/git-repo-tree.md) | 发现仓库、展示工作树与变更 |
| [global-board.md](features/global-board.md) | 跨工作区浏览和筛选会话、待办与归档 |
| [gomoku.md](features/gomoku.md) | 棋盘、对手与战绩 |
| [gui-harness-integration.md](features/gui-harness-integration.md) | 引擎目录、模型、工具网关与进程回收 |
| [gui-worker-session.md](features/gui-worker-session.md) | 创建、恢复、切换引擎和处理消息 |
| [guizang-design.md](features/guizang-design.md) | 工作流草稿、作品库和语气档案 |
| [human-interactions.md](features/human-interactions.md) | 待办卡、截止时间和多端处理结果 |
| [i18n.md](features/i18n.md) | 中英切换、词条核对与翻译边界 |
| [inbound-mcp.md](features/inbound-mcp.md) | 通过 stdio 向 CLI 提供授权工具 |
| [intelligent-ui.md](features/intelligent-ui.md) | 生成交互部件、隔离运行和传回操作 |
| [ipc-contract.md](features/ipc-contract.md) | 注册通道、共享参数编码和返回值约定 |
| [isolate-worktree.md](features/isolate-worktree.md) | 单仓与多仓隔离、冲突检查和交付合入 |
| [keybindings.md](features/keybindings.md) | 改绑、系统操作与弹层的 Esc 处理 |
| [library-reader.md](features/library-reader.md) | 本地书籍、阅读进度和归档 |
| [local-storage.md](features/local-storage.md) | 空间统计、依赖和受管资源清理 |
| [markdown-cjk-emphasis.md](features/markdown-cjk-emphasis.md) | Markdown 标点与强调标记兼容 |
| [markdown-math.md](features/markdown-math.md) | 桌面 KaTeX 与原生手机端的公式渲染 |
| [mcp-settings.md](features/mcp-settings.md) | 配置 MCP 服务、连接、作用域和错误处理 |
| [memory-panel.md](features/memory-panel.md) | 记忆对话、来源、整理记录、用户修订与恢复 |
| [memory-system.md](features/memory-system.md) | 候选整理、知识账本、检索、修订和目录约定 |
| [menus-and-tooltips.md](features/menus-and-tooltips.md) | 右键菜单、划词操作、悬浮提示与选择器 |
| [mobile-surface.md](features/mobile-surface.md) | 页面导航、会话操作、审批和文件访问 |
| [model-parameters.md](features/model-parameters.md) | 参数映射、默认值、会话覆盖与生效时机 |
| [model-providers.md](features/model-providers.md) | 配置服务商、模型目录与思考档位 |
| [model-request-viewer.md](features/model-request-viewer.md) | 录制与查看请求内容、工具定义和调用参数 |
| [multi-channel-messaging.md](features/multi-channel-messaging.md) | Channel 绑定、远程输入授权和消息收发 |
| [multimodal-input.md](features/multimodal-input.md) | 添加文件、预览并传给模型 |
| [muster-mobile-app.md](features/muster-mobile-app.md) | 配对、直连、信令和跨设备会话 |
| [node-repl.md](features/node-repl.md) | 持久执行环境和会话边界 |
| [notification-system.md](features/notification-system.md) | 通知偏好、去重、点击回跳与气泡 |
| [orchestrator-events.md](features/orchestrator-events.md) | 队列、事件处理和宿主守卫 |
| [orchestrator-uplink-messages.md](features/orchestrator-uplink-messages.md) | 即时消息和批量事件的触发条件 |
| [packaging.md](features/packaging.md) | 构建入口、依赖收集、资源裁剪与分平台安装 |
| [panel-history.md](features/panel-history.md) | 左右工作面的历史快照、撤销和重做 |
| [performance.md](features/performance.md) | 启动、流式更新、滚动与性能测量 |
| [pi-modes.md](features/pi-modes.md) | 自定义模式、可用工具和权限限制 |
| [pr-loop.md](features/pr-loop.md) | 授权、创建、CI 检查、AI 审查与发布确认 |
| [process-monitor.md](features/process-monitor.md) | 查看进程树、采集 CPU 数据和堆快照 |
| [product-identity.md](features/product-identity.md) | 应用名称、安装器标识与存储身份 |
| [product-website.md](features/product-website.md) | 演示切换、视频播放和 README 素材校验 |
| [prompt-tasks.md](features/prompt-tasks.md) | 定时任务、事件触发与执行记录 |
| [qwen-code.md](features/qwen-code.md) | CLI 和 ACP 接入 |
| [release-process.md](features/release-process.md) | Beta 发布、正式版晋升和验收 |
| [resume-wait.md](features/resume-wait.md) | waitFor 等待条件、空闲续接和回合内抢占 |
| [right-workspace-tabs.md](features/right-workspace-tabs.md) | 文件、网页、Git 和差异标签的分屏与恢复 |
| [rubiks-cube.md](features/rubiks-cube.md) | 拖转魔方和练习公式 |
| [runtime-kernel.md](features/runtime-kernel.md) | 服务域依赖、生命周期与退出清理 |
| [runtime-preflight.md](features/runtime-preflight.md) | 创建会话前检查依赖并提示缺失项 |
| [runtime-status.md](features/runtime-status.md) | 查询状态、订阅事件和重放历史 |
| [scheduler-memory.md](features/scheduler-memory.md) | 持续约束、用户偏好、任务召回与态势快照 |
| [scheduler-observe.md](features/scheduler-observe.md) | 观察会话与共享摘要 |
| [scheduler-panel-entry.md](features/scheduler-panel-entry.md) | 单窗与多工作区并排对话、未读预览 |
| [scheduler-prompt-injection.md](features/scheduler-prompt-injection.md) | 提示词组成、上下文来源和注入时机 |
| [scheduler-session-storage.md](features/scheduler-session-storage.md) | SQLite 转写、分页和活动分支 |
| [scheduler-stage-manager.md](features/scheduler-stage-manager.md) | 焦点会话、缩略图与布局切换 |
| [search-bar.md](features/search-bar.md) | 搜索计数、清空和键盘交互 |
| [selection-bang.md](features/selection-bang.md) | 分词、连续选择和后续操作 |
| [send-queue-panel.md](features/send-queue-panel.md) | 排队、排序、确认与召回 |
| [session-mailbox.md](features/session-mailbox.md) | 收发信、已读回执、空闲唤醒与信封动画 |
| [session-model.md](features/session-model.md) | SessionMeta、隐藏会话和活跃会话 |
| [session-reminders.md](features/session-reminders.md) | 添加、完成与会话隔离 |
| [session-replay.md](features/session-replay.md) | 重播真实会话的流式回复与工具卡 |
| [session-search.md](features/session-search.md) | 按文件、提交或关键词查找历史会话 |
| [sessions-dock.md](features/sessions-dock.md) | 折叠、边缘预览与收起 |
| [settings-npm-tools.md](features/settings-npm-tools.md) | 在设置页安装和更新 npm 工具 |
| [settings.md](features/settings.md) | 分组导航、页内搜索、未保存草稿和确认 |
| [shared-agent-tasks.md](features/shared-agent-tasks.md) | 已移除。改用会话创建、指令和进度查询 |
| [shell-env.md](features/shell-env.md) | 选择终端、查找可执行程序和 Git Bash 回退 |
| [skills.md](features/skills.md) | 发现、关联、加载和同名选择 |
| [ssh-workspaces.md](features/ssh-workspaces.md) | SSH 自动发现运行中的集序，选择远端工作区、继续会话和任务，管理授权与重连 |
| [subagent-characters.md](features/subagent-characters.md) | 头像、名字与汇报身份 |
| [subscription-policy.md](features/subscription-policy.md) | 哪些事件送达调度及如何筛选 |
| [suggestion-capsules.md](features/suggestion-capsules.md) | 单条建议的生成、显示与采纳 |
| [surface-elevation.md](features/surface-elevation.md) | 轮廓、投影和裁剪边界 |
| [terminal-control.md](features/terminal-control.md) | 写入、等待输出、取消与重启 |
| [testing.md](features/testing.md) | 日常选测、显式专项、类型检查和回归约定 |
| [text-entity-recognition.md](features/text-entity-recognition.md) | 识别终端文本、链接和文件位置 |
| [text-tools.md](features/text-tools.md) | 划词、翻译和自定义 AI 功能 |
| [theme-system.md](features/theme-system.md) | 配色、字体、自定义主题与实时预览 |
| [tmp-lifecycle.md](features/tmp-lifecycle.md) | 保留验收文件、预览清理和隔离恢复 |
| [tool-discovery.md](features/tool-discovery.md) | 常驻工具、域入口、角色权限和技能说明 |
| [trajectory-view.md](features/trajectory-view.md) | 查看引擎轨迹与上下文 |
| [tray.md](features/tray.md) | 关闭窗口、退出应用和更新后重启 |
| [turn-checkpoint.md](features/turn-checkpoint.md) | 查看文件差异和回退快照 |
| [ui-capture.md](features/ui-capture.md) | 采集页面、检查组件与定位遗漏入口 |
| [ui-state-persistence.md](features/ui-state-persistence.md) | 跨切换和重启保留哪些状态 |
| [usage-stats.md](features/usage-stats.md) | 按日期查看会话、能力调用和额度 |
| [virtual-screen.md](features/virtual-screen.md) | 终端与 Git 工作面的横向切换 |
| [web-access.md](features/web-access.md) | HTTP 和 WebSocket 网关、鉴权与断线恢复 |
| [worker-delivery.md](features/worker-delivery.md) | 轮次、要求更正、核验依据、合入和中断恢复 |
| [worker-inject.md](features/worker-inject.md) | 首条输入、宿主简报与 CLI 状态上报 |
| [worker-routing.md](features/worker-routing.md) | 工作区候选池、路由顺序、冷却和交接 |
| [workflow-graphs.md](features/workflow-graphs.md) | 定义、角色、路由、执行图与运行历史 |
| [workspace-icons.md](features/workspace-icons.md) | 内置图标、上传、头像取色与旧数据兼容 |
| [workspaces.md](features/workspaces.md) | 多目录、默认工作路径、控制目录与关闭最后一个工作区 |
| [xiangqi.md](features/xiangqi.md) | 人机、同屏与键盘走棋 |

## 方案与计划（plans/）

- [集序性能重构 · 24 小时交付计划](plans/desktop-runtime-performance-strategy.md) · 保留 Electron，打通独立执行、双机调度、增量通信与退出恢复
- [调度的前台对话、派活与上下文](plans/scheduler-conversation-and-delegation.md)
- [测试分层与精简](plans/test-layering-and-e2e-reduction.md)
- [可维护性改进与验收](plans/maintainability.md) · 评分依据、日常选测、跨端接口与会话服务拆分
- [Muster 账号与跨设备设置同步](plans/account-sync.md) · 换机恢复、模型 Key 同步与阿里云试点验收
- [全局看板按下一步分组](plans/implemented/board-status-redesign.md) · [同类产品调研](research/agent-board-status-2026-12-26.md) · [两种分组交互对照](prototypes/board-status/index.html)
- 调度改造 · [P0 交付版本、验收与重启恢复](plans/scheduler-delivery-and-recovery.md) · [P1 用户要求、验收条件与调度差量](plans/scheduler-requirements-and-deltas.md) · [MiniMax Bunny 对照调研](research/minimax-bunny-scheduling-2026-12-26.md)
- [官网、README 与宣传片制作计划](plans/product-launch-media.md) · [录制与双语同步技能](../.agents/skills/muster-promo/SKILL.md) · [官网本地预览](../apps/website/README.md)
- [Composer 引用与斜杠命令优化](plans/composer-mentions-and-commands.md)
- [会话审阅、分叉、旁问和分屏命令](plans/composer-session-slash-commands.md)
- [Muster 安卓发布验收](plans/mobile-android-release-readiness.md)
- [统一图运行时与运行工作台](plans/workflow-graph-runtime-and-visualization.md)
- [工作流工作台重设计](plans/workflow-workspace-redesign.md) · [配置与画布交互原型](prototypes/workflow-workspace/index.html)
- [渲染层 Effect 迁移](plans/implemented/renderer-effect-migration.md)

[计划索引](plans/README.md)记录活跃、已实施和归档方案的状态与迁移规则。

## 内部审查（audits/）

- [代码与文档精简评估](audits/simplification-2026-12-27.md)（沙箱 Git 隔离、11 个旧文件清理与索引回归）
- [手机 App 易用性走查](audits/mobile-usability-2026-12-27.md)
- [原生手机 App 基础体验走查](audits/mobile-interaction-2026-12-26.md)（点按、滑动、键盘避让、看板定位与大字号布局）
- [工程质量复审](audits/engineering-quality-2026-12-26.md)（Web 接口对照、交付回执、日常选测漏检实验和维护趋势）
- [项目改进优先级与 Worker 交付可信度](audits/project-priorities-2026-12-26.md)（同轮更正回执、跨端核验状态、派发前检查与注册表成本）
- [桌面端、手机端与信令服务依赖升级](audits/dependency-upgrades-2026-12-19.md)（版本选择、兼容性验证与剩余告警）
- [界面尺寸与刷新稳定性](audits/ui-stability-2026-12-13.md)
- [Harness 接入与跨会话通信审查](audits/harness-communication-2026-12-12.md)（驱动能力、投递回执、故障复现与邮箱性能）
- [工程质量与开发流程审查](audits/engineering-quality-2026-12-12.md)（跨端接口、选测、发布批次与会话模块依赖）
- [发版流程与 Actions](audits/release-workflow-2026-12-06.md)
- [宿主模型工具易用性反馈核对](audits/host-tool-usability-feedback-2026-12-06.md)
- [用户操作可恢复错误审计](audits/recoverable-errors-2026-12-06.md)
- [桌面客户端的百倍优化空间](audits/desktop-performance-headroom-2026-12-02.md)
- [渲染层 useEffect 审查](audits/use-effect-review.md)

## 外部项目与工具调研（research/）

[调研索引](research/README.md)汇总外部项目、工具和方案的对比。

## 原型

[交互原型与截图](prototypes/README.md)按设计主题分目录保存。部分原型用于回归测试，移动前需核对调用方。

## 其它

[交互式教学页](teaching/README.md)包含源码讲解、动手实验与行为测试。

## 约定

- 用户向说明放根 `README.md`。开发文档放本仓 `docs/`，请勿写入其他项目的业务目录。
- 按 [AGENTS.md](../AGENTS.md) 先读功能说明，修改实现时同步更新。新增 `features/<功能名>.md` 使用小写连字符命名，同时在能力地图和功能表登记。实现细节写在功能页。
- 现状与根因放 `features/`，内部审计放 `audits/`，外部调研放 `research/`。计划按[计划索引](plans/README.md)管理。交互原型放 `prototypes/`，批次执行材料沿用 `compose/` 和 `superpowers/`。
- 宿主记忆位于 `<controlRoot>/.muster/memory/`，仅通过 memory 技能和宿主工具使用。见[记忆系统](features/memory-system.md)。
- 应用内暂不内嵌帮助页，以本目录 Markdown 为准。
