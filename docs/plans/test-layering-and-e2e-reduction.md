---
doc_type: plan
status: partially_implemented
---

# 全仓测试减半方案

2026-12-10。盘点基线为 `6798610b`。三个 GPT Terra 子代理分别审查 Electron、离线及专项、桌面组件及手机协议。范围覆盖桌面、手机、信令、发布验收和手工验证入口。初始盘点基于源码。实施和测试结果见下文执行记录。 [现有测试体系](../features/testing.md)

## 结论

目标是将全仓现行可执行回归场景净减约 50%。桌面离线和 Vitest 占已识别测试文件的约 90%，两层承担主要削减。优先让编译器拒绝协议、状态和构造错误。对时间、顺序、I/O、权限和数据隔离，用最小可复现环境运行行为测试。对只有系统能给出结果的契约，保留代表性真实链路。

首批同时试两个较大的测试家族。用宿主工具及 IPC 契约试点编译期约束，用会话及 ChatSurface 试点合并跨层重叠。浏览器崩溃和 PTY 作为系统边界试点，用于核实下沉后保留多少原生测试。只有完成场景清点和替代证据验证，才能判断全仓减半是否够得着。

只有明确过期的开发探针、临时发布夹具或历史验收可直接退出。仍有客户端或磁盘数据会走的迁移、协议兼容和第三方集成应按实际入口保留验证。

## 执行与验收记录

首轮从 `b4808b81` 开始。三个执行代理使用 Terra 的最高思考档「高」，并行修改各自的范围。主代理核对替代断言和验证结果，定向测试在同一 checkout 串行执行。

| 执行域 | 核对重点 | 当前状态 |
| --- | --- | --- |
| 工具与 IPC | 生产类型要求事件名单与 `IpcEventMap` 一致，替换 4 个名单断言。移除三处历史版本下限与 15 个有等价验证的目录或路径断言 | 四个桌面类型工程和 8 个相关离线脚本均通过。分别撤掉 `ui:confirmClosed` 名单项和路径规范化，类型门禁与无 Node 渲染环境用例均转红 |
| 会话与 ChatSurface | 会话批注按钮与历史工具卡展开各复用一次组件挂载。现有生产类型接手两个适配器的 14 个必填结构断言 | 2 个组件文件共 13 条通过，静态守卫通过。内存中移除 GUI 构造器的 `actions.stop`，类型检查报 `TS2741` |
| 原生下拉静态守卫 | 统一由全渲染目录 AST 扫描拦截业务组件的原生 `<select>`，去除设置与记忆两处重复规则 | 全局、记忆控件和日常选测三个脚本通过。在设置和记忆组件内存源各注入原生下拉，全局守卫均报错 |
| 网页崩溃恢复 | 关闭和换代后的退避竞态移入 `browser-tab-lifecycle`，分别使用独立的受控 guest。正常关闭和换代继续独立验证排队取消 | Electron 4 条减至 2 条，离线 66 条增至 68 条且全通过，合计注册数持平。减少两次 Electron 启动及两次固定静默观察。Windows 真实历史、关闭、换代和工具重连通过。宿主重载与 Retry 用例保留，重载段仍失败 |
| 临时开发探针 | `pi-skills-probe.mjs`、`dump-black.mjs`、`pi-electron-smoke.mjs`、`screenshot.mjs`，分别依赖固定开发机路径、已移除的错误全局量、旧 Electron 与真实账号配置，以及固定 CDP 端口和旧会话预设 | 已从 EXCLUDE 列表连同脚本删除。它们此前均未计入日常或发布回归。技能发现、启动观测、受控 Electron/Pi SDK、截图及真实 Shell 各有现行入口 |
| 手机与信令 | 核对共享 wire 的坏输入及分帧、手机连接认证、Workerd WebSocket 隔离与休眠这三组生产路径 | 静态审查保留三组各自的运行时证据，本批没有找到等价候选 |

网页原生 Retry 保留重载前原有的 8.5 秒观察。在开发 Windows 上复测，重载后原标签 `bt2` 仍在崩溃状态，同 URL 的新标签 `bt3` 已加载并被选中，原标签错误卡未显示，未走到 Retry 点击。显式传入工作区归属的对照也出现同样结果。关闭和换代分别去掉生产队列失效调用时，离线原有测试单独转红。恢复重挂行为的问题需要单独定位。复测记录在 Playwright 运行 `run-51acf108-1c73-4de4-a06d-75355ed52457` 的 `evidence.json`。

首批净减 2 条组件测试注册及挂载。关闭与换代维护的测试注册数持平，运行环境转为离线。另删 4 份未登记为回归的开发探针、36 个结构或重复断言及两处重复的下拉检查。最终工作树的四个桌面类型工程通过。macOS、Linux 与 Android 未做真机验证，未跑全量。

源文件 AST 的初查得到 4,040 处桌面 Vitest 字面量注册和 238 处动态注册位置。离线根目录 1,099 个脚本中只有 36 个能用相同规则发现有名用例。参数化、条件选择和脚本内部断言组需要再核对。另一次针对根目录离线脚本的静态对照发现 46 组跨文件、文本相同的长断言，包含大量临时目录检查。一部分来自不同上下文或运行模式，需按生产入口对照。语句去重只能定位候选，估算需要从负责同一产品行为的生产路径出发。

