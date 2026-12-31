# IPC 通道面与返回值合同

> 状态：合同规范 v1（2026-10-25 依可靠性专项 X4-IPC面完整性 F-05 批复立规范——不做一次性大改，规范约束新通道与既有通道触碰时对齐）
> 代码主入口：`src/main/ipc/handle.ts`（统一注册入口）
> 关联：`src/main/ipc.ts`（域注册链）、`src/main/ipc/rendererRequest.ts`（主→渲染一次性请求）、`src/main/webAccess/server.ts`（web 网关复用）

## 1. 注册面与通道注册表

- **统一入口 `handle()`**：所有桌面 IPC 通道经 `src/main/ipc/handle.ts` 的 `handle(channel, fn)` 注册，不做 `ipcMain.handle` 直连。包装层提供三件事：重抛前统一记 `[ipc] <channel> failed:` 日志（渲染层大量 `void window.api.x()` 调用点的主进程侧唯一现场）；维护**通道注册表**（重复注册立即 throw 并带通道名）；`invokeIpcChannel`/`hasIpcChannel` 供 web 网关以合成 event 复用同一批 handler——不经 `handle()` 注册的通道进不了注册表，网关与对账守卫都看不见。
- **扩展面板方法登记**：`src/shared/extensions.ts` 的 `EXTENSION_PANEL_METHODS` 和 `isExtensionPanelMethod` 是 preload、web SDK、IPC 与 Host 共用的 typed method registry。`ui.confirm`、`agent.send` 和其他面板 SDK 方法都必须先登记，`extension:panelCall`、`extensionSurface:call` 在到达扩展代码前拒绝未登记方法，新增方法必须先补登记和回归测试。
- **注册链**：`index.ts` 启动时先挂 3 个早期自救通道（`app:boot:wait`/`app:relaunch`/`app:log-dir`），再按 `ipc.ts` 的 entries 注册表逐域注册（域清单以 `entries` 为准；每域作为一个 Runtime Kernel 服务域 `ipc:<id>` 注册，顺序即中断波及面：任一域注册期 throw，其后所有域不注册）。
- **通道身份**：`ipcCaller(event)` 提供宿主注入的桌面 sender 身份或 WebSocket 连接身份。需要向调用者推送事件的通道可使用 `sendEvent`，如扩展领域事件。渲染层参数不可指定连接身份或事件目的地。
- **寄信展示**：`mailPresentation:viewport` 和 `mailPresentation:depart` 限主工作台窗口主帧。上飞请求只释放同一寄件视图下由宿主签发的待寄 ID。寄件地址、正文和权限来自原寄信调用。收件界面收到 `messages:activity` 时，邮件已提交到邮箱。
- **会话信纸正文**：`sessions:readMailBody` 使用账本工作区、邮件 ID 和寄件人匹配普通信件，返回全文或空结果。读取独立于动画、Agent 读信和已读回执。
- **排队委派**  `tasks:observeDelegations` 接受 `{ workspaceId, queueId? }`，列出可见待办或返回精确回执。`tasks:cancelDelegation` 接受 `{ workspaceId, queueId, queueRevision }`。桌面和认证 Web 连接共用同一个 IPC 权限检查，拒绝未打开的工作区。竞争失败会带回现态与版本。返回类型见 `shared/delegation.ts`。
- **第二实例转发**：`app:second-instance` 是主进程锁持有者发给渲染层的 typed event，携带原始 `commandLine` 和 `workingDirectory`。主窗口尚未完成加载时由主进程排队，渲染层对绝对路径直接处理，对相对路径按工作目录解析后复用工作区打开入口。

业务视图通过 `useIpcEvent` 订阅同一个 `IpcEventMap`。`src/shared/ipcEvents.ts` 的 `IPC_EVENT_CHANNELS` 为 Electron preload、Web 客户端和 Web 网关提供共同的频道白名单。类型检查要求名单和事件映射中的频道一致，遗漏或拼错频道会报错。实际订阅、转发和调用者身份仍由运行时处理。频道和启用状态决定订阅生命周期，监听函数读取当前已提交的视图状态，关闭或卸载会退订。

渲染层 StoreProvider 使用类型化 IPC 订阅消费推送。启动快照分别读取会话、工作区、配置和运行时，收到启动恢复事件后重试，并丢弃上一轮迟到结果。工作区关闭桥接持有准备事务、界面锁和 IPC 回执，清理时回滚未完成事务。

`src/preload/index.ts` 逐项声明允许调用的通道。无参方法用 `noArgs`，原样转发位置参数的方法用 `forward`。参数元组限定槽位数，调用时省略的可选参数仍传 `undefined`，多余参数会被忽略。需要组装对象或订阅事件的方法单独处理。

### 桌面与 Web 共用的请求

[`ipcRequests.ts`](../../src/shared/ipcRequests.ts) 的 `invokeChannels` 将公开方法映射到主进程通道。桌面 preload 显式引用它，Web 的 `CHANNEL_OVERRIDES` 合并它，接收方按同一通道注册。表中包含轮次改动、扩展中心、运行时预检，以及聊天历史、工作区文件、Claude 状态和交互卡片的特殊通道名。其他方法仍沿用各自已有定义。

