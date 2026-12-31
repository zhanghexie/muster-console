# 跨设备调度

本机 A 拥有调度、看板、任务树和交付记录。另一台电脑 B 通过 [SSH 工作区](ssh-workspaces.md) 使用的同一条连接，按需接收独立的开发任务。在 A 点「选择工作区…」才会进入 B 的工作台。派活不需要把 B 切到对应项目。

## 如何使用

1. A、B 各自在桌面集序中打开同一 Git 仓库，默认源目录指向各自的主仓根目录。先在 B 同步 A 要派活的提交，配置好对应的 Harness 和模型。两端当前分支可以不同。
2. B 运行 SSH 服务，允许使用运行集序的系统账号通过 SFTP 和端口转发连接。开启网页访问，在「设置 → 设备与连接 → 这台电脑」核对 SSH 自动发现，对当前项目开启「允许接收任务」并选上限。接收授权默认关闭。
3. A 在调度面板点「执行设备」，或在「设置 → 设备与连接 → 其他电脑」添加设备。首次 SSH 登录要核对主机指纹。有已连接的自动发现记录时直接使用它。仅打开窗口、保存登录记录或发现同一仓库都不会开启分担。
4. 在 B 的设备条目开启「分担本机任务」。核对仓库、远端目录和并发数。同一仓库有多份符合条件的副本时用下拉框指定一份。需要限制 A 的负载时，可在 A 的「这台电脑」单独调低「本机并发上限」。
5. 在 A 正常派活。看板卡片和任务输入栏显示实际执行设备。在 A 可发文字、退回和停止任务。忙时追加文字会排队等待下一回合，不支持中途插话。模型和工具权限由 B 设置，A 的代理会话不接受修改执行配置的请求。遇到 B 的权限审批或需要查看完整工具执行记录时，点「选择工作区…」打开 B 的项目。关闭这个窗口不取消任务。关掉分担后，后续新任务留在其他可用设备或本机，已建立的任务仍归原设备。

A 的调度使用 A 的模型配置，B 的 Worker 使用 B 上配置的账号和权限。两端若配置的是同一个计费账号，消耗仍会计入同一个账号。连接使用系统账号级的工作台授权。项目接单开关只约束自动派活，不限制该账号原本对远端工作台的访问。

## 派发规则

- 普通调度有本机空闲且没有本机活跃 Worker 时，优先在本机启动第一项。已有本机工作时，额外的独立任务按已用并发比例从低到高尝试已开启的设备。名额计算包含启动中的任务，远端代理不重复占本机执行名额。
- 每个工作区的本机上限默认跟随原有 `maxConcurrentWorkers`。本机可另设不超过 50 的上限，仅收紧、不提高原有上限。B 接收的任务也占该工作区的本机名额。两端分别允许 1–4 项并发，取双方和本机空位共同允许的范围，B 跨所有来源和项目最多同时接收 4 项。降低上限不会杀掉已运行的任务。
- 仅处理调度发起的、使用 GUI Worker 的单仓新隔离任务。默认根目录须为普通 Git 主仓，A 没有影响任务起点的未提交改动。未跟踪的集序私有目录不参与判断，其他未忽略的新文件也会阻止派发。附带文件、模型提及、对象引用、子代理、命令行、共享目录、多仓组等沿用本地路径。不会迁移现有会话。
- 设备离线、B 缺少提交或无法使用指定模型等情况在预留前后重新检查。未取得名额时继续走原本的本地并发和 FIFO 排队规则。队首需要等待时不会让后续任务越过它。队列重新读原始任务及附件清单判断资格，不能根据省略正文的占位记录推断。若任务快照损坏，沿用本机领取时的 `snapshot_unavailable` 提示，跳过异常项并继续检查后续任务。若 B 明确回复忙碌，A 使用原有队列计时器在 10 秒后重新检查队首。这样即使占用 B 的任务来自第三台电脑，A 也能在空位释放后继续派活。检查本身不启动模型回合。
- 两端默认根目录分别执行 Git 探测。网络 `origin` 以主机、端口和路径归一化，兼容常用 SSH、scp 及 HTTPS 写法，去除登录信息和结尾的 `.git`。本地路径、缺失 origin 和不明确的地址不能匹配。只传仓库标识摘要和提交 ID。每端授权另绑定工作区、根目录标识、物理路径与仓库标识，发出端还绑定连接记录和对端目录标识。换目录或换仓库须重新核对。

## 数据流与代码