### 第二批退役实现与整份用例

以主进程、preload、渲染入口及构建脚本列出的 worker 为起点，沿静态模块引用定位测试涉及的旧模块。75 份测试至少引用一个未从这些入口到达的模块，其中 23 份的直接源码引用均未到达。该统计只用于筛选，复制打包、按名称启动、独立子进程及已承诺的未接入合同均需另核对。

| 执行域 | 实际削减与保留证据 |
| --- | --- |
| 宿主协议与扩展 | 删退出投递的旧 `HOST.md`/`HOST-EXT.md` 生成器及测试，旧生成文件的安全清理由 `metaagent-scaffold` 覆盖。删退役后台执行器的旧任务存储测试，当前扩展命令与任务生命周期仍有生产入口回归 |
| 退役组件 | 删旧背景选择器、浏览器裁切探针、旧模型列表取消 hook、未挂载治理组件、旧反馈令牌存储等 22 个组件或 node-main 运行实例。面板焦点及手机兼容 13 条、当前反馈 IPC 与直连 18 条均通过 |
| 记忆中心 | 保留真实转录索引、数据库关闭、现行意图的匹配、领用、面板状态及身份，以及保留旧数据入口的文件失败与恢复。裁掉旧 Markdown 记忆中心和人工审批死链。三个定向文件通过，记忆中心和意图实际进入 SQLite 路径 |
| 消息 | 移除从未接入现行 Channel 的旧管理器、会话路由和受理账本三份测试，净减 19 个断言组。`conversationKey` 仍被生产远程输入引用，其身份碰撞守卫移到 `workbench-messaging` 并通过。现行 Channel 存储、远端授权和旧来源兼容入口继续验证 |
| 沙箱 | 删手动脚本六组重复 CDP 检查和退役的通知快照检查。`test:ui` 继续离线验证实际媒体格式及模板。隔离 `demo-replay` 的启动就绪检查报 `IPC service or domain is stopping`，`sandbox-fixture` 的启动断言仍保留，本批沙箱 E2E 净减为零 |

`prompt-generalization.mjs` 的既存红灯由提示词里的 `force acceptance` 和测试的无条件禁词冲突触发。测试已对齐现行维度门，允许明确由用户决定是否强制验收的句子，并禁止其余同类指示和默认自审。生产提示词保持原样，定向复测通过。

按与基线相同的文件口径，离线 1,070 → 1,064、组件 700 → 695、E2E 保持 155 个文件，小计 1,970 → 1,959，约减 0.56%。第二批净减组件运行实例 22 个、离线风险断言组约 74 组。手动沙箱旧分支及重复断言单列，不与测试文件口径相加。四个桌面类型工程通过。现有证据不足以安全地对剩余测试作 50% 的批量删除。

## 当前基线与成本

| 范围 | 静态盘点 | 当前执行方式 |
| --- | --- | --- |
| 桌面 Electron | 155 个 Playwright spec 文件，一个文件可有多条场景 | `test:e2e` 显式运行，先构建再启动单 worker。构建和测试共享 175 秒，默认可重试一次，个别用例另有配置 |
| 桌面离线 | `test/` 根目录有 1,099 个 `.mjs`，runner 排除 29 个。其余 1,070 个按现行匹配约为日常候选 972、视觉 35、Git 集成 42、静态审计 21 | `npm test` 取受影响的有界子集。常规上限 16 个离线文件和 6 个组件 spec，直接改动用例和应并入的守卫有例外 |
| 桌面 Vitest | renderer 613 个、node-main 87 个 spec 文件 | 有界日常档、定向运行或显式全量。另有 `test/integration/` 4 个、`test/visual/` 2 个独立 `.mjs`，不在根目录枚举内 |
| 手机、信令和共享协议 | 手机 37 个测试文件，含 Jest、Node 脚本及 9 个 Kotlin 文件。信令主测试文件 1 个。共享协议提供类型与解码器，由消费者测试覆盖 | 手机 Jest/tsc/Android Gradle，信令 Node/tsc。桌面、手机、信令各有 CI 范围 |
| 发布和真实环境 | 打包启动、平台升级、真实 CLI/账号/系统权限和兼容样本 | 发布工作流、显式环境夹具或真机专项 |

文件数不代表已运行的用例数。离线档位是按当前 `testProfile()` 的优先顺序重算，`daily` 表示候选。桌面质量工作流执行有界 `npm test`、独立类型检查和构建。通用 Playwright 整套没有并入这个入口。发行安装包 smoke 与升级有独立工作流。显式 `test:full -- --full` 也只含桌面类型检查、离线和 Vitest。 [离线选择器](../../test/helpers/profiles.mjs) · [E2E 入口](../../scripts/test-e2e.mjs) · [质量工作流](../../.github/workflows/release-quality.yml) · [发行安装包工作流](../../.github/workflows/release-desktop-target.yml)

## 减半口径与文件预算

**主指标是实际维护和运行的回归场景净数。** 每条有独立故障结果的断言组计一个场景。表驱动参数中能拦住不同故障的场景分开计，同一场景在多平台重复执行的次数另外统计。离线脚本先按实际断言组建立基线，组件和 E2E 以运行器发现并核对参数化实例的用例为底稿。发布专项、手工运行的自动化验收、手机、信令也进入同一清单。

