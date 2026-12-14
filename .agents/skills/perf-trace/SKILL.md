---
name: perf-trace
description: 排查 Muster Console 的卡顿、输入延迟、CPU 和内存占用，验证性能改动或回归。适用于 Electron 界面、主进程、会话存储、IPC 和并发负载的采集与对照。
---

# Muster 性能排查

先查 [性能架构](../../../docs/features/performance.md)、[测试约定](../../../docs/features/testing.md) 和相关功能文档。明确用户遇到的操作、规模和等待位置，选下面相应的一项开始。命令从仓库根目录运行。下文用 `$S` 表示脚本目录，`$P` 表示场景目录。

```sh
S=.agents/skills/perf-trace/scripts
P=.agents/skills/perf-trace/scenarios
```

PowerShell 用 `$S = '.agents/skills/perf-trace/scripts'` 和 `$P = '.agents/skills/perf-trace/scenarios'`。

| 要回答的问题 | 按需读 | 入口 |
|---|---|---|
| 如何判断前后是否可比、收益是否超过波动 | [实验与回归](references/methodology.md) | `compare.mjs`、`paired-bench.mjs` |
| 滚动、切换、首开、空闲时是否卡顿 | [界面与输入](references/renderer.md) | `discover.mjs`、`real-bench.mjs` |
| 滚轮手感、跳转、流式贴底和局部动画 | [滚动专项](references/scroll-feel.md) | 核对真实位移、打断与阅读锚点 |
| 主线程、布局、合成还是 GPU 耗时 | [呈现链路](references/presentation.md) | `trace-capture.mjs`、`trace-analyze.mjs` |
| 渲染空闲但输入或 IPC 仍慢 | [主进程](references/main-process.md) | `main-profiler.mjs`、`scenarios/ipc.json` |
| 内存增长、资源释放和对象分配 | [内存与进程树](references/memory.md) | `process-sample.mjs`、`heap-capture.mjs` |
| SQLite、流式写入、历史分页、文件读写 | [存储](references/storage.md) | `scenarios/scheduler.json`、`files.json` |
| 多个 Worker 的增量成本 | [并发](references/concurrency.md) | `scenarios/workers.json` |

## 每轮工作

1. **先留基线。** 优先用已授权的真实实例和真实负载。单一瓶颈可用隔离场景验证因果。保留构建身份、环境、原始参数、输出和正确性见证。基线缺失时如实报告。
2. **测量与归因分开。** 正式计时关闭探针以外的诊断器。用独立 CPU、堆或 trace 轮定位重复计算、布局、序列化与分配。渲染空闲时检查主进程。rAF 频率不能证明真实呈现流畅。
3. **先消除工作。** 不截断内容、丢事件、改顺序、降低动效或破坏焦点、可访问性和阅读位置。预热、延期、保活要同时核对冷开、热切换、后续操作、隐藏页工作及稳态内存。
4. **复测并复核。** 同条件取分布和长尾，按仓库约定补回归与文档。剩余工作来源明确且无法安全减少、收益落入对照噪声或代价不合理时，可结束这个方向并说明证据。达到 60fps 或零长任务都不足以结束排查。
5. **交付分层。** 区分源码测试、隔离负载、真实应用、用户现场和各平台。列出失败和未测范围。局部倍数不能外推整机，资源末值不能证明泄漏。

## 现场边界

- 原始报告、场景快照、截图和 profile 只放私有临时目录或忽略的 `.tmp/perf-*/`。不要读取工作区私有存储、导出正文或提交原始证据。只运行可信本地代码。
- 只对核实归属的目标做授权导航、滚动和开合，预先写明恢复路径。不擅自重启、刷新、清缓存、强制 GC、改窗口或偏好。不创建会话、发消息、写草稿或操作真实 Worker。旧 `bench.mjs` 会造数据并刷新，禁止用于真实实例。
- 目标歧义、超时、内容/位置不符、探针缺失或失败要说明并保留证据，不换实例、不删除失败轮、不用不等价样本报收益。脚本回归见[实验与回归](references/methodology.md)。
