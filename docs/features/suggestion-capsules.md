# 单条回复建议

## 功能职责

GUI、调度和 CLI 在空输入框内以灰字预览一条回复。用户可直接输入自己的内容，也可按 Tab 接受建议后编辑和发送。标记已处理、验收和打回仍从看板操作。

## 建议回复

- 当 `ui.suggestReplies` 可用，交互式调度的提示和 GUI Worker 的首条宿主说明都要求在每条面向用户的答复结束前调用一次。CLI 启动简报也提示调用。可对照 Harness 记录查看工具调用。
- 模型通过 `ui.suggestReplies({replies:["…"]})` 提供一条最可能的自然回复，使用用户的语言。工具要求数组恰含一个非空字符串，最多 300 个 UTF-16 单位。宿主裁去首尾空白，按可信身份写入活动 assistant 的 `suggestedReplies` 或存活的 CLI 会话。无接收会话时返回错误。旧消息保留数组格式，仅预览第一条有效建议。
- 调度 `askQuestion` 的选项只显示在提问卡，不再写入建议框；待答期间也不显示旧版本随卡保存的建议。单题待答仅在输入单行文本精确命中唯一选项 label 时快捷作答；批注（共用展开协议标识）、自由文本、多行、引用、多题与附件消息均走普通发送，成功受理的用户消息将旧卡结算为「已被新消息取代」并解除工具等待。卡内自定义回答保持不变。待答结算、取消或重启恢复时清理遗留建议。
- 文本和附件均为空时只显示建议本身，没有候选按钮、清除按钮或按键提示。灰字层位于可编辑 DOM 外，不写入草稿、剪贴板或发送内容，不增加输入卡高度或消息列表底部留白。输入任意内容（包括空格）或添加附件即隐藏，同一回合清空草稿和附件后恢复。
- Tab 作为一次可撤销编辑填入完整建议，不自动发送。Shift+Tab 保持普通焦点导航。命令、提及和快捷短语菜单优先，输入法合成期及带 Ctrl、Alt、Meta 修饰的 Tab 不接受建议。
- GUI 和调度只取最近回合的建议。新用户消息、普通流式生成、失败或中止的回复不会复活旧建议。CLI 按最近一次工具调用显示，折叠时保留展开图标的呼吸提示，工作台或终端提交新输入时自动清除。
- 该能力依赖会话模型实际调用工具，不保证模型每次都会给出建议，工具调用可能增加一次模型往返。无工具可用或模型未调用时不显示建议。无头定时任务不开放该工具。当前 GUI/调度链路按现有平台无关接口实现，真实模型与不同引擎仍需分别验证。
- Cursor 走 ACP 宿主 MCP 网关，Ask 模式由 Cursor 原生模式及工作台策略共同约束；建议工具是否被真实模型调用需单独验证。Cursor 自身的 MCP 配置由 CLI 管理。

## 关键文件与数据流

| 位置 | 职责 |
|---|---|
| `src/main/capabilities/catalog/uiAppExtensions.ts`、`hosts/suggestedReplies.ts` | 工具 schema、数量/长度检查及调用者身份绑定 |
| `src/main/agent/orchestrator.ts`、`agentSession/host/agentSessionHost.ts` | 当前工作区/GUI 会话的活动 assistant 写入、推送与持久化 |
| `src/main/agent/injection-registry.ts`、`agent/systemPrompt.ts`、`shared/guiWorkerPrompt.ts`、`shared/workerBrief.ts`、`shared/suggestedReplyGuidance.ts` | 登记并按可用工具面使用共享文案指导模型提供建议 |
| `src/shared/orchestratorAskQuestion.ts` | 调度提问卡挂载、结算与恢复清理 |
| `src/renderer/src/chatSurface/currentSuggestedReplies.ts`、`ChatSurfaceView.tsx` | 按消息和回合状态选择当前建议，投递输入区 |
| `src/renderer/src/components/AgentComposer.tsx`、`agentComposer/useComposerSubmit.ts` | 行内预览、Tab 接受及调度单题待答发送 |
| `src/renderer/src/components/CliSessionView.tsx`、`src/main/sessions.ts` | CLI 贴边悬浮胶囊与可调尺寸输入区、会话级建议和折叠/草稿状态；有建议时展开图标呼吸提示；发送经 `pty:submitComposer` |
| `src/shared/guiWorker.ts`、`src/main/pty/composerSubmit.ts` | 旧消息建议规整、CLI 提交后按消息 ID 自动清理 |
| `src/main/agentSession/drivers/acp/{driver,cursor}.ts` | Cursor ACP 模式协商、提问与宿主 MCP 桥接 |

相关回归用例见 `test/unit/suggestion-capsules.spec.tsx`、`test/unit/orchestrator-suggested-replies.spec.tsx`、`test/unit/cli-session-view.spec.tsx`、`test/unit/node-main/suggested-replies-host.spec.ts`、`test/composer-overlay-visual.mjs`、`test/e2e/composer-send-actions.spec.ts` 和 `test/e2e/cli-workspace-context.spec.ts`。
