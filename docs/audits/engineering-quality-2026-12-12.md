# Muster Console 工程质量与开发流程审查

2026-12-12 · 本地 dev `efab7774`。与本地 origin/main `01c6c1f4` 的文件树相同。比较起点为 11 月 26 日首次开源提交 `81378d2e`，最后一个样本为 12 月 10 日。本文重点审查桌面工程、Web 适配和从提交到发布的验证路径。

## 决策摘要

建议保留现有 Electron 分层、严格类型检查、分层测试和三平台发布。第一笔投入用来保证同一个用户动作在不同入口得到相同结果，第二笔投入用来让关键回归在改到对应源文件时被选中。之后再缩小会话模块间的相互依赖。按文件长度批量拆分或以测试减半作为首要目标，都会错过本轮实际复现的问题。

| 顺序 | 发现与证据强度 | 用户或开发者承担的成本 | 建议的第一个交付 |
|---|---|---|---|
| 1 | 直接对比两端参数，3 条会话操作不一致 | Web 计划修订丢内容，召回参数不完整，中断时队列保留意图丢失 | 3 条通道共用编码函数，补桌面与 Web 对照测试 |
| 2 | 回放选测清单，主进程专测未入选，大批量提交挤掉间接回归 | 维护了测试仍可能带着回归合入，定位时间延后 | 补主进程匹配，给高风险行为保留名额，输出跳过原因 |
| 3 | Git 历史与工作流核对，最近 10 次主线合并均来自 dev | 多个独立问题挤到发布批次才一起验证 | 保留发版分支，在独立变更进入 dev 前提供快速反馈 |
| 4 | 转译后的模块依赖图，GUI 宿主最大互相可达组从 6 增至 18 | 故障恢复、回合结束、队列推进难以单测和独立修改 | 先移除故障处理对回合实现的直接依赖 |
| 5 | 源码抽查，面板身份校验和会话严格保存存在重复 | 同一规则要在多个分支维护 | 分两次提取小函数，保留各动作差异 |

## 质量有没有提高

| 同口径指标 | 11 月 26 日 | 12 月 10 日 | 判断 |
|---|---:|---:|---|
| src 下 TS / TSX 文件数 | 1,940 | 2,206 | 新增 266 个文件 |
| 物理行数，含注释、空行和声明 | 327,695 | 351,493 | 净增 23,798 行，约 7.3% |
| 千行及以上文件数 / 行数占比 | 35 / 16.1% | 37 / 16.0% | 整体集中度基本稳定 |
| 函数体所在声明跨度超过 300 行 | 78 | 75 | 部分长函数收缩，仍需看职责 |
| 显式 any 类型节点 / as any | 59 / 9 | 56 / 9 | 严格类型约束下，显式绕过没有随规模增长 |
| preload 主入口字面量 invoke 通道去重 | 462 | 484 | 跨端对齐的维护面扩大 |
| SessionsService 方法数 | 148 | 171 | 会话入口继续承担新职责 |
| GUI 宿主最大循环依赖组 | 6 | 18 | 变更影响在局部扩大 |

有两个值得保留的做法。其一，[Node](../../tsconfig.node.json) 和 [Web](../../tsconfig.web.json) 开启 strict 和 noUnusedLocals，事件名单已有[类型对账](../../src/shared/ipcEvents.ts)。本次渲染层 Effect 守卫通过，扫描 744 个文件，零违规。这个结果只说明直接调用符合登记边界，无法评价每个资源的清理时序。

其二，去掉首次导入和合并提交后，共 329 个提交，其中 189 个触及 src 的 TS / TSX。186 个同时改了 test/，180 个同时改了 docs/features/。按标题以 fix 单词或“修复”开头筛选，93 个样本中 92 个同步改测试。同步维护习惯很强。文件同改包含删除、维护夹具等情形，无法据此推算缺陷率、覆盖率或断言有效性。

**综合判断**　代码增长期间，长函数数量和显式 any 控制得住，部分大视图也在缩小。接口一致性和会话模块独立性仍是薄弱点。现有样本不足以断言线上故障率在下降。

