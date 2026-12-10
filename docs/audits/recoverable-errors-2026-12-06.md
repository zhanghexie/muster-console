# 用户操作可恢复错误审计

基线为 `b5b71e6`。这次检查沿着聊天、模型选择、文件、CLI 启动及 Git 的用户入口追到主进程，记录了 12 处可以继续原操作或直接提供处理入口的失败路径。会话切换的修复提供了参照。已有会话可读、资源正在准备或配置快照刚更新时，宿主先完成可验证的准备，成功后直接呈现操作结果。确实需要用户介入时，提示应给出当前对象、尚未完成的动作和可点的下一步。会话 ID、进程和 Git 的原始错误留在诊断详情。 [Harness 切换的会话登记](../../src/main/agentSession/host/harnessSwitch.ts#L17)

## P1

| 用户遇到的问题 | 可以做的恢复 | 验收条件 |
| --- | --- | --- |
| 重启后能看旧消息，点「重试」「重新编辑」或「从此分叉」，以及处理旧计划卡时，仍可能收到「GUI 会话未打开」。四条入口直接调用分叉或执行路径，缺少已有会话的宿主登记。 | 在用户动作入口登记原会话，再按需恢复执行状态。按原消息或计划卡核对操作对象。普通历史分叉继续用分页读取。 | 用可读但未登记的会话重复四种点击。验证重试只执行一次、召回只回填原文、分叉使用原截点、计划只作用于仍有效的卡片。等待期间归档或清空时取消。 [重试和召回](../../src/main/ipc/agentSession.ts#L153) · [计划入口](../../src/main/ipc/agentSession.ts#L550) · [分叉守卫](../../src/main/agentSession/host/sessionOps.ts#L49) |
| 已有会话的「配置权限」开关或 Core 权限档报「会话未打开」。冷状态的持久化路径仍要求已经登记。 | 校验会话和权限后补登记，复用原有设置持久化。用同一会话的最新配置校验权限档和来源。 | 重启后在同一会话保存设置，检查持久值和 UI 回执。登记和写入期间没有加载完整历史或启动引擎。工作区或会话换代取消旧写入。 [权限开关](../../src/main/agentSession/host/settings.ts#L44) · [冷模式设置](../../src/main/agentSession/host/settings.ts#L119) |
| 前台发送补登记后，旧会话 writer 还在清理时，执行物化仍会让这次发送失败。现有代码能区分清理进行中和清理失败，也有等待同一次清理的屏障。 | 对仍在进行的清理短暂等待，完成后重验会话、配置及发送是否已被停止，沿用本次提交身份继续。等待超时保留输入并在原处给「重试发送」。 | 人为延迟旧 writer 释放，原消息仅提交一次。分别验证停止、归档、切换来源和清理拒绝时原操作及时收口。 [发送入口](../../src/main/ipc/agentSession.ts#L110) · [清理状态和屏障](../../src/main/agentSession/host/retirement.ts#L93) · [执行物化](../../src/main/agentSession/host/lifecycle.ts#L43) |
| 冷会话里执行 `/compact`，收到「先发一条消息再压缩」。已有历史但还没连接引擎时，当前入口提前返回。 | 对支持手动压缩且原生续聊身份可确认的历史会话，标记「正在恢复会话」，用已有连接流程接回原会话，执行这一次显式压缩。新会话没有历史时说明「暂无可压缩内容」。 | 使用带有效原生句柄的旧会话验证只发生一次压缩请求，没有新增用户消息。原生历史无法确认、分叉投递未结算或回合并发时保留原有保护。 [手动压缩](../../src/main/agentSession/host/messaging.ts#L607) · [连接入口](../../src/main/agentSession/host/connection.ts#L100) · [Composer 入口](../../src/renderer/src/chatSurface/ChatSurfaceView.tsx#L614) |
| 从聊天打开文件，右侧面板稍慢就提示「文件面板尚未就绪」。请求已从状态槽取走，约两秒后被释放，面板随后挂载也不会继续打开。 | 由文件面板的就绪回执消费待打开请求。等待时保留原 `FileRef`、行号和请求身份，超时在原位置提供「重新打开文件」。 | 模拟面板在现有超时后才挂载，文件仍在原位置打开一次。切区、换会话或解除源根时丢弃旧请求，保留原有打开权限核验。 [请求消费](../../src/renderer/src/hooks/useRightWorkspaceFileRequest.ts#L15) · [面板挂载](../../src/renderer/src/panels/SideToolsPanel.tsx#L356) |
| 打开旧对话或恢复丢失的实时消息时，历史分页首次读失败会显示错误文字。聊天主视图的告警没有就地重读按钮。 | 对可识别的短暂读失败，按同一消息锚点做一次有界重读，保留已读内容。最终失败在对话里提供「重新读取历史」。 | 模拟首次分页失败、第二次成功，检查阅读位置、旧内容和实时增量都保留。持续失败仍可手动重读。分页始终保持原上限。 [读取与错误收口](../../src/renderer/src/chatSurface/agentSessionSurface.tsx#L1006) · [历史提示](../../src/renderer/src/chatSurface/ChatSurfaceView.tsx#L717) |

## P2

| 用户遇到的问题 | 可以做的恢复 | 验收条件 |
| --- | --- | --- |
| 选择 Harness 或模型时，另一个更新改了目录代次，正在打开的选择器会提示「模型目录已变化，请重新读取」。目前读取可能落到错误状态，等用户点重读。 | 遇到可区分的代次过期且目标身份相同时，合并请求并重读一次目录。保留仍有效的选择。选项消失时回到对应控件请用户重选。 | 探测期间更新同一目录，当前选择器获取新快照。旧目录返回、切换工作区或引擎时取消旧请求。保存继续校验新快照和用户选择。 [目录版本校验](../../src/main/agentSession/harnessPickerCatalog.ts#L148) · [读取错误处理](../../src/renderer/src/hooks/useHarnessPickerCatalog.ts#L56) · [重读按钮](../../src/renderer/src/components/HarnessModelPicker.tsx#L289) |
| 磁盘或共享目录暂时掉线后，文件树保留「文件监听失败」。同一个目录恢复上线，通常要等下次配置同步或用户点刷新才会重建句柄。 | 主进程对短暂不可达或句柄失效做限次退避，确认仍是原登记目录后单飞重挂，通知界面更新并补读展开目录。持续权限失败给具体处理动作。 | 模拟同一路径恢复、旧句柄晚到、监听风暴、源根已移除以及路径指向其他物理目录。恢复后补读树，保留脏编辑冲突保护。 [刷新服务](../../src/main/workspaceFsWatcher.ts#L70) · [失效事件](../../src/main/workspaceFsWatcher.ts#L165) · [手动恢复回归](../../test/workspace-fs-watch-roots.mjs#L97) |
| 应用运行期间，已启用的内置 CLI 启动脚本副本丢失，创建会话被预检挡住，提示到设置页「恢复开箱」。重启已有种子补齐逻辑，设置中的恢复会覆盖条目。 | 启动操作遇到已知内置脚本缺失时，从同版本可信内置种子只补缺失文件，刷新该模块并重跑一次预检。设置的只读探测继续报告现状。 | 模拟内置副本被删除且种子可读，原启动继续，启用状态、参数和用户自定义脚本不被覆盖。种子缺失、安装不完整或外部 CLI 未安装时给对应处理入口。 [预检判定](../../src/main/runtime/preflight.ts#L113) · [启动闸门](../../src/main/sessions/createTerminal.ts#L393) · [启动补种](../../src/main/runtime/host.ts#L191) · [恢复条目](../../src/main/runtime/host.ts#L592) |
| 新 worktree 分支没有上游，普通「推送」可能只返回 Git 的错误文本。创建 PR 的路径已有指定分支建立上游的能力。 | 把缺上游映射成「发布分支」，显示候选远端和目标分支供确认。多个远端由用户选择，提交和推送地址在发出前重新核对。 | 用本地裸仓模拟首次推送和第二次普通推送。验证切分支、远端地址改变、已有分支分叉时中止本次发布。推送保持非强制。 [普通推送](../../src/main/git/service.ts#L1254) · [指定分支推送](../../src/main/git/service.ts#L1258) · [错误回执](../../src/renderer/src/panels/gitpanel/GitRemoteFeedback.tsx#L77) |
| GitHub PR 列表或详情收到 HTTP 401，只提示重新连接。已有凭据续期会在本地到期时间临近时执行，API 提前退回 401 时没有走这条路径。 | 同一账号还有刷新令牌时，复用并发合并的续期流程，刷新后重发一次只读查询。续期确实失败时，在提示旁直接提供「重新连接 GitHub」。 | 模拟提前 401、续期成功及多个请求同时收到 401。用户断开或换账号后取消旧查询。PR 创建、评审与评论这类写请求保留单次发出语义。 [凭据续期](../../src/main/git/githubAppAuth.ts#L185) · [HTTP 错误](../../src/main/git/githubHttp.ts#L44) · [PR 请求](../../src/main/git/githubPrClient.ts#L104) |
| 跨仓 worktree 合入预检遇到短暂的 `index.lock` 或 `HEAD.lock`，立刻停止并要求用户重试。供应锁的 Git 进程可能随即自行结束。 | 开始合入前对瞬时锁做短暂、可取消的等待，锁释放后重做只读预检和提交 SHA 核对。锁持续存在或检测到 merge/rebase 时给出仓库与处理入口。 | 模拟瞬时锁消失、锁一直存在、审批后提交变化与已有部分仓合入。只在合入前等待，保留 Git 自己的锁和已落定的合入回执。 [Git 状态守卫](../../src/main/git/worktreeTaskIntegrate.ts#L38) · [合入预检](../../src/main/git/worktreeTaskIntegrate.ts#L178) · [逐仓结果](../../src/main/git/worktreeTaskIntegrate.ts#L273) |

## 基线探针

在 macOS 上使用隔离测试数据做了 7 条临时探针，复现冷会话的重试、召回、分叉、切档和计划卡处理全部被登记状态挡住，补登记后原操作可以完成。还确认了 writer 释放前后执行物化的差异，以及文件面板迟到后原请求已丢失。临时探针与现有冷会话、历史分页、文件路由和 Git 回执测试共 48 项通过。文件监听现有用例证实手动重挂有效，开箱脚本用例证实启动补种路径存在。预检和统一 Harness 选择器的定向测试也通过。其余候选来自当前代码路径审查，真实供应商和 Windows、Linux 桌面尚待后续验收。 [冷会话夹具](../../test/unit/node-main/gui-cold-browse.spec.ts) · [文件路由夹具](../../test/unit/right-workspace-file-request.spec.tsx) · [启动补种回归](../../test/runtime-builtin-script-refresh.mjs)

## 修复入口

上表记录基线行为。P1 与 P2 的实现、保护条件和下一步入口见对应功能文档。宿主利用本机资源和只读查询恢复运行，用户原本请求的发送、计划执行和压缩在确认当前目标后继续。诊断通过宿主日志和编排事件保留。

- 冷会话、待发送消息、手动压缩与历史重读。[GUI 会话恢复](../features/gui-worker-session.md#冷浏览与执行物化)
- 模型目录、文件面板就绪与监听恢复。[Harness 目录](../features/gui-harness-integration.md) · [文件面板](../features/files-panel.md)
- 创建时补齐 CLI 脚本、分支发布、GitHub 授权和合入预检。[Runtime 预检](../features/runtime-preflight.md) · [Git 操作](../features/git-operations.md) · [PR 审查](../features/pr-loop.md) · [隔离 worktree](../features/isolate-worktree.md)

## 修复验证

- 117 项定向组件与主进程测试通过。类型检查与渲染层 Effect 边界守卫通过。[冷会话操作](../../test/unit/node-main/gui-cold-browse.spec.ts) · [历史读取](../../test/unit/agent-session-history-range.spec.tsx) · [文件路由](../../test/unit/right-workspace-file-request.spec.tsx)
- 7 组定向逻辑及集成测试通过。分支发布与合入锁使用本地真实 Git 仓库，GitHub 提前拒绝令牌使用模拟 HTTP 响应。[分支发布](../../test/git-interaction-safety.mjs) · [合入](../../test/task-worktree-integrate.mjs) · [GitHub 续期](../../test/git-pr.mjs)
- macOS Electron 的历史与权限恢复、Codex 模型参数和分支发布三条链路通过。操作系统真机覆盖限于 macOS。[历史与权限](../../test/e2e/native-harness-history.spec.ts) · [模型参数](../../test/e2e/codex-model-menu.spec.ts) · [发布分支](../../test/e2e/git-publish-branch.spec.ts)
