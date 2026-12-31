# 同一仓库跨设备调度，T3 Code、Orca 和 Symphony 怎么做

2026-12-31。对照 [T3 Code v0.1.18](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18)、[Orca v1.4.328](https://github.com/stablyai/orca/releases/tag/v1.4.328) 的发布源码、官方使用说明，以及 [Symphony 的可选 SSH 规范](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/SPEC.md#L2252-L2306) 和对应 Elixir 实现。另用两个临时克隆验证了代码交接。未登录竞品跑多机压测，本文没有实测吞吐量数据。集序部分是建议。

## 先看一件具体的事

Mac 上的一个项目已经开了两个工作会话，Windows 台式机也有同一个远端仓库。接下来交给调度的六件事，能否自动分出去，结果还回到原来的看板？

| 要解决的问题 | 现成的做法 | 对集序的启发 |
| --- | --- | --- |
| 两台机器的目录不同，如何认出同一个项目 | T3 Code 归并逻辑项目，Orca 区分共同项目和每台机器的实际检出 | 自动提示匹配，首次绑定到具体设备、仓库和目录 |
| 下一项工作应该去哪 | T3 Code 为新会话比较资源，Symphony 限制每台机器正在执行的数量 | 先看是否允许接和是否有空位，再看负载 |
| 谁保留任务、处理提问和返工 | Orca 把任务和每次派发分开，T3 Code 子线程做完可唤醒父线程 | 一个主调度收结果和验收，所有机器共用一份派单记录 |
| 机器掉线，是否换台重做 | Orca 对启动回执丢失复用原请求，Symphony 区分开始前的失败和已经产生副作用的尝试 | 新任务可另选机器，已经接单的先核对 |

## T3 Code 如何给新会话选机器

Web 和桌面在连接至少两台机器后，可按客户端打开负载均衡。项目可以按仓库、仓库下的相对目录分组，或保留每个检出。仓库分组键优先取 origin 的规范化标识，缺少可用仓库标识时可退到设备和目录。相同文件夹名不够。[远程访问手册](https://t3.codes/docs/remote-access) · [分组逻辑](https://github.com/pingdotgg/t3code/blob/v0.1.18/packages/client-runtime/src/state/projectGrouping.ts#L174-L221) · [仓库标识](https://github.com/pingdotgg/t3code/blob/v0.1.18/packages/contracts/src/environment.ts#L325-L341)

1. 发送草稿前先筛出已连接、项目匹配且能使用所选模型服务的环境，还要检查引用的会话能否读取。自动路由找不到合适主机时，输入区会提示用户选择机器。[候选过滤](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/web/src/components/chat/useDraftEnvironmentRouting.ts#L139-L190) · [发送前提示](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/web/src/components/chat/composerSend.logic.ts#L49-L99)
2. 设备偏好为优先、正常、少用、仅手动，对应权重 100、50、25、0。自动选择排除超过 15 秒的资源快照、CPU 利用率至少 95% 或可用内存比例不超过 5% 的主机。优先选择没有被标为经常离线的候选，同一类里比较「权重 × CPU 数量 × CPU 空闲比例 × 可用内存比例」。这些数字是这个版本的取值。[设备偏好](https://github.com/pingdotgg/t3code/blob/v0.1.18/apps/web/src/components/settings/LoadBalancingSettings.tsx#L17-L22) · [评分函数](https://github.com/pingdotgg/t3code/blob/v0.1.18/packages/client-runtime/src/load-balancing.ts#L3-L46)
3. 跨机委派另有单向环境授权。派出的子线程在目标机运行，完成后唤醒父线程。按当前官方说明，跨机新建的隔离工作树在可用时从目标项目的远端默认分支开始，依赖功能分支时需提供可取的提交或补丁。手动迁移空闲线程另有流程，能带走部分未推送提交和文件，不能据此假设每次跨机派活都会同步当前目录。[委派与基准版本](https://t3.codes/docs/subagents) · [环境授权和迁移](https://github.com/pingdotgg/t3code/blob/v0.1.18/docs/user/remote-access.md#L103-L133)

这段自动选机发生在新会话的客户端路径。没有证据表明所有调度子任务都走同一套评分，或多个客户端同时提交时会共同预留机器容量。集序需要接单端在启动前确认名额，避免短时间内的多项任务都选中同一台空闲机。

## Orca 如何把任务交给另一台机器

创建工作树时可以在「Run on」里选择 SSH 主机。跨机编排还有另一条路径，协调者把 Worker 派到配对的 Orca Server。后者要求目标服务自己的仓库已就绪，不能把它登记的下一级 SSH 主机直接当作这次派发的本地仓库。[运行方式](https://orca.dev/docs/ways-to-run) · [跨机 Worker](https://orca.dev/docs/cli/orchestration)

- **认仓库。** 先按共同的 `projectId` 匹配，再用目标机自己的 `repoId`。同一台机器有多个可用检出时按用户选择确定。实现优先使用显式关联或代码托管平台身份，也能用 Git 远端规范化标识，缺少跨机标识时保留单机身份。[项目标识](https://github.com/stablyai/orca/blob/v1.4.328/src/shared/project/host-setup/project-host-setup-projection.ts#L106-L128) · [检出选择](https://github.com/stablyai/orca/blob/v1.4.328/src/cli/skills/guides/orchestration/references/placement-and-remote.md#L83-L135)
- **选机器。** 随版本发布的协调者指南优先遵守用户指定，再考虑本次运行已用的检出、本机和唯一就绪的服务器。有多个可用远端且未决时问一次。本机已登记但未就绪时报告问题。这里描述的是协调者的操作规则，不能推断出 CPU 自动均衡。[选机顺序](https://github.com/stablyai/orca/blob/v1.4.328/src/cli/skills/guides/orchestration/references/placement-and-remote.md#L98-L135)
- **收回执。** 一项任务可有多次派发，后续操作指向本次派发。目标机使用自己的检出、凭据和 Agent。远程启动请求丢回执时，相关实现以同一请求 ID 在限时内重试。指南要求无法确认旧进程已停时避免自主重派。[任务与派发](https://orca.dev/docs/cli/orchestration) · [执行环境](https://github.com/stablyai/orca/blob/v1.4.328/src/cli/skills/guides/orchestration/references/placement-and-remote.md#L157-L161) · [丢回执处理](https://github.com/stablyai/orca/blob/v1.4.328/src/main/runtime/orchestration/federation/remote-owned/resend-lost-start.ts#L15-L38) · [恢复规则](https://github.com/stablyai/orca/blob/v1.4.328/src/cli/skills/guides/orchestration/references/recovery-and-cleanup.md#L19-L49)

## Symphony 如何控制总量

Symphony 的可选 SSH 扩展由一个调度器负责认领、重试和核对。参考实现先剔除已达每机上限的主机，若偏好的原主机可用就沿用，否则按调度器记录的在跑数量从少到多选，同数时按配置顺序。全部满额返回无容量，等待后续调度。这个数量只覆盖该调度器掌握的运行记录。[SSH 规范](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/SPEC.md#L2252-L2291) · [选机实现](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/elixir/lib/symphony_elixir/orchestrator.ex#L1281-L1339) · [容量测试](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/elixir/test/symphony_elixir/core_test.exs#L1211-L1256)

[Sortie 的 SSH 扩容指南](https://docs.sortie-ai.com/guides/scale-agents-with-ssh/)也给出全局和每机限额取较严值的示例。对集序，建议单独设置整机和项目上限。多个工作区、多个接单来源共享设备时，由设备统一扣除已在运行和已预留的数量。

## 两个克隆之间的交接实验

同一个远端地址只能帮助认出项目。T3 Code 和 Orca 都有从目标项目默认分支创建隔离工作树的情形，用户当前开发的分支可能尚未推送。[T3 Code 跨机委派](https://t3.codes/docs/subagents) · [Orca 基准分支](https://github.com/stablyai/orca/blob/v1.4.328/src/cli/skills/guides/orchestration/references/placement-and-remote.md#L17-L19)

在 macOS、Git 2.54.0 下用本地裸仓库、两个独立克隆和模拟文件做了以下验证。只允许 Git 本地文件传输，未使用真实仓库、账号、SSH 或模型。

| 操作 | 观察到的结果 |
| --- | --- |
| A 和 B 从同一个裸仓库克隆。A 新增本地提交，两边各自修改同一文件并写入模拟 `.env` | 两边 origin 相同，B 找不到 A 最新的提交对象 |
| 从已知共同提交到 A 的任务基准制作增量 Git bundle。B 验证后导入临时引用，从指定提交建独立 worktree | B 能看到任务基准中新加的文件。两个原目录的未提交修改和模拟 `.env` 都没进入任务树 |
| B 在任务树修改并提交，只把基准之后的提交打包。A 核验并导入候选引用，再让缺少基准的第三个仓库验证同一份包 | A 看到预期的单文件差异，第三个仓库拒绝缺少前置对象的包 |
| 从原基准另建分支改同一行，用 `git merge-tree --write-tree` 预检 | 报告冲突文件。两个原检出的 HEAD、状态和本地文件内容均保持原样，裸仓库分支未变 |

[Git bundle 手册](https://git-scm.com/docs/git-bundle)说明了增量传输和前置对象校验。实验只验证 Git 对象的往返与冲突预检。提交历史本身可能含敏感内容，实际派单要限制传输范围、核对授权、明确列出待传入的未推送提交。子模块、LFS、超大包、断点续传以及 Windows 和 Linux 真机待验证。

## 集序第一版的产品建议

**一个仓库指定一个主调度，其他获准设备提供可用的工作会话。** 用户留在原调度对话和看板里。主调度决定拆哪些事、哪些有依赖、怎样验收。宿主选择执行设备并处理排队、心跳和重连，轮询不消耗模型回合。

1. **双端配对一次。** 两台电脑都运行集序。利用 [SSH 发现](../features/ssh-workspaces.md)找到目标实例，按同一 Git 远端提议关联。两个传输写法可根据可信主机和仓库路径匹配，区别同名仓库、fork、多个检出和子目录。首次确认具体目录、谁能派给谁、允许的运行时和并发上限。现有 SSH 工作台连接的授权范围较大，选择项目还可能切换对方活动区。后台派活应单独限定项目与动作，关闭查看窗口不影响任务，不能顺带取得其他项目的访问权。
2. **按任务挑设备。** 在工作区的「自动派活」中设置「协作设备」，默认仅本机，可将笔记本设为「只调度」。对每个已就绪的独立任务，先过滤平台、工具、模型、登录、仓库基准和授权，再扣除其他工作区的占用和正在启动的会话。有空位才比较负载。B 最终确认预留，满额就让 A 留在队列里。模型服务的账户额度单独考虑，两机共用一个账户时仍可能同时受限。
3. **交接明确版本。** 第一版只派已有仓库的新隔离任务。目标机必须能取得指定提交才开工，优先使用已存在的对象。缺少已授权的提交可采用上述增量传输。依赖未提交编辑的任务默认留在原机，避免复制整个工作区。每台电脑用自己的运行时、依赖和凭据，专属系统操作交给匹配的系统。预计会改同一块代码或有先后依赖的任务串行执行。
4. **在原看板收回结果。** 每张远端任务卡显示执行设备，能查看进度、追问、停止和返工。任务身份和每次尝试分开。B 回传候选提交、基准、改动摘要、测试和必要证据。A 先核对归属和版本，再按原有验收权限逐项预检、合入。目标分支前移就重验。仅收到“完成”消息不能认定已合入，也不自动公开推送。
5. **断线不重复开工。** 已明确拒绝且未启动的任务可以另选主机。启动回执丢失或运行中断线，标记「等待核对」，重连查询原请求和原会话。已确认派出后不能凭超时在其他机器复制任务。主调度离线时，执行端可完成已接任务并保存结果，恢复后补回执。第一版不自动更换主调度。

集序现有的[并发队列](../features/worker-routing.md)、[隔离工作树](../features/isolate-worktree.md)和[交付核验](../features/worker-delivery.md)可以沿用各自的职责。当前并发计数以工作区为单位，[运行监视器](../features/process-monitor.md)按面板生命周期采样。还需要整机统一预留、范围受限的远程派发、跨机结果导入和核对，不能直接把远端路径当作本机已登记工作树。

建议用八项互相独立的任务验收。A 最多同时执行两项，B 最多四项，项目总上限至少六项。先验证两台机器并行且多出的两项等待，再分别模拟 B 启动时丢回执、执行中断线、目标分支前移、用户撤销接单权限。验收重点是没有重复启动、没有跨授权写入、任务对应正确提交、回到同一张卡片，并且两台电脑可以继续做自己的事。
