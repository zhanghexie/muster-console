# 桌面客户端的百倍优化空间

2026-12-02 在 Windows x64 核对了本地 dev 源码、两个正在运行的客户端实例、已安装的 Beta 3 程序文件和公开 Beta 4 发布资产。调度热会话查找优化已提交为 `4aa5b41`。在保持本地执行、完整离线分发和相同可用功能的条件下，现有数据不支持整机内存或安装包缩到百分之一。

## 调度会话查找

调度会话进入执行状态、界面只载入部分历史时，Ctrl+F 会请求主进程搜索。旧版每次取页都从第一条消息重新筛出整段可见历史。现在每次查询只顺序访问一次原始历史，每处理最多 120 条就让出事件循环，跳转位置只计前台消息。冷会话另走 SQLite 分页。[搜索入口](../../src/main/chatHistorySearch.ts) · [冷热会话路由](../../src/main/agent/orchestrator.ts) · [可见消息筛选](../../src/shared/schedulerForeground.ts)

在 Node 24.15.0 中直接加载 `9acc53e` 和 `4aa5b41` 的搜索实现。每组交替执行五对，表中为各自中位数，每对均比较完整命中、顺序、位置、摘要及截断标志。

| 合成历史条数 | 命中 | 原实现 | 已提交实现 | 时间倍率 |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 2 | 1.19 ms | 0.31 ms | 3.8× |
| 10,000 | 10 | 59.81 ms | 1.97 ms | 30.4× |
| 30,000 | 28 | 506.26 ms | 4.72 ms | 107.3× |
| 60,000 | 55 | 2,198.99 ms | 9.88 ms | 222.6× |

复测数据可按从零起的序号 i 生成。用户和助手交替，正文为 `Fixture <i> sample text`，i 除以 997 余 1 时追加 ` marker`。每十条中的第一条带 host 标识，每四条中的第二条带一段 thinking 和一段相同正文。查询词为 `marker`，先用 800 条预热五对。6 万条组旧版五轮为 2223、2251、2195、2181、2199 ms，新版五轮为 13.24、8.84、9.20、9.88、11.04 ms。

正式交互还有 150 ms 输入防抖、IPC 和结果绘制。Windows 隔离 Electron 用 1,500 条记录走过 Ctrl+F、未加载消息跳转和正文高亮。真实用户会话长度、并发搜索的峰值内存和按键到结果的 p95 待测。[查找交互](../features/chat-find.md) · [回归与应用内验证](../../test/e2e/scheduler-history-search.spec.ts)

## 后续可优化的 SQLite 路径

用独立临时 SQLite 库、1 万条合成短消息和 Windows Node 24.15.0 测量。以下三项均为待实施候选。计时覆盖主进程存储或搜索函数，不含模型、IPC 或界面刷新。

| 操作 | 当前实现与测量 | 优化方向 |
| --- | --- | --- |
| 修改一条已排队的消息 | `editQueued → commitDisplayEdit → recordEdit → writeMessages` 会清空消息表，把整段历史重新写入。同一条排队消息的正文更新中位 **892.32 ms**。 | 对已经存在且位置不变的单条更新使用增量事务。实验改走已有 `recordMessage`，中位 **3.42 ms**。五对测试逐对重读两库并对比完整快照和 revision。实施时还要覆盖旧归档、fork 版本、失败回滚和复合重排。[排队编辑](../../src/main/agent/orchestrator/queueOps.ts) · [存储适配器](../../src/main/runtimeKernel/schedulerSession.ts) |
| 查找尚未载入内存的调度会话 | 9,000 条可见消息需要一次总数读取和 75 个正文页，每页各自开库、检查归档和关闭。完整查询中位 **591.29 ms**。 | 一次查询复用一个数据库连接，并在开始时检查归档。实验仍逐页取相同数据并保留恢复消毒，包含连接打开与关闭，中位 **145.20 ms**，五对完整搜索结果均相同。实施时要处理取消与退出释放、活跃会话切换和并发写入。[冷分页入口](../../src/main/runtimeKernel/schedulerSession.ts) |
| 恢复已有调度会话的执行状态 | 五轮构造适配器，每轮都从 SQLite 读了两次完整快照。构造中位 **261.37 ms**，两次快照合计中位 **258.15 ms**。随后给执行桶复制状态另需 **16.85 ms**。 | 可以先完成归档，再一次读取最终状态。需覆盖空库、既有数据及确实发生归档的三种情况。这里只计量现行成本。[执行桶恢复](../../src/main/agent/orchestrator/buckets.ts) · [完整快照读取](../../src/main/runtimeKernel/schedulerSqlite.ts) |