## 一次测试全绿的跨端差异

[桌面 preload](../../src/preload/index.ts#L451) 手工把位置参数转成对象。[Web 代理](../../src/renderer/src/webApiShim.ts#L476) 按方法名找通道，[发送前](../../src/renderer/src/webApiShim.ts#L165) 再走[另一份参数表](../../src/shared/webApiPacking.ts#L16)。网关[传入参数数组](../../src/main/webAccess/server.ts#L1093)，公共分发层[按位置展开](../../src/main/ipc/handle.ts#L197)。同一份主进程处理函数接收两端请求。

我用 TypeScript 在内存中转译两端入口。桌面用假的 ipcRenderer.invoke 记录参数，Web 调用实际 makeNamespace 和 GatewaySocket.invoke，在 enqueueFrame 处截取，不连接网络。以下为合成输入，省略相同的通道名前缀。

| GUI 操作 | 桌面发送的参数数组 | Web 发送的参数数组 | 影响 |
|---|---|---|---|
| 修订计划 | `[{sessionId:s, action:revise, messageId:m, feedback:文本}]` | `[{sessionId:s, action:revise}]` | [处理逻辑](../../src/main/agentSession/host/settings.ts#L424) 在缺反馈时拒绝修订。缺消息 ID 还使旧计划卡校验失去依据 |
| 中断并保留队列 | `[{sessionId:s, holdQueue:true}]` | `[s, {holdQueue:true}]` | [处理函数](../../src/main/ipc/agentSession.ts#L191) 只读第一个业务参数，得到 holdQueue=false。[立即发送兜底](../../src/renderer/src/chatSurface/agentSessionSurface.tsx#L1406) 依赖此标记，存在队列提前推进风险 |
| 召回中止的消息 | `[{sessionId:s, messageId:m}]` | `[s, m]` | [处理函数](../../src/main/ipc/agentSession.ts#L203) 从首参读取字段，得到空会话 ID |
| 普通发送，显式禁止插话 | 两端都发单对象 | 与桌面一致 | 对照组保留 steerOnBusy=false |

现有 [web-api-packing 测试](../../test/web-api-packing.mjs#L88) 报告 31 项通过。计划操作只测两个参数的 execute，手写必选清单没有另外两条通道。已验证的是发送参数差异，后果根据接收代码推导，未实测浏览器整链路或确认发生过重复发送。

**修复建议**　先在同一个改动里用上表输入驱动两个真实适配器，断言主进程最终收到的业务值。保留原有普通发送、无选项中断、旧计划拒绝及缺省值兼容。再把这三个通道的参数转换移到 shared 中的纯函数，桌面和 Web 共用。新增通道优先直接传入有类型的请求对象。保留主进程输入校验和传输权限边界。首批无需生成全部 484 个通道，也无需改变公开方法签名。

## 测试和开发流程

### 两类遗漏要分开处理

| 只把这个文件作为改动 | 当前选择器结果 | 为什么值得处理 |
|---|---|---|
| [chatHistorySearch.ts](../../src/main/chatHistorySearch.ts) | 离线 32 个，Vitest 为 none | [直接导入它的专测](../../test/unit/node-main/chat-history-search.spec.ts#L2) 另行点名后 3 条通过，含分页、取消和截断 |
| [eventWriteFault.ts](../../src/main/agentSession/host/eventWriteFault.ts) | 日常离线依赖命中 112 个，只选 16 个，另带 17 个守卫 | 真正构造了写入失败和恢复的 [gui-host-lifecycle](../../test/gui-host-lifecycle.mjs#L393) 被排在外面 |
| [sessions.ts](../../src/main/sessions.ts) | 日常离线依赖命中 37 个，取 16 个 | session-launch-recovery、sessions-workspace-isolation 等留到专项验证 |

第一类发生在匹配前。[needsRendererSuite](../../test/helpers/impact.mjs#L144) 只认识 renderer、shared 和 test/unit。单改主进程源码时先得到 none，[dailyUnitPlan](../../test/helpers/profiles.mjs#L63) 直接返回。现有 86 个 node-main spec 中，85 个有直接的主进程相对导入，涉及 151 个不同文件。这个数字衡量规则可能影响的范围，混合改动和直接修改 spec 仍能触发测试。

第二类发生在匹配后。[排序逻辑](../../test/helpers/profiles.mjs#L47) 对同档命中按文件名截断，文件名靠后的场景会持续吃亏。gui-host-lifecycle 接近五千行，既有模拟回合，也有真实 Git 夹具。建议把写入故障中可独立模拟的关键场景移进轻量用例，保留涉及实际工作树的专项。直接改动的测试仍全部保留，关键间接回归从剩余预算优先选。超出时间预算时，CI 单列需要补跑的场景与执行结果。

### 为什么发布批次容易放大这个问题

[贡献指南](../../CONTRIBUTING.md#branches-and-merging) 面向从 main 发起的独立 PR，[发版手册](../features/release-process.md) 走 dev 集成后再到 main。本地 origin/main 最新 10 个第一父链合并均来自 dev，其中 5 个改动超过 300 个文件。相比之下，触及桌面 TS 的单个非合并提交改动文件数中位数为 12。[质量工作流](../../.github/workflows/release-quality.yml#L4) 覆盖 PR、main 推送和手动触发，直接推送 dev 不触发这份工作流。仅凭 Git 历史无法判定每项工作在集成前经过哪些人工审查或专项验证。

以最近一次 #20 为例。从 `9fe59ff3` 到 `efab7774` 有 57 个非合并提交、449 个变更文件，其中 src 160 个、test 212 个。用当前 runner 在本地模拟 CI 的对比基线，仅列出选测结果。

| 阶段 | 本次回放 | 解释 |
|---|---|---|
| 离线 | 143 / 1,064 | 118 个直接改动的日常测试、7 个直接改动的专项、18 个额外审计守卫。未带入其他未改动的日常业务测试 |
| 延期 | 629 | 其中 509 个为选择器识别的依赖命中。其余包含保守候选和冒烟。629 不能当成遗漏的有效场景数 |
| Vitest | 29 / 695 | 23 个存在且直接改动的 spec、2 个固定冒烟和 4 个额外候选 |
| Electron E2E | 17 个新增或修改的 spec | [桌面质量任务](../../.github/workflows/release-quality.yml#L136) 构建、运行 npm test 和类型检查，没有直接运行 test:e2e。打包后的[平台冒烟](../../.github/workflows/release-desktop-target.yml#L215) 另行验证安装产物 |

[CI 选域和结果复用](../../scripts/ci-test-scope.mjs#L140) 已经能区分桌面、移动、信令，并复用同一 SHA 的成功检查。建议保留。相同基线再做一次同样的抽样不会改变漏选。发布摘要需要能回答哪些关键行为在本次候选上得到验证。

1. **开发时**保留本地 55 秒常规预算和默认并发 2。在同一套选择器输出每个文件的入选依据，区分直接修改、直接导入、间接依赖、资源专项和兜底。先补 node-main 的直接导入映射，沿用已安装 TypeScript 的语法树或现有模块解析工具，避免再维护一份文件名表。
2. **集成时**将独立可回退的改动作为审查单位，功能、修复、测试退役尽量分开。若通过 PR 进入 dev，复用当前 pull_request 触发。若继续直接推送 dev，可先只产出差异选测报告与少量关键回归，避免复制完整三平台打包。贡献指南区分外部贡献和维护者集成路径。
3. **候选时**给高风险变更补独立验证。先试点跨端会话、故障恢复、面板关闭三条路径。新增或改动的 E2E 在报告中列明运行结果、独立执行记录或未验证原因。按影响面挑选真实桌面用例，保留现有三平台和 Linux X11 / Wayland 边界。无须把完整 Playwright 套件塞进日常档。
4. **复盘时**沿用[现有测试分层方案](../plans/test-layering-and-e2e-reduction.md#调整选测入口)的报告模式，先观察几批真实改动。撤销修复后旧测试能否报错、被改的行为能否选到专测、反馈耗时是否可接受，比测试文件净减比例更能判断收益。

## 代码简化的切入点

### 会话宿主的循环依赖与改造结果

把 `src/main/agentSession/host/` 下每个 TS 文件转成 ES 模块，去掉类型后按同目录导入建有向图。A 能经过其他模块到达 B，B 也能回到 A，就把它们归为同一个强连通分量。最大分量由 6 个文件变为 18 个。这说明局部修改可能牵涉更多状态和时序，并不证明运行时出现递归或性能下降。

改造前，[base.ts](../../src/main/agentSession/host/base.ts) 负责推送和写入，依赖故障处理。[eventWriteFault.ts](../../src/main/agentSession/host/eventWriteFault.ts#L15) 直接调用回合结束和队列推进，[turn.ts](../../src/main/agentSession/host/turn.ts#L25) 又依赖底层写入与故障状态。

在图上逐条模拟移除依赖，其余边保持原样。

| 模拟移除的依赖 | 最大分量剩余文件 | 工程判断 |
|---|---:|---|
| eventWriteFault → turn | 6 | 优先核对。反向调用集中在故障恢复和中断收口 |
| base → eventWriteFault | 9 | 会牵涉公共写入、背压与等待逻辑，影响面较广 |
| turn → messaging | 16 | 单独移动自动压缩收益较小，压缩结束还会发起下一回合 |

第一次改造把故障回合结束和补写后队列推进交给宿主装配，最大组实测降到 6 个文件。此时全仓 `src/` 仍有 6 组共 20 个文件互相依赖。第二次改造完成后，[运行时依赖检查](../../test/source-cycles.mjs) 在相同源码范围检出 0 组。

| 原有分组 | 消除回路的方式 |
|---|---|
| 会话回合、消息、连接、事件、远程输入与 Worker 路由（6） | 宿主装配自动压缩、连接事件消费和路由重试的回调 |
| 写入、故障、资源回收与原生配置（4） | 底层写入只提交背压请求，共享等待状态归当前会话实例 |
| 审批、生命周期（2） | 从共享状态读取会话是否打开 |
| 输入框、会话命令、交接操作与新建任务（4） | 聊天入口组装命令，新建任务仅复用输入组件 |
| 目录与投影（2） | 从注册表查询工具定义 |
| 单封与批量收信（2） | 共用独立的寄件人解析和读取参数 |

[宿主生命周期测试](../../test/gui-host-lifecycle.mjs) 验证短暂背压、持续故障、停止与清空并发、迟到恢复。[冷会话测试](../../test/unit/node-main/gui-cold-browse.spec.ts) 通过真实模块的部分替换隔离回合启动。依赖检查的覆盖范围和固定入口见[测试体系](../features/testing.md#源码循环依赖)。

### 高频文件按变化理由拆，保留单一状态所有者

| 文件 | 物理行数变化 | 触及提交 | 值得简化的部分 |
|---|---:|---:|---|
| [preload/index.ts](../../src/preload/index.ts#L87) | 1,308 → 1,378 | 30 | 优先消除两端手写编码差异。以后按域导出有类型的方法，保留单一 contextBridge 出口 |
| [sessions.ts](../../src/main/sessions.ts#L209) | 3,292 → 3,820 | 23 | 服务持有会话、删除、启动、监控、恢复和配置。先提取配置写入的共同步骤，保留会话身份及生命周期所有权 |
| [ChatSurfaceView.tsx](../../src/renderer/src/chatSurface/ChatSurfaceView.tsx#L86) | 774 → 858 | 18 | 保留调度和 Worker 共用视图，新增用途差异放回已有适配器，重点看输入、回执和错误处理 |
| [shared/types.ts](../../src/shared/types.ts) | 1,941 → 2,002 | 17 | 新增类型跟随所属域。旧类型在触及时迁出，必要时保留 type 再导出，避免制造全仓 import 改动 |
| [App.tsx](../../src/renderer/src/App.tsx#L332) | 2,521 → 2,407 | 10 | App 函数仍跨 2,076 行。优先合并面板请求的身份验证，暂缓搬动渲染树 |

**两个可单独交付的小改动**

- [模型配置](../../src/main/sessions.ts#L2829)与 [Harness 切换](../../src/main/sessions.ts#L2843) 都在严格写入时投影单行，成功后应用同一组修改并回调。可在 [SessionPersister](../../src/main/sessions/persister.ts#L38) 附近提取仅处理该步骤的函数。各入口保留校验顺序、清理字段和是否广播的决定。验证保存失败不提前写内存、排队期间被归档时拒绝、原有重排写入仍生效。删除与工作树清理先不动。
- [打开](../../src/renderer/src/App.tsx#L1130)、[关闭](../../src/renderer/src/App.tsx#L1333)和[聚焦](../../src/renderer/src/App.tsx#L1409) 都在检查工作区、切换状态和根版本，后两者还重复比对后台视图的内容身份。先共享纯判断，每次异步操作后重新取最新快照。固定标签和未保存设置继续由对应动作决定。用[右侧面板控制测试](../../test/unit/agent-right-panel-control.spec.tsx)补同 ID 换内容、切区、取消后迟到和单次回执。

### 哪些先不做

不按行数统一裁切，不批量迁移所有共享类型，不引入另一套测试框架。注入注册表和翻译表频繁变动有明确的集中维护理由。性能另按[性能文档](../features/performance.md)中的场景测量，本次代码规模与导入图没有提供启动时间、内存或帧率证据。

## 建议的实施顺序与验收

| 批次 | 交付边界 | 通过条件 |
|---|---|---|
| 第一批，独立修复 | 3 条 Web 会话操作与跨端对照 | 修复前复现三处差异，修复后通过。单独还原任一修复，对应断言转红 |
| 第二批，选测修复 | 主进程直接导入、关键回归保留、CI 报告 | 单改 chatHistorySearch 能选中分页专测，单改 eventWriteFault 能选中写入故障专测。用 #20 清单验证大批改动，区分实际执行和仅列入计划 |
| 第三批，结构试点 | 宿主故障回调、会话单行保存、面板身份判断各自独立提交 | 依赖组缩小，回调次数、回执、状态和失败恢复行为保持一致。任何一项可单独回退 |
| 后续两个发布批次 | 比较开发和合入反馈 | 记录日常验证中位数和 P95、关键回归应选与实选、发布前才首次发现的问题、重跑原因。没有历史数据的指标先建基线 |

## 复核范围

- 行数来自两次 Git 树，限 src 下 .ts / .tsx。第三方 JS、CSS、移动应用、脚本和测试不混入这组统计。函数统计含方法、箭头函数和嵌套函数，从声明起始行到结束行。通道统计只算 preload/index.ts 中 ipcRenderer.invoke 的不同字符串字面量。提交统计使用 `git log --no-merges --name-only --no-renames 81378d2e..efab7774`，按每次提交中出现的路径计数。
- 在审查版本执行下列清单回放。单文件可另用 `node test/run.mjs --changed-files <清单路径> --list`，清单每行一个仓库相对路径。--list 只列举，不能当作测试通过。

```sh
GITHUB_ACTIONS=true MUSTER_CI_TEST_BASE=$(git rev-parse 9fe59ff3) node test/run.mjs --list
```

- 本地 Node 24.14.0 定向运行 web-api-packing、impact-select、run-scope、renderer-use-effect-boundary，四个离线脚本通过。另行点名 chat-history-search.spec.ts，3 条通过。Web 参数差异来自独立内存对照。未运行全量、类型检查、Electron E2E 或发布构建，未查询线上 Actions 结果。未做 Windows、macOS、Linux 真机验收。移动端和信令只核对工作流分流，未逐模块审查。