本轮能精确对照的是文件小计。桌面根目录离线、Vitest、Electron 加上已识别的手机、信令、独立集成/视觉和 CI 范围测试，共 **1,970 个文件**。原有 29 个离线入口排除项里混有真实手工验证、工具和夹具，发布脚本也有独立入口。实施第一步逐项登记，得到完整的场景分母，再发布预期净减量。发行升级场景和驱动它的脚本按实际断言归属对账。

| 层 | 文件基线 | 倒排参考值 | 需要找到的净减少 |
| --- | ---: | ---: | ---: |
| 桌面离线 | 1,070 | 520 | 550 |
| 桌面 Vitest | 700 | 340 | 360 |
| Electron E2E | 155 | 80 | 75 |
| 手机、信令、独立集成/视觉、CI 范围测试 | 45 | 45 | 先按当前数做预算 |
| 已识别小计 | **1,970** | **985** | **985** |

表是工作量倒排，具体删哪些以覆盖清单为准。文件数、运行场景数、手写类型断言数和墙钟分别统计。合文件、换成参数表、下沉到另一层和改选测只记录各自的收益。生产类型本身能守住的属性由编译检查覆盖，新增的手写类型用例也计入维护量。合并时两个旧场景由一个接替，才计净减一条。

## 主力削减措施

### 1. 让编译器同时守住整类接口

宿主工具的名字、参数、回执、白名单和实现目前有多个声明面。先在选定域复用同一份可判别合同，约束目录映射、生产 handler、preload 和测试 mock。新增动作缺映射、参数顺序写错、分支漏处理或回执缺字段都由现有类型门禁拒绝。共用数据形状和完备性已经有类型保护后，去掉同一形状的源码字符串检查、手写清单对账和只复核同一枚举的用例。旧版本反序列化、远端未知输入、权限和用户审批保留运行时测试。

首批对照 `test/catalog-public-surface.mjs`、`test/run-factory.mjs`、`test/tool-discovery.mjs`、`test/surface-parity.mjs`。先把仅证明表完整的部分和实际调用行为分开，再证明漏登记会被编译器拒绝，非法调用仍被真实运行时拒绝。现有审计档只有 21 个文件，单削源码审计无法贡献数百个场景。收益要扩展到其它层重复核对同一结构的用例。

### 2. 先归并产品路径，再去掉重复验证

同一行为在不同适配器里有多份实现时，先确认业务和错误语义一致。将共同行为收回一个生产入口，再用一组回归验证该入口。各适配器只测自己的映射、错误翻译和真正的外部边界。每次只收一个域，避免同时改合同与制造大批测试基线。

| 第一轮盘点对象 | 归并方式 | 需要保留的独有证据 |
| --- | --- | --- |
| 会话归档、恢复及清理 | 对照 `session-archive-selection.mjs`、`session-archive-delete.mjs`、`archive-cleanup-order.mjs`、`gui-archive-release.spec.ts`。选中顺序、归档权限、清理顺序和界面反馈各由拥有该行为的一层验证。会话、GUI 与组件重复的相同分支只保留一份 | 真实写失败、部分归档、重启恢复和 native 资源释放各有代表链 |
| 调度与 GUI 聊天 | 对照 `test/unit/chat-surface-*.spec.tsx`、调度组件与会话 UI。共有 Composer、快照、排队、焦点和错误提示按公共生产组件的契约测试。各端单验适配器身份和转写来源差异 | 会话隔离、真实发送和取消、恢复后的来源归属 |
| 快照、存储和 Git | 用 `turn-changes-*`、`local-storage-*` 和 worktree 家族做对照。同一文件生命周期在最靠近生产入口的真实 SQLite、Git 或临时文件夹验证。UI 只验反馈及确实跨 IPC 的往返 | 多仓身份、越界写入防护、持久化失败后的数据保留、恢复后可继续工作 |
| 桌面能力和协议 | 先按原生适配器、权限策略、工具投影和上层界面分责任。多个载体转发同一已验证合同，给每种真正不同的传输留代表用例。按 Windows、macOS、Linux 约束实际错误和清理行为 | 用户确认、窗口身份和原生输入权限，对不支持平台的正确反馈 |
| 组件和视觉矩阵 | 归并测试相同用户动作的桌面变体。成功、拒绝、重试、取消和保留草稿按实际 UI 行为验证。深浅主题、尺寸和像素只在发生实际布局或系统行为差异时保留相应 Chromium 场景 | 键盘、焦点、输入法、原生选择器和不同布局下的真实交互 |
| 手机、信令和发布 | 共享请求/回复在协议层一次测清，两端只留各自消费和授权。真正配对、Android 安装权限、断网恢复、签名和安装包升级各自走代表性真实路径 | 跨宿主隔离、旧客户端、真实系统权限及升级结果 |

同名字前缀只是找候选。基线中桌面离线 `desktop-` 共有 138 个根目录文件，另有 `memory-` 47 个、`extensions-` 42 个。组件的 `chat-` 43 个、`agent-` 36 个、`composer-` 22 个。优先从这些高密度域核对多个入口验证同一故障的证据。