## 进程内存

按主进程、父子进程身份和创建时间圈定各自的进程树。先取五次私有提交量，再用 Windows 性能计数器单独读取一次私有工作集。私有提交量包含已换出的页；私有工作集表示当时独占驻留的物理内存，不含共享页。这两个实例的负载不同，应分别作为现场样本。

| Windows 实例 | 私有提交量（五次范围） | 私有工作集（另一次快照） |
| --- | ---: | ---: |
| 安装版 0.1.36-beta.3，主进程、GPU、utility，无 renderer | 148.6 MiB | 6.9 MiB |
| 开发版，含一个 renderer、三个 Pi Worker，进程树共 14 个进程 | 1,930.1–1,945.7 MiB | 923.9 MiB |

开发版的私有工作集中，renderer 占 371.8 MiB、三个 Pi Worker 合计 218.4 MiB、主进程 168.6 MiB、GPU 进程 119.6 MiB。另有三个 Windows Job 守护进程，逐一核对了它们监管的 Worker PID。三者合计约 192 MiB 私有提交、35.0 MiB 私有工作集。可以评估以较小的原生守护程序实现相同 Job 合同，保留身份确认、进程树回收和退出确认。其净收益须扣除替代程序开销。衡量跨平台内存收益需要同一发布构建、相同会话和 Worker 数，以及休眠后恢复延迟。[Windows Job 适配层](../../src/main/agentSession/process/windowsJob.ts) · [Pi Worker 启动入口](../../src/main/agentSession/drivers/pi/workerHost.ts)

## 安装包

公开 Beta 4 资产的字节数按 1 MiB = 1,048,576 字节换算。Windows x64 Setup 为 186.08 MiB，macOS arm64 / x64 DMG 分别为 255.41 / 264.60 MiB，Linux amd64 deb / x86_64 AppImage 分别为 191.77 / 249.33 MiB。缩到百分之一要求完整包处于 1.86–2.65 MiB。[Beta 4 发布资产](https://github.com/zhanghexie/muster-console/releases/expanded_assets/v0.1.36-beta.4)

本机 Windows Beta 3 的 Setup 公开资产为 186.06 MiB。安装目录内的程序文件约 711.9 MiB，其中解包的生产依赖占 268.44 MiB、桌面控制驱动 82.04 MiB、app.asar 41.61 MiB。生产依赖中仅飞书 CLI 就占 47.95 MiB。主程序自身为 228.22 MiB，对它单独使用 x86 过滤和 LZMA2 preset 4 压缩得到 72.32 MiB。该数值用来对照 1.86 MiB 目标，各文件在完整 NSIS 中的压缩贡献需另测。[打包配置](../../electron-builder.yml) · [打包合同](../features/packaging.md)

保留本地完整版时，优先评估把桌面控制驱动和飞书 CLI 按目标平台拆成可校验的按需下载，另保留全功能离线安装入口。用干净机器分别记录首次下载、开启功能后累计下载、落盘和下版更新流量。若目标是让另一台设备直接使用聊天和终端，已有 Web Access 可以复用本机宿主，浏览器一侧无需安装桌面包，宿主和浏览器仍消耗资源，内置浏览器等能力仍有桌面边界。系统 WebView 路线也要计入首次补装运行时、Node/PTY 后端和平台适配成本。Windows 使用 WebView2，macOS 使用 WKWebView，Linux 使用 WebKitGTK。[网页访问能力](../features/web-access.md) · [系统 WebView 平台差异](https://v2.tauri.app/reference/webview-versions/)

macOS/Linux 核实了发布文件大小，尚无这两端的内存、交互或安装过程真机数据。