| 位置 | 职责 |
| --- | --- |
| `SshWorkspaceButton.tsx`、`DeviceSharing.tsx`、`settings/DeviceSettings.tsx` | 共用紧凑设备列表，分别管理新窗口、任务分担和本机接单。调度入口位于 `AgentFloat` 和 `SchedulerOverview`，看板标识由 `BoardPanel` 传给 `BoardCard`。 |
| `src/main/ipc/sshWorkspace.ts`、`src/shared/sshWorkspace.ts`、`src/preload/index.ts` | 仅本机桌面主工作台主帧可用。`sshWorkspace:attach` 添加设备，`browse` 复用登录列出工作区，`overview(workspaceId, localOnly?)` 获取目录匹配、授权或本机并发，`change` 校验并保存 `share / receive / limit`。 |
| `src/main/deviceDispatch/preferences.ts`、`coordinator.ts` | Electron 用户数据目录的 `device-dispatch.json` 原子保存本机上限、接收与发出授权。通过设备变更信号刷新，授权与连接变化可重新检查队列。不写 Git 或同步配置。 |
| `src/main/tasks/delegate.ts`、`delegateQueue.ts`、`delegateProtection.ts` | 直接派活与队首重试共用路由、任务身份和预留流程。交付身份绑定设备。只在 A 注册代理会话，沿用原有的交付和审核。 |
| `src/main/deviceDispatch/protocol.ts`、`src/main/webAccess/server.ts` | 主进程经已认证的 SSH 转发向 B 回环地址发送 `POST /ssh-dispatch/v1`。仅接受无 Origin 的有效发现凭据，拒绝长期网页 Token、手动网址和普通网页调用。固定操作、严格解析和请求体上限。没有任意 IPC 转发。 |
| `receiver.ts`、`src/main/sessions/createTerminal.ts` | `inspect` 匹配已打开的项目，`reserve` 检查仓库、基准、模型和全机容量，预留 180 秒，可提前 `release`。`start` 复核授权和目录后在 B 创建隔离工作树与后台 Worker，记录 `deviceWorker`。后续回合沿用同一会话。 |
| `connection.ts`、`src/main/agentSession/host/{connection,turn,workerRoute}.ts` | A 的 `deviceExecution` 会话走远端连接，发送任务文本和交付要求。A 不为该 Worker 启动本地模型，不把本机模型凭据、记忆、技能或文件包复制给 B。B 按登记的 `worker.turn-prefix.device-execution` 指令在任务树提交并报告状态。 |
| `repository.ts`、`src/main/git/{service,worktreeCreatePlan,worktreeTaskCreate}.ts` | 双方的单仓任务树固定到 A 的同一提交。用现有跨平台 Git 参数和环境，避免接收外部命令、仓库路径或分支名。 |

## 回传和故障处理

- A 按任务和回合标识读取 `status`，显示回复文本。只有本回合明确的模型 `done` 或 `needs_you` 声明才会在校验结果后提交给 A 的交付流程，普通回复结束不等于完成。验收和合入仍在 A 进行，见 [Worker 交付](worker-delivery.md)。
- 发起端在转换附件或展开本地对象引用前拒绝这些输入。直接寄给任务的本地文字信件（含看板返工）按单封投递。不把本机“请去邮箱读取”的提醒发给 B。只在 B 确认本次模型输入后，A 才记录已读。其他收件人、宿主通知、外部消息授权、超长正文不随它转交。看板要求返工时继续使用同一会话和任务树，后续增量基于上次已接收的提交。
- `result` 只回传任务分支自上一次确认提交以来的 Git bundle，最多 16 MiB。A 在工作树操作锁内检查归属、分支、提交、对象和工作树状态，只允许快进本机该任务的隔离分支。即使是 Git 已忽略的本机文件，遇到同名提交也会停止快进。不会自动向上游拉取、推送、覆盖主工作区或合入主分支。提交中的内容会传输，不要把密钥等私密内容提交进任务分支。
- B 有未提交修改时，已提交部分可回传，剩下的保留在 B 并提示用户核对。基准不一致、A 的任务树有本地修改、增量过大或分支无法快进时需人工处理。请先在 B 确认现有成果，避免重做。
- 连接中断后，A 保留当前回合并提示重新登录。重连只查询原回合和结果，不能因没有收到启动回执就重新派发到其他电脑。`abort` 只针对原回合，无法确认停止时应检查 B。断开连接不会等效为停止远端进程。运行中不能忘记相应设备。退出应用会结束当前连接，跨进程重启不保证恢复轮询或自动重新调度。
- 这里没有额外开放系统端口。SSH 服务、SFTP、用户授权、可执行的 Git 和两端模型环境由用户准备。Windows、macOS、Linux 共用同一协议，认证差异见 [SSH 工作区](ssh-workspaces.md)。

## 验证

- `node test/run.mjs device-dispatch-git.mjs delegate-queue.mjs delegate-recovery.mjs mailbox-wake-errors.mjs ssh-workspace.mjs` 覆盖真实临时 Git 仓库、跨分支基准、并发、冲突、取消、凭据和回执丢失。
- `npm run test:unit -- test/unit/ssh-workspace.spec.tsx test/unit/remote-access-hook.spec.tsx test/unit/board-card-layout.spec.tsx` 覆盖入口、确认开关、多目录选择、本机预算及卡片。
- `npm run test:e2e -- test/e2e/ssh-workspace.spec.ts` 使用两个隔离 Electron 实例、测试 SSH 服务、临时仓库和两个可辨认的本地模型应答端，验证任务归属、排队、回传、重连与看板返工。此测试不代表各系统的真实远距离网络和凭据库验收。