### 3. 给行为选一个负责层，收掉其它层的重复断言

每条回归登记生产入口、要抓的故障、可观察结果和运行边界。只要两条断言由同一故障触发、守同一个结果，优先保留接近生产入口、稳定且便宜的那一条。同一操作的成功、权限拒绝、事务回滚和重启恢复是不同故障，分别核对。

过期开发探针凭产品入口和调用引用判断。存量工作区或客户端仍能走到的分支是兼容合同。每批挑有代表性的原始缺陷或故障注入，让接替的用例在故障存在时转红。核对通过后再删原用例。记录该批删掉的独立场景、新增的场景和保留的系统边界。

### 4. 将维护规模与运行时成本分别验收

当编译期约束及语义去重移走有效场景后，才计入 50% 目标。剩余套件再优化共用编译、真实进程启动和固定等待。按改动运行专项目的是减少每次成本，统计从单独的运行计划中取得。即使保留的系统验证比想象得多，仍可获得构建次数、应用启动次数和墙钟的独立收益。

### 先验证减半是否够得着

先完成工具与 IPC、会话与 ChatSurface 两组的旧新清单，在现有测试上逐条标记可静态化、可去重、独有行为和待核实。汇总每组的实际净减、移入数量及替代证据。两组结果连同其它高密度域的同类静态盘点构成下一次估算。若推算达不到一半，按结果决定是否继续消除重复生产实现，或把目标定在有证据的降幅。独有数据安全、权限、原生和兼容场景不因配额被删除。

目前可以削减三种成本。首先减少同一 Electron 启动里重复验证的纯分支。其次减少离线文件重复的编译、模块冷启动和 fixture 搭建。最后让专项入口在构建前先知道要验证什么。此前串行执行的一次定向批次中，多仓 worktree 单项约用 1.7 分钟，合批触及 175 秒上限，未完成的设置场景后来单独验证。这说明按文件数估耗时会失真，实施时以实际分段计时为准。

## 判定规则

| 要证明的属性 | 优先使用 | 仍须验证的部分 |
| --- | --- | --- |
| 命令必填字段、类型不同的身份、成功与失败载荷、枚举覆盖、使用同一契约 | TypeScript 字段、可判别联合、`satisfies` 或穷尽检查。对真实入口放编译失败用的 `@ts-expect-error` 示例 | 对外协议的字节、兼容字段、旧版本输入、动态权限仍需要运行时解析和测试 |
| 并发、计时、取消、异步拒绝、重试及状态转换 | 复用实际实现，向它交付可控时钟、受控 Promise 或事件，断言可观察输出 | 保留代表接线，确保运行中的适配器能真正送达事件 |
| SQLite/文件临界区、真实 Git、失败回滚和重启 | 临时目录、真实 SQLite/真实 Git，优先在 Node 中运行窄集成 | 如果策略经异步 IPC、主进程退出或程序包路径才能触发，保留跨层代表场景 |
| 组件输入、按键、焦点和对话框反馈 | Vitest / Jest 的真实组件与现有 mock | 原生 picker、浏览器焦点/选区/布局、字体/像素和输入法行为交给实际 Chromium 或相应窗口 |
| Electron、PTY、系统包管理、WebRTC、托盘、密钥库和 OS 权限 | 最小真实环境或正式安装包 | 按相关平台留真实验收，记录能力缺失、未执行和结果 |

下沉时以断言为单位记录原始故障、替代文件、最短触发路径和保留的真实边界。能在产品入口稳定断言结果的用例优先。单纯截图采集、源码词条匹配和重复的值断言单独判断。覆盖率、减少的文件数和模拟通过都不能单独证明行为已被接替。

## IPC 与类型约束试点

### 1. 从现有 IPC 事件及小范围浏览器接口开始

1. `src/shared/ipcEvents.ts` 保留 `IPC_EVENT_CHANNELS satisfies readonly IpcEventChannel[]`，并用联合差集检查所有 `IpcEventMap` 键都已登记。`test/renderer-confirm-lifecycle.mjs`、`test/ui-widget-state.mjs` 的单项名单断言交给编译器。运行时回归仍负责关闭通知、订阅注销、重复登记及发送方权限。
2. `src/preload/index.ts` 的 `WorkbenchApi = typeof api` 能约束 renderer 调用者，当前 `ipcRenderer.invoke` 的 `any` 无法和主进程注册互证。选择 `browser:guest-attach`、`browser:guest-detach` 与恢复相关通道做首批核对。在 shared 中用一个映射关联每个受控通道的参数元组与结果，preload 调用和 `src/main/ipc/handle.ts` 的局部类型约束复用它，原注册/授权逻辑仍为同一入口。
3. 内部恢复命令使用包含 `tabId`、`webContentsId`、`generation` 的同一个身份值，构造交给现有 guest 注册模块。遗漏代次、拼错通道、错参数顺序、成功结果缺字段、处理新增状态时漏分支都要由类型工程拒绝。不同代次之间的实际相等性和当前 sender 身份继续比较真实值。IPC、网络和存量文件输入均从 `unknown` 校验。
4. 类型样例放在现有 `tsconfig.test.json` 或 `tsconfig.test-node.json` 已包含的目录里，使用非 `.spec` 的纯类型文件。每组提供同入口的正例和负例。逐项确认撤掉保护后出现 unused `@ts-expect-error`，或删除必填处理后由 `tsc` 报错。继承当前独立 `typecheck` 门禁，试点局限于受影响通道。 [IPC 合同](../features/ipc-contract.md) · [事件类型表](../../src/shared/ipcEvents.ts) · [preload](../../src/preload/index.ts) · [typecheck 入口](../../scripts/typecheck.mjs)

