# 专家朋友

专家朋友是帮助主调度协调工作的独立会话。专家用 Worker 执行工作，核验结果后通过邮箱回报主调度。用户和主调度都可以新建专家。专家资料包含名称、头像和可选的专家设定，每个工作区最多 7 位未归档专家。创建时默认从未被同区其他专家使用的子代理头像中随机选取，用户可以选用任一内置头像。

## 邮箱协作

调度用 `host.experts.run` 的 `list` 或 `host.sessions.observe` 查到专家的会话 ID，直接向该 ID 发 `host.mail.send`。专家通过 `host.mail.read` 读取请求，按已有 Worker 派活流程启动 Worker。Worker 向所属专家回信，专家用 `host.mail.send` 寄往 `scheduler` 汇报进度、阻塞和结果。补充说明和多件事项也经同一邮箱投递，收件方按实际来信和会话历史跟进。 [会话邮箱](session-mailbox.md) · [Worker 创建与任务投递](worker-inject.md)

## 调度与权限

- 主调度通过 `host.experts.run` 查看、创建、改名、暂停、恢复、归档、删除及接管。创建时可以用 `instructions` 保存长期设定，会话在收到用户消息或有邮件待处理时启动。
- 专家可按档位派普通子代理，并查看、停止、恢复和归档自己负责的 Worker。回信按可信父会话路由。主调度接管时收到尚未处理的 Worker 邮件全文和原主题，接管期间的来信按已确认的归属投递。专家可用提问、审批和等待工具。专家负责承接事项的交付质量，主调度根据专家或直派 Worker 的交付结论合并代码。
- 工具目录根据持久会话身份裁剪，执行时复核真实动作、来源目录及目标。Expert 角色保存在会话登记中，由创建服务写入。归档后停止唤醒并保留会话。专家有未归档的 Worker 或已启用定时任务时，主调度可先处理或接管它们。
- `host.experts.run` 的 `delete` 动作复用工作台的永久删除确认和会话清理，支持本区活跃、暂停或归档的专家。主调度先接管该专家的 Worker 和定时任务以保留它们，宿主在确认前后复核归属。成功后专家对话从名册移除，释放名额。

## 定时任务与会话接续

专家的 `host.automations.run` 可以创建和管理自己工作区、自己来源目录内的定时任务。管理器在触发时检查所有者、目录和运行权限，将新 Worker 绑定到该专家。立即执行直接返回本次运行 ID 和已创建的 Worker 会话 ID。暂停会挂起专家的定时触发和模型接收，来信仍然落盘。恢复重新排定定时任务并由既有邮箱机制检查待处理来信。

会话记录用 GUI Runtime 和宿主范围读取。邮件的存储、唤醒与读信回执沿用标准会话邮箱。 [会话邮箱](session-mailbox.md) · [定时任务](prompt-tasks.md)

## 桌面入口

单窗调度在记忆图标旁显示双人图标，并排列在当前列标题栏显示同一入口。悬停或点开后按行显示头像和名称，读屏可以读到暂停状态。点击一行打开对应专家的独立对话，也可以用上下方向键切换焦点。

点击专家行右侧的图钉可固定或取消固定，键盘用左右方向键在名称和图钉间移动。固定时名册保持打开，标题栏双人图标右侧按名册顺序显示已固定专家的头像，点击头像直接打开对话。空间不足时可横向滚动头像或用 Tab 逐个聚焦。单窗和并排调度共用这项本机偏好。`usePinnedExperts` 按工作区在 localStorage 保存专家 ID，`ExpertFriendsPicker` 只显示当前名册中的专家，改名和更换头像后随名册更新。

列表末尾的「新建专家」与对话标题栏的「编辑专家资料」使用同一个表单，设置名称、头像和可选的多行专家设定。清空设定后保存会取消这段附加指引。用户可以编辑调度创建的专家，资料更新沿用原有会话 ID 和历史。旧资料里的「专长」仍可读作专家设定，后续编辑以新值为准。

「编辑专家资料」左下角的「删除专家」通过 `expertFriends:delete` 复用永久删除会话确认。编辑框暂时让出原生模态层，取消后恢复未保存内容。若专家仍有关联 Worker 或定时任务，需先请主调度接管。删除成功后关闭编辑框和该专家的对话，清除固定项并刷新名册。新建表单没有删除入口。

面板复用工作台的消息历史、输入框、排队发送和审批卡。专家读到的标准来信用原有信纸呈现。工作台收到落盘事件后，专家对话末尾显示已发送邮件的收件方、主题、时间和可展开的正文节选，关闭后可从本机缓存恢复。草稿和阅读位置按专家会话保存。打开、阅读和切换只读取已有数据，空会话显示开始对话的提示。暂停时仍能读历史，输入框提示先请调度恢复。关闭面板回到原调度。 [已发送邮件](session-mailbox.md#桌面对话中的已发送邮件) · [调度面板](scheduler-panel-entry.md)

用户直接发送走标准 `agentSession:send`，按选中的专家会话记录消息及回执。邮箱协作和用户对话共享同一会话。

## 角色提示词

专家和调度的内置正文共用答疑、并行隔离、跟进和汇报的规则。调度正文指导何时直接派 Worker、何时由专家持续协调、何时创建专家。专家正文负责组织 Worker 和核验交付，并在代码可合并时把引用、核验结论和已知问题发给调度。合并冲突和失败的检查由原负责人处理。 [共用工作指引](../../src/shared/workerGuidance.ts) · [调度提示词与注入面](scheduler-prompt-injection.md)

内置 Pi 在专家系统提示词中加入角色、工作规则和保存的设定原文。外部 Harness 在连接的首条适用输入中接收这段指引。名称或设定变更后，下一回合重建连接并续聊原历史。头像用于显示。

## 关键入口

| 位置 | 职责 |
| --- | --- |
| `src/main/expertFriends.ts`、`expertFriendPolicy.ts` | 专家资料、生命周期、工具范围和 Worker 所有权 |
| `src/main/capabilities/hosts/sessions.ts`、`src/main/messages/` | 标准邮件收发、Worker 回信路由和唤醒 |
| `src/main/capabilities/catalog/experts.ts`、`hosts/experts.ts` | 主调度及专家的工具合同 |
| `src/main/tasks/manager.ts`、`capabilities/hosts/services.ts` | 任务所有者、暂停与执行校验 |
| `src/main/ipc/expertFriends.ts`、`src/renderer/src/panels/ExpertFriends.tsx`、`ExpertFriendEditor.tsx` | 按工作区读取名册、切换对话、用户新建和编辑 |
| `src/main/ipc/agentSession.ts`、`src/main/agentSession/host/connection.ts` | 用户直发、会话历史及专家角色提示的连接与续聊 |
| `resources/skills/experts/SKILL.md` | 调度与专家的工具用法，由宿主安装 |

验证入口为 `test/unit/node-main/expert-friends.spec.ts`、`test/unit/expert-friends.spec.tsx` 和 `test/e2e/expert-friends.spec.ts`。覆盖身份与权限、资料、聊天和草稿隔离，以及调度寄两封普通邮件、专家派普通和定时 Worker、通过邮箱回信、接管和删除确认。
