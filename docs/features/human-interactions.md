# 会话提问与审批

## 交互

调度、GUI Worker 和终端 Worker 的 `host.ask` 支持确认、文本和结构化选择。GUI 的工具审批、后台子代理审批以及等待答复的计划审批也进入会话输入区。待处理卡显示问题或工具名称及剩余时间，可以折叠详情。多条待办共用输入区，使用上一条和下一条切换，每条请求按自身截止时间倒计时。桌面与手机 Web 复用同一组件，折叠箭头在展开时向下、收起时向右。长详情在卡片内独立滚动，背景沿外框圆角裁切。原生 App 将卡片放进跟随软键盘的输入区，长内容可独立滚动。

已回答的问题在会话原位置显示题干和实际答案，包括多选、附加文字和显式提交的空文本。调度审批只在待办期间出现在输入区，结束后从桌面、Web 和原生 App 的会话正文隐藏，已有历史审批卡也按此规则显示。GUI Worker 的审批保留请求内容及用户的决定。到期时，问题显示「未回答 · 已超时」，GUI Worker 审批显示「未处理 · 已超时」。PTY 的问答记录与终端原始输出分开保存。桌面和 Web 手机版可展开当前会话的终端问答记录，原生 App 将记录放在会话正文。

[看板状态](board-status.md)按请求 ID、类型、发起时间和截止时间读取当前待办。GUI 原生审批、子代理审批和计划审批显示待授权，问题显示待答复。终端提问从 PTY 登记表读取。同一会话仅显示一次，期限最近的请求优先，解决一项后继续显示其余项。普通终端提问支持已授权的手机应答。`localOnly` 仅允许桌面主框架处理，隐藏看板题干和手机预览，工具参数不进入摘要。调度会话由 `getHumanWait` 提供活跃请求，旧消息中的已失效卡片不恢复为待办。

## 截止时间与权限

主进程在创建请求时给出绝对截止时间 `deadlineAt`，默认上限 15 分钟。ACP 和 Claude 的原生人工权限等待沿用 5 分钟期限。客户端只显示剩余秒数，切换页面、窗口退到后台或手机重连都沿用宿主时间。宿主同时用 timer 和应答时检查截止时间，过期请求不接受补点。回合或连接取消也会释放等待，记录为取消；已超时和已作答记录在恢复历史后仍保留。

宿主工具以失败结果返回超时提示，说明用户可能没看到请求，由模型判断是否结束当前轮并等待用户。部分外部 Harness 的原生回调只提供拒绝或取消回执，工作台仍记录具体超时状态。调度的工具权限固定自动处理。仍需用户决定的计划和提问走输入区。旧版本的调度本地审批若仍在等待，远程端只显示待处理状态和倒计时，应答由宿主电脑处理。原生手机的 GUI Worker 一次性权限仍以可完整查看且可安全执行的选项为限。

## Worker 要求更正

宿主在 [deliveryAuthority.ts](../../src/main/tasks/deliveryAuthority.ts) 按 Worker、工作区、交付轮次、来源输入和要求版本绑定审批。GUI 只绑定任务、对应唤醒及交接回合，也会把计划执行关联到提交计划时的输入。普通用户对话保持独立。验收修订和补交证据不会撤销同一要求下的审批。

明确的要求更正写入预留后，宿主撤销旧授权，取消前台和后台审批、原生选项、计划审批、`host.ask` 确认和宿主确认框。已确认的计划只回收这项任务赋予的命令权限。文本提问和选择题继续等答。更正信释放前禁止基于待更正要求重新授权，已被替代的 GUI 回合即使连接仍在也无法借用新要求。回答与更正同时发生时，宿主在取用结果前再次验证。已送往外部系统的动作以实际回执为准，外部进程独立管理的许可仍由该系统处理。

回归见 `test/unit/node-main/delivery-authority.spec.ts`、`test/unit/node-main/gui-cold-browse.spec.ts`、`test/renderer-confirm-lifecycle.mjs` 和 `test/worker-binding.mjs`。

## 数据流与入口

| 文件 | 职责 |
|---|---|
| `src/main/agentSession/humanResponseDeadline.ts` | 计算有界截止时间及释放定时器 |
| `src/main/agentSession/host/approvals.ts` | GUI 问答、审批、后台子代理与计划等待。沿用 `agentSession:respondUserQuestion` 和 `agentSession:respondApproval` |
| `src/main/agent/orchestrator/askQuestions.ts` | 调度请求的锚定、持久化和 `chat:respondUserQuestion` 应答 |
| `src/main/agentSession/ptyHostQuestions.ts` | 将 Shell API 提问绑定到实际终端会话，经 `pty:hostQuestions` 同步、`pty:answerHostQuestion` 应答。终端记录入口显示最近 32 条结算和所有待办 |
| `src/renderer/src/chatSurface/ComposerInteractions.tsx` | 待处理卡、计时、翻页与折叠 |
| `src/renderer/src/chatSurface/guiMessageView.tsx`、`src/shared/humanInteraction.ts` | 在原消息锚点呈现问答及 GUI Worker 审批结果，调度转写过滤已结算的审批，包括 `interactionHistory` 中同一轮的旧卡片 |
| `src/main/mobileRemote/operations.ts`、`apps/mobile/src/ui/Thread.tsx` | 原生 App 复用宿主结果与截止时间。正文和输入区根据状态更新。待处理卡固定操作行，未提交的选择和文字按配对及问题隔离，见[手机回答草稿](muster-mobile-app.md) |

回归覆盖期限上限、迟到作答、实际答案、多条待办以及原生手机键盘。宿主边界由 `test/unit/node-main/human-response-deadline.spec.ts` 验证，桌面组件与 Electron 操作分别见 `test/unit/dispatch-ask-question.spec.tsx`、`test/e2e/question-supersede.spec.ts` 和 `test/e2e/mobile-approval.spec.ts`。`test/composer-overlay-visual.mjs` 检查展开卡片的两侧底部圆角与窄布局中的独立滚动。