### 2. 桌面 mock、ChatSurface 和手机协议

- `test/unit/helpers/api-mock.ts` 的 Proxy 最终强转为 `WorkbenchApi`。先让已有已知 mock 路径、返回类型和 `emit` 参数经推导检查。同步方法和故意传坏输入的少数测试明确走局部逃生口。避免给全部存量 `any` 做目录级重写。
- `test/surface-parity.mjs` 的 `REQUIRED_ACTIONS / REQUIRED_CAPS` 对适配器做源码文本检查。已有共享 `ChatSurface` 可用，试点让实际适配器的产品允许动作和能力字段由必填合同或 `satisfies` 审查。仍保留能力值、两端行为一致及错误路径测试。跨文件禁止访问协议的规则若现有所有权检查覆盖不到，用 AST 守卫检查实际引用和违规样例。
- `packages/mobile-protocol/index.ts` 的请求、回复和消息部分继续用判别联合。在桌面 `mobileRemote`、手机控制器和信令的可信分派上逐处补穷尽检查。 `wire.ts` 的远端解析、帧分片、长度/版本、重放、授权及旧客户端往返保留运行时覆盖。禁止为了让类型用例通过，约束现有可兼容输入或直接把 `unknown` 断言成正确类型。 [组件 API mock](../../test/unit/helpers/api-mock.ts) · [ChatSurface 合同](../../src/shared/chatSurface.ts) · [共享手机协议](../../packages/mobile-protocol/index.ts)

桌面已有 node、web、test、test-node 四个类型工程，手机和信令各走自己的类型入口。试点复用现有 CI 类型检查。即使运行时影响图略过 type-only import，共享类型和编译配置的改动也必须进对应类型工程。验证能在构建之前发现形状错误后，再评估是否把 CI 的 typecheck 排到 build 前面。

## 三个真实系统边界试点

| 现有用例 | 可以复用或下沉 | 保留的真实证据和替换条件 |
| --- | --- | --- |
| `renderer-crash-recovery.spec.ts` | `test/render-gone-policy.mjs` 已测限频，`test/crash-context.mjs` 已测上下文序列化。优先把主窗口 `render-process-gone` 事件接线限制为窄入口，观察崩溃记录和重载调用，避免把整个启动过程带进每个分支 | 保留一条真实崩溃后重载的代表链。现用例凭日志验证 `did-finish-load`，还不能证明 UI 可操作。若改用小夹具，应接到生产注册函数，并观察第二次真实加载。若要承诺恢复可交互，再用可重连观测或新 renderer 的实际 ready 回执补证据 |
| `interactive-pty-lifecycle.spec.ts` | 用现有 `test/interactive-pty-owner.mjs`、`test/unit/node-main/interactive-pty-{bootstrap,manager,posix}.spec.ts` 枚举退出乱序、owner 换代、准备失败、队列和清理结果。Shell/PTY 输入和 resize 的路由用短组件用例补齐时，再考虑移出重启和重复预备动作 | 各受影响平台保留真 node-pty 和 Shell，验证真实 resize、Ctrl+C 停前台命令且 Shell 可继续、正常关闭后所属子孙退出。只有生产 IPC 到真实终端的 route 有独立证据后才考虑把全窗口场景换成窄夹具。Windows Job/ConPTY、macOS libproc、Linux procfs 分开记录 |
| `browser-crash-recovery.spec.ts` | `test/browser-crash-policy.mjs` 已覆盖退避上限，`test/unit/browser-crash-overlay.spec.tsx` 已有错误卡和 Retry 回调，`test/browser-guest-registry.mjs` 验证 guest 代次。在主进程服务层补可控时钟执行真实调度函数，枚举导航重置、关页、换代、过时定时器、手动 Retry 与迟到 attach，记录 reload/销毁次数 | 第一条保留真实 webview 崩溃后历史及已有工具连接恢复，确认新动作只执行一次。关闭和换代的真实销毁选最短的代表竞态。保留真实 Retry 重挂见证，直到其它真实用例也能拦同一接线断裂。退避数字和五次真实崩溃组合可以在替代测试转红证据齐全后收掉 |

改动前复用既有规则函数和生命周期测试。浏览器不重写 `nextCrashRecovery`，优先收窄 `src/main/browser/tabs.ts` 的定时器和回调控制。主窗口和 guest 崩溃有不同的处置入口。PTY 退出成功必须观察到真实退出，不用进程树 kill 指令已发出作为成功回执。 [主窗口崩溃](../features/crash-observability.md) · [终端生命周期](../features/terminal-control.md) · [网页恢复](../features/builtin-browser.md)

## 各层下一批候选