轮次 Diff、扩展包操作、目录刷新和运行时预检还共用参数转换函数。Web 只在序列化前调用一次 `ARG_PACKERS`。登记通道不授予权限，主进程仍校验调用者、参数与资源归属。改动这些方法时运行 `npm run test:unit -- web-ipc-transport.spec.ts`，核对真实 preload 和 Web 请求帧，并将轮次、扩展请求送进主进程分派器。

### 桌面账号

`accountSync:run`、`accountSync:editing` 只接受主工作台窗口的实际主帧，校验页面地址和参数。`accountSync:applied`、`accountSync:attention` 只推送刷新信号和处理原因。注册、密码登录、改密及重置分别使用 `register`、`passwordLogin`、`setPassword`、`resetPassword`。重置要求 `discardCloud: true`。密码与验证码只在请求中短时使用，状态、事件与日志不含密码。旧版迁移、设备授权与模型凭据的边界见[账号与同步](account-sync.md)。

### 桌面 SSH 工作区

`sshWorkspace:list / chooseKey / discover / select / attach / browse / overview / change / connect / cancel / focus / disconnect / forget / hosting` 仅接受本机主工作台的主帧。主机核验返回指纹与可选的旧指纹，私钥选择返回句柄和文件名。`discover` 仅收 SSH 登录参数，返回候选工作区和短期选择句柄，恢复已中断的原窗口时直接返回连接 ID。`select(requestId, choiceId)` 复用已认证的连接，只接受本轮发现签发的选择。`attach(requestId, choiceId)` 只连接所选实例，`browse(id, requestId)` 在现有连接上签发新选择。`overview(workspaceId, localOnly?)` 读取设备、权限和仓库匹配状态，`change(workspaceId, input)` 变更任务分担、接收授权或本机并发上限。详见[跨设备调度](device-dispatch.md)。`connect` 保留手动网址兼容路径。`cancel(requestId)` 释放连接尝试和等待选择的通道。`hosting(enabled?)` 获取或设置本机发现状态。事件 `sshWorkspace:changed` 只通知桌面重新获取状态。网页拒绝该命名空间。参数、凭据生命周期和重连规则见 [SSH 工作区](ssh-workspaces.md)。

### GUI 会话操作的请求编码

`deviceExecution` 标识的跨设备代理会话仅发送任务文字。本机模型、参数、思考、模式、原生设置及权限变更会返回明确错误，需打开执行端远程工作区调整。

桌面 preload 和 Web 的 `ARG_PACKERS` 共用 `src/shared/agentSessionIpc.ts` 中的编码函数。`sessionPayloads` 负责模式、原生配置、模型参数、思考档、排队消息操作、会话分叉和 Codex 模型查询。中断、召回和计划操作另有独立函数，桌面用 `Parameters` 取得调用签名，主进程用 `ReturnType` 接收载荷。普通中断保留字符串会话 ID，保留队列时发送单个对象。召回传会话及可选消息 ID。计划操作保留原卡片 ID 和修订意见。发送端类型无法替代主进程对会话归属、计划版本和动作的运行时检查。回归见 `test/unit/agent-session-transport.spec.ts` 及 `test/unit/node-main/gui-cold-browse.spec.ts`。

## 2. 返回值合同规范（核心规范）

- **新通道一律返回 `{ ok: boolean, error?: string }` 或等价的可判别联合（discriminated union）**；富数据通道在 `ok:true` 时携带载荷字段。
- **禁止用裸 `boolean` / 裸 `undefined` 作为「操作失败」信号**：裸 `false` 三义混淆（宿主未就绪 / 目标不存在 / 操作被拒），调用方无法区分，也就无法给用户可行动的提示。
- **失败必须带 `error` 文案**；「宿主未就绪」守护模式参照 agentSession 域既有形态：`{ ok: false, error: 'GUI 会话宿主未就绪' }`（良性 `false` 不带 error）。
- **对外合同**：extension 扩展面板的 `ma.ui.confirm` 返回 `{confirmed, cancelledBy?}`；调用者检查 `confirmed`，不能把整个对象当成布尔值。
- 扩展管理 `extensions:preserveTransaction` 返回 `{ok:true,preservedPath}` 或 `{ok:false,error}`，只在用户确认保留冲突现场后将事务记录归档；工作区和当前事务状态在主进程重新校验。
- 收藏夹 `workspaceBookmarks:read` / `workspaceBookmarks:change` 返回 `{ok:true,snapshot,cleanupError?}` 或 `{ok:false,error}`。读回执可携带迁移清理错误，快照仍可用。修改回执在项目收藏文件写入后返回。

## 3. 遗留形态登记（触碰时对齐，不做一次性大改）

存量约 362 个通道不做专项合同改造（批量改合同的风险大于收益），以下遗留形态在**各自下一次触碰的批次**顺手对齐本规范：

- **裸布尔遗留**：`workflow:delete` 返回裸 boolean（与同文件 `workflow:overview` 返回富对象并存）；themes/extensions/workflow/sessions 各域的删除族同属此类。
- **域文件错位遗留**：`chat:switchModel` 注册于 `src/main/ipc/fs.ts`——chat:* 前缀 12 个通道中 11 个也都在 fs.ts，属域归属整理欠账的历史遗留；位置维持现状（本次不搬），下次触碰该族时再议是否挪回 sessions/agentSession 域文件。
