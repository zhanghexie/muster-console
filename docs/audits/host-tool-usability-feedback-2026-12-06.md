# 宿主模型工具易用性反馈核对

核对来源为 testMuster 的 [FEEDBACK.md](../../../testMuster/docs/usability/FEEDBACK.md) 和 [REPORT.md](../../../testMuster/docs/usability/REPORT.md)。下表沿用反馈编号。

## 重点反馈

| 编号 | 核对结果 | 回归入口 |
|---|---|---|
| 1 自动化 | 未来一次性任务的延时超过 Node 计时器上限时会提前触发。长延时改用分段等待，到点重新判断。当前产品允许立即保存自动化，旧的低频审批说明已同步。手动 `runNow` 可运行停用的任务，保留其启停状态。 | `test/prompt-tasks-manager.mjs` |
| 2 自定义事件订阅 | 已批准的事件支持裸 ID 和 `event.<id>`。当前源码中两种写法均可通过，并补了公开工具、调度与 Worker 身份的回归。已修正裸 ID 与持久事件类型匹配不一致的问题。无效种类会提示当前可订阅范围。 | `test/event-subscription-permissions.mjs`、`test/events-register.mjs` |
| 3 扩展发布 | 全局扩展发布和更新需要人工确认。确认绑定待发布内容。停用的本地全局包可申请确认卸载，作者可丢弃自己的草稿。 | `test/extensions-unified-publish.mjs`、`test/e2e/extensions-build-package.spec.ts`、`test/e2e/host-business-confirmations.spec.ts` |
| 4 工作流启动 | 当前代码已接入指纹确认。补测首次、已信任、已变更、用户拒绝和调用取消，并核对确认后的指纹重检。 | `test/workflow-wiring.mjs` |
| 5 记忆历史分页 | history 路由此前漏传游标及日期过滤。续页推进到同日下一条，日期范围内的截断保留游标。 | `test/memory-journal-host-binding.mjs` |
| 6 桌面只读列表 | 默认元数据列表使用调用身份及原有审计，可在没有可见桌面任务时取得显示器 ID。截图缺 ID 时指向正确入口。应用发现、窗口选择和截图仍由各自的活动及授权检查控制。 | `test/desktop-metadata-runtime.mjs`、`test/catalog-executor.mjs` |
| 7 浏览器快照 | 当前源码已包含分页字段。工具结果按转义后的 JSON 约束预算，每页明确回传长度、位置、截断状态及可空的下一页位置。 | `test/browser-agent-tools-identity.mjs`、`test/e2e/browser-background-tools.spec.ts` |
| 8 后台 Shell | 输出尾部以 JSON 字符串传给模型，保留列表符、缩进和空行。后台 Git 默认关闭交互分页。PTY 的换行和 ANSI 处理、程序的终端自适应、输出长度上限仍是该入口的合同。 | `test/bg-task-source.mjs`、`test/bg-tasks.mjs` |
| 9 LLM 参数 | 各动作严格拒绝未知字段，模型项、思考映射和探针也校验。报错指出意外字段。 | `test/host-llm-run.mjs` |
| 10 反馈快照 | 已读尽后重入返回 `exhausted:true`。同一调用者的新快照替换旧快照时，旧 ID 给出重读提示。 | `test/unit/node-main/feedback-history.spec.ts` |
| 11 记忆候选 | 提交人可查看处理状态和已捕获的环境值，可在候选尚未被领取时撤回。修正排队内容可撤回再提交，生效知识走原有纠错入口。 | `test/memory-correction-host.mjs`、`test/memory-curator-host.mjs` |
| 12 日志版本更新 | 区分缺失的 ID、他人条目及版本冲突。 | `test/memory-journal-host-binding.mjs` |
| 13 子代理继承 | Worker 的 `asSubagent:true, inherit:true` 可省略目标。当前 GUI 网关已隔离调度调用作用域，本次在创建处理器层补上身份兜底，覆盖两类作用域并存时的回归。兼容的启动路由可在创建回执和会话详情中查询。 | `test/subagent-delegate.mjs` |

## 第二批反馈

| 编号 | 核对结果 |
|---|---|
| 1 GitHub | 缺少 `origin`、非 Git 仓库根目录、越界或未登记仓库及指向其他托管站点分别报告。 |
| 2 扩展列表 | 按范围与身份筛选，并分段回传，超过结果上限仍可继续读取。 |
| 3 扩展清单 | 技能提供 `extension.json` 名称与字段要求，校验失败定位文件和字段。 |
| 4 通知 | 空白请求拒绝进入通知记录，回执回传最终文案，`updated` 反映实际替换。 |
| 5 收信与会话详情 | 邮件唤醒保留阶段和建议胶囊，子会话详情包含可返回的路由。 |
| 6 会话续接 | 已满足的条件在武装时给出可处理回执。投递带触发来源、观测时间及更新的快照，迟到续接等待当前回合空闲。 |
| 7 会话更新 | 技能与实际权限对齐，明确 Worker 可改自己名称并管理直接子会话的归档。 |
| 8 事件生命周期 | 增加受权限约束的事件退役，停用未来发射与投递。调度可经人工确认清理本工作区留存的事件事实。已投递的历史仍可查询。 |
| 9 UI 部件 | 生成与挂载阶段回传待渲染状态，按 GUI 会话、浏览器卡片及 CLI 聚合页给出实际入口。常见的丢内容型 HTML 解析错误会定位到源片段。 |
| 10 订阅策略 | 保留前缀拒绝时提示可用替代名。成功回执返回实际提交的规则，达到预算时标记预览截断。 |

## 确认与其他反馈