| 现有测试或家族 | 实施细节 | 删除或合并条件 |
| --- | --- | --- |
| `test/e2e/harness-quota.spec.ts` | 清单、逐行刷新、启停、找不到 executable 的分支用 `test/harness-quota.mjs` 和 `test/unit/usage-stats-panel.spec.tsx`。若保留对齐要求，移到 Chromium 组件视觉，用一个真实桌面 IPC 往返证明登记状态到统计页 | 替代守住真实主进程桥接、刷新后消失及现行布局要求 |
| `test/e2e/sandbox-fixture.spec.ts` | 按文件职责拆分。演示分支、媒体和状态种子用隔离目录运行真实生成器核对。保留一次工作台脏写后的 IPC 重置和源仓安全边界 | 离线校验可发现资源缺失和写错仓库。保留 `test/dev-sandbox-git.mjs` 的真实 Git、仓库身份和长路径 |
| `test/e2e/model-requests.spec.ts` 与模型目录家族 | 记录、存储、导出分别复用 `test/model-request-{capture,storage,export}.mjs` 和现有组件。每条实际不同的协议、端点及模型输入合同先比对 `core-*`、`provider-*`，共享同一假 HTTP 端点时再合并启动 | 保留一次实际请求经过捕获并出现在 UI。同名模型跨端点不串用能力，协议序列化仍须验证 |
| `test/e2e/workspace-bookmarks.spec.ts`、`browser-home.spec.ts` | `test/workspace-bookmarks.mjs` 已测旧布局搬迁、清理故障重试、标签写入与收藏隔离。评估在现有 BrowserHome 的一次重启中加入最少的实质断言 | 需要保证旧数据打开可用、时序及重启后文件身份仍正确，兼容输入还有生产入口 |
| `test/updater-notify-wiring.mjs` | 把按函数文本断言的分支改成表驱动行为，覆盖已下载重查、换工作区、迟到进度、失败及取消。发布工作流保留真实安装与重启 | 同一生产通知路径的反例能转红。macOS 退出时保存后交 updater 的次序仍有验证 |
| `test/catalog-public-surface.mjs` 和纯源码审计 | 将动作清单、schema 与实际调用区分，能使用联合和单源映射的枚举先改为静态约束，业务调用执行和返回证据按域移回真实执行器测试。包装/依赖和 renderer Effect 所有权继续由静态守卫扫描 | 分开确认主进程拒绝非授权输入、旧平面别名、真正的路由接线与构建产物 |
| 组件与视觉重复 | 以 `center-split-model.spec.ts`、`center-split-panel.spec.tsx` 为样例，布局转换纯规则与焦点/拖放事件各有明确责任。重复的深浅色和窄窗矩阵放 Chromium 视觉专项，保留 `CustomSelect` 原生 picker 键鼠及顶层行为 | 同一测试仍从公开 UI 入口触发。JS DOM 无法证明真实布局、命中或输入法 |
| 手机、信令 | 保留 `controller.test.ts`、`conversationCache.test.ts` 的延迟/跨 host，`HomeSwipeAndroid.test.tsx` 的乱序手势，以及真机更新/权限。信令 `test/signaling.test.mjs` 可先梳理协议字段和纯解析分支，同时保留真实 WebSocket/Miniflare 认证、隔离、重连和休眠恢复 | 手机与桌面双宿主真实配对仍做代表性往返。解析、加密/权限、安装器和真实平台同时跨层验证的独有证据有明确去处 |

优先避开高风险降级。危险操作确认、跨宿主或工作区隔离、真实 Git 手误保护、数据写失败与部分恢复、升级与签名、原生输入和无障碍权限，先按受影响域收敛运行，待有独立证据才拆组合。用例在明确环境下可重复执行，仍属于回归，即使当前仅为 opt-in。

上轮定向核验曾发现 `task-worktree-create.spec.ts` 仍定位已替换的运行方式控件，`workspace-epoch-close.spec.ts` 在注入 Worker 代次写入失败后收到成功回执。这两条继续作为待查问题保留。前者核对并更新入口，后者先核清产品预期、当前事务和故障注入目标，再决定修用例或修产品。它们不计入本方案预计能删的范围。

### 离线与组件运行成本

- 从 runner 的现有逐文件耗时和分片报告找出重复的编译与初始化。首先看同一职责的 `model-request-*`、浏览器纯规则、同一组件重复挂载等小族群，用真实采样区分启动开销、等待和产品执行。保留每个行为的失败名称，仍能定向复现。
- 只有使用同一生产模块、同一生命周期且清理可证明的用例才共享 `createSharedCompiler` 或 fixture。真实 SQLite、Git、多进程以及跨 workspace 写入继续隔离。对并发和重试用受控时钟或事件结束条件。避免按文件名机械合成大进程，把一次失败变成整组不可定位。
- Vitest 与手机 Jest 先归并同一动作的输入矩阵，再测实际用户能观察的结果。静态布局规则归类型或有目标的 AST/CSS 守卫，真实响应式几何和输入保留给 Chromium/手机。审核静态守卫时，使用真实文件或明确正反样例证明它能发现对应违规。

## 调整选测入口

