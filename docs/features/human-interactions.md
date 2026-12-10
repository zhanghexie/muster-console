# 会话提问与审批

## 交互

调度、GUI Worker 和终端 Worker 的 `host.ask` 支持确认、文本和结构化选择。GUI 的工具审批、后台子代理审批以及等待答复的计划审批也进入会话输入区。待处理卡显示问题或工具名称及剩余时间，可以折叠详情。多条待办共用输入区，使用上一条和下一条切换，每条请求按自身截止时间倒计时。桌面与手机 Web 复用同一组件，折叠箭头在展开时向下、收起时向右。长详情在卡片内独立滚动，背景沿外框圆角裁切。原生 App 将卡片放进跟随软键盘的输入区，长内容可独立滚动。

已回答的问题在会话原位置显示题干和实际答案，包括多选、附加文字和显式提交的空文本。调度审批只在待办期间出现在输入区，结束后从桌面、Web 和原生 App 的会话正文隐藏，已有历史审批卡也按此规则显示。GUI Worker 的审批保留请求内容及用户的决定。到期时，问题显示「未回答 · 已超时」，GUI Worker 审批显示「未处理 · 已超时」。PTY 的问答记录与终端原始输出分开保存。桌面和 Web 手机版可展开当前会话的终端问答记录，原生 App 将记录放在会话正文。

## 截止时间与权限

主进程在创建请求时给出绝对截止时间 `deadlineAt`，默认上限 15 分钟。ACP 和 Claude 的原生人工权限等待沿用 5 分钟期限。客户端只显示剩余秒数，切换页面、窗口退到后台或手机重连都沿用宿主时间。宿主同时用 timer 和应答时检查截止时间，过期请求不接受补点。回合或连接取消也会释放等待，记录为取消；已超时和已作答记录在恢复历史后仍保留。

宿主工具以失败结果返回超时提示，说明用户可能没看到请求，由模型判断是否结束当前轮并等待用户。部分外部 Harness 的原生回调只提供拒绝或取消回执，工作台仍记录具体超时状态。调度的工具权限固定自动处理。仍需用户决定的计划和提问走输入区。旧版本的调度本地审批若仍在等待，远程端只显示待处理状态和倒计时，应答由宿主电脑处理。原生手机的 GUI Worker 一次性权限仍以可完整查看且可安全执行的选项为限。

## 数据流与入口

| 文件 | 职责 |
|---|---|
| `src/main/agentSession/humanResponseDeadline.ts` | 计算有界截止时间及释放定时器 |
| `src/main/agentSession/host/approvals.ts` | GUI 问答、审批、后台子代理与计划等待。沿用 `agentSession:respondUserQuestion` 和 `agentSession:respondApproval` |
| `src/main/agent/orchestrator/askQuestions.ts` | 调度请求的锚定、持久化和 `chat:respondUserQuestion` 应答 |
| `src/main/agentSession/ptyHostQuestions.ts` | 将 Shell API 提问绑定到实际终端会话，经 `pty:hostQuestions` 同步、`pty:answerHostQuestion` 应答。终端记录入口显示最近 32 条结算和所有待办 |
| `src/renderer/src/chatSurface/ComposerInteractions.tsx` | 待处理卡、计时、翻页与折叠 |
| `src/renderer/src/chatSurface/guiMessageView.tsx`、`src/shared/humanInteraction.ts` | 在原消息锚点呈现问答及 GUI Worker 审批结果，调度转写过滤已结算的审批，包括 `interactionHistory` 中同一轮的旧卡片 |
| `src/main/mobileRemote/operations.ts`、`apps/mobile/src/ui/Thread.tsx` | 原生 App 复用宿主结果与截止时间。正文和输入区根据状态更新 |

回归覆盖期限上限、迟到作答、实际答案、多条待办以及原生手机键盘。宿主边界由 `test/unit/node-main/human-response-deadline.spec.ts` 验证，桌面组件与 Electron 操作分别见 `test/unit/dispatch-ask-question.spec.tsx`、`test/e2e/question-supersede.spec.ts` 和 `test/e2e/mobile-approval.spec.ts`。`test/composer-overlay-visual.mjs` 检查展开卡片的两侧底部圆角与窄布局中的独立滚动。
