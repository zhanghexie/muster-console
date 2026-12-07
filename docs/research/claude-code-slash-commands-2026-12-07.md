# Claude Code 斜杠命令与 Muster 接入建议

2026-12-07。建议首批补 `/diff`、`/context`、`/branch` 和 `/tasks`。这四条把审阅、上下文用量、会话分叉和后台状态带到当前输入框。它们可从已有的宿主数据和操作开始，执行命令本身无需发起模型回合。`/btw` 是第二批最值得试的新能力。

## 首批命令

| 命令 | Claude Code 的行为 | Muster 首版 |
| --- | --- | --- |
| `/diff` | 查看工作树改动，有数据时可切到某轮的文件改动。 [交互文档](https://code.claude.com/docs/en/interactive-mode#review-changes-with-diff) | 打开当前会话所属仓库和工作树的 Git 改动页。可另外支持 `/diff turn` 打开最近可审阅的轮次快照。共享检出中的工作树改动可能来自多人或多个会话，界面标明范围。多根有歧义时让用户选仓库。 [Git 操作](../features/git-operations.md) · [轮次文件改动](../features/turn-checkpoint.md) |
| `/context` | 查看上下文占用及来源明细。 [命令参考](https://code.claude.com/docs/en/commands#all-commands) | 复用用量环的数据，展示已用 token、已知窗口和更新时间，有数据时显示近期压缩记录。来源明细只展示引擎可核实的数据。已录制的请求可沿用 `/record-requests view` 查看，查询用量时无需开启录制。 [ChatSurface](../features/chat-surface.md) · [Harness 透明模式](../features/trajectory-view.md) · [模型请求录制](../features/model-request-viewer.md) |
| `/branch [名称]` | 从当前进度分出一个会话，再切入新分支。 [命令参考](https://code.claude.com/docs/en/commands#all-commands) | 在空闲 GUI Worker 里，从最近可分叉的消息走现有流程。更早截点继续从消息操作条选择。说明新会话是否共享文件目录，以及引擎采用原生分叉、种子回放还是文本前缀。调度聊天当前关闭分叉入口。 [消息分叉入口](../features/chat-surface.md#消息分叉入口) · [GUI Harness 分叉约束](../features/gui-harness-integration.md) |
| `/tasks` | 查看和管理当前会话的后台工作，包含已完成的子代理。 [命令参考](https://code.claude.com/docs/en/commands#all-commands) | 打开当前会话的后台任务面板，显示宿主管理的运行中和已完成任务。对已接入后台任务的会话，零条记录时给出空状态。定时定义、用户待办及引擎自己的任务各有现有入口。 [后台任务](../features/background-tasks.md) · [定时任务](../features/prompt-tasks.md) · [用户待办提醒](../features/session-reminders.md) |

现有 Composer 已提供 `/new`、`/clear`、`/stop`、`/quickInput` 及适用会话的 `/archive`、`/rename`、`/pin`、`/unpin`、`/delete`。调度提供 `/status`、`/help`、`/model` 和工作流入口。GUI 可手输 `/model` 打开模型菜单，`/compact` 按实际压缩能力显示。技能和受支持引擎声明的命令沿用各自的执行路径。 [Composer 富输入](../features/composer-rich-input.md) · [GUI 会话](../features/gui-worker-session.md) · [命令归属](../plans/composer-mentions-and-commands.md)

## 值得试的新用法

- **`/btw <问题>`**。Claude Code 从已有上下文回答临时问题，主回合继续运行，问答留在临时界面，旁问无工具访问。Muster 可以先在能取得可信上下文快照并独立推理的引擎上试做。例如主任务仍在改代码时，问「刚才那个配置项叫什么？」。若快照只含可见转写，界面标明答案范围。问答与主会话历史、自动记忆和任务队列隔离。 [Claude Code 旁问](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw)
- **`/recap`**。Claude Code 按需生成一行回顾。Muster 可按需整理「当前目标、最近进展、待确认事项」，供用户回到长任务时浏览。先用宿主已知的任务状态和用户可见记录作为事实来源。确需生成摘要时，通过明确的用户操作发起模型调用。 [Claude Code 会话回顾](https://code.claude.com/docs/en/interactive-mode#session-recap)
- **`/review`、`/verify`、`/simplify`**。Claude Code 把审查、运行验证和整理代码包装成随时可调用的技能。Muster 可从 `/skill:review` 开始，明确审查的工作树或 Diff，默认交付带路径和行号的发现。`/verify` 根据项目说明运行并观察结果。`/simplify` 可能修改代码，入口描述要说明行为。 [Claude Code 本地审查](https://code.claude.com/docs/en/code-review-local) · [命令参考](https://code.claude.com/docs/en/commands#all-commands) · [Muster 技能](../features/skills.md)

## 现有入口与命名边界

- `/rewind` 在 Claude Code 可按选项恢复代码、恢复对话或压缩截点前后。Muster 已明确把历史回退收进编辑入口，文件恢复按轮次独立执行。保留这两个入口和各自的影响预览。 [Claude Code 检查点](https://code.claude.com/docs/en/checkpointing) · [Muster 轮次文件改动](../features/turn-checkpoint.md)
- `/resume` 的会话选择可通过 `Ctrl+P` 的会话页签完成。若后续加别名，直接打开该页签。Claude Code 的 `/clear` 后仍能选回上一段会话，Muster 的 `/clear` 是当前聊天清理流程，避免套用相同的恢复承诺。 [Claude Code 命令参考](https://code.claude.com/docs/en/commands#all-commands) · [Muster 命令面板](../features/command-palette.md) · [GUI 会话清理](../features/gui-worker-session.md)
- Claude Code 的 `/loop` 是会话内重复提示，`/schedule` 是云端定时任务。Muster 已有宿主管理的后台任务、定时 Worker 和工作流触发。若加 `/schedule`，调用现有定时任务表单。 [Claude Code 命令参考](https://code.claude.com/docs/en/commands#all-commands) · [Muster 定时任务](../features/prompt-tasks.md)
- Claude Code 的 `/doctor` 可检查安装、配置和扩展。Muster 若提供同名入口，应复用宿主预检及诊断，显示已有检查结果和修复指引，宿主自检继续由宿主执行。 [Claude Code 命令参考](https://code.claude.com/docs/en/commands#all-commands) · [Muster 运行时预检](../features/runtime-preflight.md)

首批按现有 Composer 命令归属分流。GUI 按实际能力显示，调度只显示自己具备的操作，原生 CLI 继续处理自己的命令。同名命令需验证手输和菜单执行一致。只读面板可以在流式输出时打开，分叉沿用空闲和截点校验。新增入口的组件测试应覆盖同名引擎命令、无可用数据、并排会话、取消和草稿保留。 [现有设计](../plans/composer-mentions-and-commands.md) · [测试体系](../features/testing.md)