1. **先输出计划。** 复用 `test/helpers/impact.mjs`、`test/helpers/profiles.mjs` 和 `scripts/ci-test-scope.mjs` 的既有边界。离线分类目前靠文本里的 `chromium.launch` 与 Git 命令，并有优先顺序。先仅为浏览器、PTY、主窗口试点显式域和资源标签，输出旧新选测清单及理由。当前文字猜测与明确边界不一致的项目逐项处理，避免一次性给上千文件打标签。
2. **列出范围再构建。** 为 `scripts/test-e2e.mjs` 设计只输出计划的模式，与现在的显式路径执行兼容。计划应列出必跑、可选、依赖以及未匹配原因。围绕源码路径、共享协议、依赖锁、测试夹具、删除/改名及打包配置建立映射。未知的动态挂载和共用基建改动进入相关域的保守范围。普通文档和纯逻辑改动继续用现有轻量入口。试点预置三类输入，改 `src/main/browser/tabs.ts` 选网页原生，改 `src/main/pty/interactiveOwner.ts` 选真 Shell，改 `packages/mobile-protocol/wire.ts` 选桌面/手机/信令协议与代表配对，仍保留直接指定文件的方式。
3. **按真实边界执行。** 环境和隔离证明不同的任务继续串行。由同一源码与锁文件生成的构建可在同一计划内复用一次，执行前核对来源。复用现有 checkout 租约、175 秒专项和已公布的全量预算。对预计超过预算的原生组分批安排。失败、跳过、超时和未执行分别报告。预算不能成为偷偷丢掉已选关键用例的理由。
4. **再决定 CI 是否启用。** 先在 CI 或本地用报告模式比较实际受影响用例与映射，不改必跑矩阵。通过已知故障和路径变更样例后，再把少量必跑原生路径接到相应质量检查。安装包 smoke 和升级继续走发布入口，Windows、macOS、Linux 各自汇报，Linux 图形行为记录 X11 和 Wayland。真实 OS 权限或设备需要验收时，另记真机结果。
5. **处理独立工具。** `test/run.mjs` 的 EXCLUDE、`test/integration/`、`test/visual/`、手机工具脚本和 release assets 各自登记实际用途及复跑条件。报告模式用 Git 树和目录枚举检查未归类路径。旧开发探针按现有代码无调用者、已替换功能和无持续触发价值的证据移除，同文件中的常驻用例可以分开保留。 [离线入口](../../test/run.mjs) · [改动闭包](../../test/helpers/impact.mjs) · [CI 范围](../../scripts/ci-test-scope.mjs)

## 实施顺序与验收

| 批次 | 交付 | 验收 |
| --- | --- | --- |
| A 全仓基线与两个家族试点 | 枚举所有入口并核对场景数。工具及 IPC 建类型试点，会话及 ChatSurface 建跨层行为对照 | 漏登记频道、错参数与回执时类型检查失败。真实传输、动态权限、并发及重启失败仍能转红。按实际净减量重估 50% 目标 |
| B 扩到高密度离线和组件家族 | 按生产域归并重复实现和测试，处理桌面能力、存储、Git、记忆、扩展与工作面 | 每域对比旧新场景、手写类型用例和启动数。独有断言没有替代证明就保留 |
| C 原生三项和其它专项 | 下沉可控时序，精简真实崩溃、PTY、移动和其它跨进程案例 | 分别去掉旧代次校验、恢复重载或退出屏障，最短替代用例应失败。各平台记录实机和模拟 |
| D 选测与发布 | 列表模式、映射测试、CI 报告和已验证的按需专项 | 变更、删除、改名、共用协议、锁文件和隔离夹具都选得到对应用例。超时和环境缺失按事实报告 |

变更前后在同一提交来源、机器、平台和并发档记录执行文件、真实 Electron 启动数、构建次数、耗时及首次失败位置。保留现有日常与专项预算，先看能否消掉实际等待和重复启动。显式全量沿用同机基线，样本足够再比较尾延迟。记录重试后通过、跳过和未执行数量。首批已做定向行为验证，暂无同源、同机的整体前后对照，不能给出整仓提速百分比。

## 附录 · 155 个 Electron spec 的基线索引

按主域为每个文件登记一次，文件都位于 `test/e2e/` 并带 `.spec.ts` 后缀。用于起步选测和逐域核对，同一 spec 实施时允许多个触发范围。实际用例、独有断言和运行条件以源码为准。

| 主域 | 数量 | 首轮触发范围 |
| --- | ---: | --- |
| 启动、窗口和系统桌面 | 14 | 主窗口、preload、崩溃、桌面适配器和 Electron 升级 |
| 网页 guest、CDP 和原生交互 | 11 | webview 生命周期、浏览器 IPC、网页协议与 Chromium |
| 终端、CLI 和进程 | 7 | PTY、Shell、进程管理、CLI 配置和应用退出 |
| 工作区、Git 和文件 | 18 | 多根身份、Git、文件协议、worktree 与写盘 |
| 调度、Worker 和工作流 | 22 | 调度队列、Worker 路由、工作流状态和确认 |
| 模型与 Harness | 18 | 模型目录、SDK、Harness 配置和请求协议 |
| 手机、外部渠道和反馈 | 8 | 配对、消息、认证、外部连接适配器和共享协议 |
| 扩展、Agent 应用和交互式内容 | 19 | 扩展安装、运行隔离、工具协议和行内界面 |
| 数据、知识和本机存储 | 10 | 存储、迁移、知识/记忆、权限及删除 |
| 发布与更新 | 2 | 安装器、签名、更新频道和发行资产 |
| 会话、输入和工作面 | 26 | 会话、输入、真布局、快捷键和面板 IPC |