- 扩展发布和工作流信任的确认测试使用隔离夹具。主题激活沿用可逆的即时应用，删除主题要求确认。Channel 普通发送沿用已登记的行为。
- 反馈草稿可由自己的提交会话在人工接手前撤回。提交回执提供版本号。
- 浏览器校验按键与组合键，滚动回执报告实际位移和边界。找不到、匹配多个或写错 CSS 选择器时给出可行动提示。
- 日志日历日期已由当前代码校验，Core checkpoint 技能已明确区分活动检查点与历史证据。记忆读取错误继续保护当前会话可读范围。邮件字符数、主题调色板回显、事件载荷回显和轮次改动回执属于反馈中的增强建议。

## 验证

- 四套 TypeScript 检查通过。20 个定向脚本通过，另有 61 个定向单测通过。
- macOS Electron 通过七个不同的端到端用例，覆盖未来 26 天的一次性任务、扩展发布确认后取消、工作流信任确认及取消、浏览器快照与滚动、交互部件和后台 PTY。独立 Electron 夹具另通过真实显示器元数据与隔离审计检查。已查看扩展确认框截图，包指纹、影响范围和两个操作按钮均可见。
- Windows 与 Linux 使用共用宿主代码和适配层模拟验证。两平台真机和外部模型/Harness 未用于本轮验收。

## 复测反馈

对照 testMuster 的 [RETEST.md](../../../testMuster/docs/usability/RETEST.md)，以新构建的隔离 Electron 和实际公开宿主工具再验。

| 反馈 | 本次证据 |
|---|---|
| 全新工作流未经确认开始 | `test/e2e/host-business-confirmations.spec.ts` 用调度会话调用 `host.workflow.run`，列表在 `validate` 前后均显示 `trust:"never"`。`start` 等待指纹确认，拒绝后没有运行，批准后才生成 run。回执的 `elapsedMs` 从创建 run 起算。历史复测未提供确认前的信任状态和构建身份。 |
| 扩展直接发布 | 同一端到端用例分别从 GUI Worker 自动和手动权限模式提交全局草稿。自动模式仍等待业务确认，取消后没有安装。手动模式通过通用工具审批后仍等待独立的指纹确认。明确批准后才安装。安装包和开发构建同报 `0.1.36-beta.6`，旧安装包的发布路径没有确认，也没有本次复测成功调用的卸载动作。复测所用的宿主构建仍无法确定。 |
| 事件订阅与自发事件 | 修复前原样数组在当前 Pi 和宿主入口通过，JSON 编码的数组字符串可复现「可用种类」包含同一 ID 但验证拒绝的现象。历史复测未保留入口处的参数类型。现在两种类型均通过，并保留 `source:"fact"` 加 `types` 的订阅方式。自发事件的防回声规则保持生效，回执返回 `selfDelivery:"excluded"` 及独立的可读 `retainedEventId`。公开入口回归验证了自发事件推进游标且不投递，以及另一个 Worker 成功收信和读取。见 `test/event-subscription-public.mjs`。 |
| 浏览器等待超时 | 修复前回归重现 Playwright 原始异常和 ANSI。现在公开回执报告 `code:"timeout"`、`result.timedOut`、`result.condition` 和实际 `result.timeoutMs`。已通过真实页面的 selector、hiddenSelector、text、URL 超时，以及匹配成功和非法选择器检查。见 `test/e2e/browser-background-tools.spec.ts`。 |

本轮通过 6 个定向脚本及 3 个 macOS Electron 端到端用例。事件回归使用隔离的 SQLite、邮件投递和现有 Pi 校验。Windows、Linux 与原报告所用的宿主进程未用于本轮验收。

## 第三轮复测

来源为 [RETEST3.md](../../../testMuster/docs/usability/RETEST3.md) 和 [RD 原始回执](../../../testMuster/docs/usability/usability-rt3-rd-evidence.md)。原报告中的工作流使用单个原生读文件节点，扩展明确使用全局作用域。两条历史成功回执均缺少授权来源，无法从 `elapsedMs` 或 `published` 还原那一次的确认行为。

| 截图编号 | 本轮改动 |
|---|---|
| 1 工作流启动 | `validate` 回传当前信任状态。运行回执及运行记录保留与定义指纹绑定的授权来源，区分本次用户确认与已有信任。创建运行前复核工作区根、定义和信任。 |
| 2 扩展发布 | 全局发布与更新必须携带桌面确认返回的批准 ID 和相同包指纹。回执区分用户确认、未取得确认及项目作用域无需确认。 |
| 3 快照分页 | 拒绝超出 500–10000 的 `maxChars`。回执说明真正限制本页的项，末页 `truncated:false`，越界偏移返回 `offset_out_of_range` 与当前长度。 |
| 4 Core 展开 | 缺 ID、当前分支查无此 ID、普通历史条目、检查点过期分别给出诊断。同组多次历史变更时先逐条验证，再按组拒绝变更。 |
| 5 候选撤回 | 状态回执说明当前能否撤回。处理中及不同终态分开给出原因和可行操作。 |
| 6 事件回溯 | `events.list` 受理 `kinds` 产生的订阅 ID，并用原订阅条件查询已留存事件。`events.read` 同样核对工作区、发射者、查询和起始边界。 |
| 7 记忆与日志 | `memory.get` 为候选 ID 和可见日志 ID 指向对应入口。日志搜索按预算返回多条，受管理的条目提供 `entryId` 和修订号，可按 ID 定位正文。 |

四套 TypeScript 检查、9 个定向回归脚本、真实 Pi 的 Core 回归夹具及 3 个 macOS Electron 端到端用例均通过。Windows、Linux 未做真机验证。