### 启动、窗口和系统桌面

`boot-diag`、`demo-replay`、`desktop-activity`、`desktop-confirm-evidence`、`desktop-indicator`、`desktop-public-model`、`desktop-public-pty`、`desktop-setup`、`renderer-crash-recovery`、`sandbox-fixture`、`smoke`、`system-shortcuts`、`window-material`、`zero-workspace-onboarding`。

### 网页 guest、CDP 和原生交互

`browser-background-parallel`、`browser-background-tools`、`browser-cdp-startup`、`browser-crash-recovery`、`browser-execution-preview`、`browser-home`、`browser-upload`、`browser-webview-regression`、`extension-export-preview`、`html-preview-paint`、`web-insecure-uuid`。

### 终端、CLI 和进程

`background-source`、`cli-runs`、`cli-task-options`、`cli-workspace-context`、`interactive-pty-lifecycle`、`session-monitoring-restart`、`terminal-conversation-restart`。

### 工作区、Git 和文件

`git-interaction-safety`、`git-publish-branch`、`github-pr`、`task-worktree-create`、`task-worktree-gui-lifecycle`、`task-worktree-lifecycle`、`task-worktree-review`、`turn-changes`、`workspace-accent`、`workspace-bookmarks`、`workspace-epoch-close`、`workspace-execution-context`、`workspace-file-links`、`workspace-file-roots`、`workspace-icons`、`workspace-preview-matrix`、`workspace-skills`、`worktree-storage`。

### 调度、Worker 和工作流

`automation-future-once`、`board-todos`、`expert-friends`、`global-board-status`、`host-business-confirmations`、`mail-envelope-departure`、`scheduler-background`、`scheduler-chat-scroll`、`scheduler-harness-switch`、`scheduler-history-search`、`scheduler-overview-layout`、`scheduler-overview`、`scheduler-send-queue`、`scheduler-session-replacement`、`scheduler-workspace-context`、`subagent-role-avatar`、`worker-availability`、`worker-initial-delivery-recovery`、`worker-routing-composer`、`worker-settings-layout`、`workflow-lifecycle`、`workflow-run-workspace`。

### 模型与 Harness

`acp-native-history`、`acp-tool-display`、`agent-settings`、`antigravity-acp`、`codex-execution-lifecycle`、`codex-model-menu`、`core-context`、`core-input-catalog`、`core-provider-reasoning`、`core-reasoning-catalog`、`harness-quota`、`model-config-json`、`model-requests`、`native-harness-history`、`native-harness-permissions`、`provider-connection-probe`、`provider-model-catalog`、`settings-npm-tools`。

### 手机、外部渠道和反馈

`feedback-review`、`gitlab-webhook`、`logical-channels`、`messaging-settings`、`mobile-approval`、`mobile-gui-send`、`native-mobile-access`、`phone-feishu-setup`。

### 扩展、Agent 应用和交互式内容

`agent-app-images`、`agent-apps`、`extension-html-thumbnail`、`extensions-build-package`、`extensions-center-install-progress`、`extensions-center-release-compatibility`、`extensions-center-source`、`extensions-daily-panel`、`extensions-gomoku-panel`、`extensions-library-reader`、`extensions-media-desk-panel`、`extensions-publishing-admin`、`extensions-publishing`、`extensions-rubiks-panel`、`extensions-xiangqi-panel`、`ui-session-page`、`ui-widget-inline`、`ui-widget-smoke`、`web-extension-panel`。

### 数据、知识和本机存储

`human-session-delete`、`knowledge-memory`、`local-storage-batch`、`local-storage-ipc`、`local-storage-maintenance`、`local-storage-manual-scan`、`memory-correction-review`、`memory-curator-pi`、`memory-curator`、`session-reminders`。

### 发布与更新

`packaged-upgrade`、`updater-channel`。

### 会话、输入和工作面

`attachments`、`canvas-fork`、`canvas-handover`、`center-pane-edges`、`chat-find-split`、`chat-guard`、`chat-link-navigation`、`chat-sparse-history`、`composer-ordered-caret`、`composer-send-actions`、`gui-enter-steer-fallback`、`gui-seed-fork-restart`、`notify-bus`、`panel-exit-layering`、`panel-snapshot`、`question-supersede`、`right-pin`、`right-tabs-fullscreen`、`right-workspace-split`、`right-workspace`、`session-pane-close`、`session-replay`、`virtual-screen-controls`、`virtual-screen-page-preference`、`window-navigation-history`、`workbench-view-shortcuts`。

附加运行条件包括 `packaged-upgrade` 的独立打包夹具、`native-mobile-access` 中的 Workerd/HTTPS 场景、`extensions-center-release-compatibility` 的历史包、`extensions-center-source` 的公开目录及 `extensions-publishing` 的授权仓库。`window-material` 的 Mica 用例和 `desktop-activity` 的 Windows 键盘监听用例按平台能力选择。附加条件和文件选择分别报告。
