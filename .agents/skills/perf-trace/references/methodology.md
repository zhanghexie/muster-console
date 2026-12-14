# 实验与回归

## 选择测量方式

真实 UI 用 [renderer.md](renderer.md)。正式对照使用同一套采集工具、同机同环境的两个构建，保留窗口、主题、动效、展开态、负载规模、冷热状态和准备步骤。将版本号、源码变更摘要或本地构建哈希写入各自的 `build`。每轮检查目标、焦点、内容与读点。在实际应用上切换版本和重启需独立确认权限。

确定性负载用下列命令。两个路径指向**可信本地源码目录**，都有相应的 `src/`。可在改动前保留源码副本，或用同一提交的干净源码与工作区比较。先检查差异是否包含无关改动。不同依赖树会影响结果。脚本从当前安装的 esbuild 和 Electron 运行，源码按各目录解析依赖，并可回退到本仓 node_modules。不会自动下载、重置仓库、启动工作台或访问业务存储。

```sh
node "$S/paired-bench.mjs" "$P/scheduler.json" .tmp/perf-baseline . .tmp/perf-run-01
node "$S/paired-bench.mjs" "$P/files.json" . . .tmp/perf-noise-01
```

每次用新目录。第二条是同版噪声对照。每对按 AB、BA 交替，每个观测使用独立进程和临时目录。输入固定、顺序可复查，3–20 对。输出 `scenario.json`、两份 bundle、原始 `runs.jsonl` 和 `report.json`，调度另存合成种子库。报告记录环境、bundle 哈希、执行顺序和结果见证。哈希相同只能说明此次构建输出相同，路径差异也可能改变哈希。失败目录保留诊断，单个子进程上限 120 秒。报告缺失、incomplete、见证不一致或指标缺失不能报收益。可将批准的脱敏汇总按机器、构建与场景分别留作历史，保留原始目录以复核。

## 读数与报警

`metrics` 按轮等权，给出两侧中位数、MAD（偏离中位数的绝对值的中位数）、范围、样本数和逐对差的分布。百分比由两侧中位数计算，基线 ≤0 时不算相对变化。样本少时同时给范围，p95/p99 标明是每轮内分位数还是跨轮统计。额外报告 CPU、首帧、长任务、事件延迟和内存的原始单位。检查估计收益是否稳定超过同版噪声，避免挑最好一轮或用不同输入负荷解释绝对耗时。

两个命令都可在最后加预算文件。键是报告里的指标名。先按同版噪声和业务需求确定允许的增量，以下数值只演示格式。

```json
{ "restoreMs": { "absolute": 5, "percent": 10 } }
```

```sh
node "$S/paired-bench.mjs" "$P/scheduler.json" .tmp/perf-baseline . .tmp/perf-run-02 .tmp/perf-limits.json
node "$S/compare.mjs" .tmp/perf-before.json .tmp/perf-after.json .tmp/perf-ui-limits.json
```

UI 指标键形如 `up.frameP95` 或 `idle.rendererTaskMs`。预算针对成本增加，单位与指标相同。中位数增加超过绝对容差与相对容差中较大者，输出 regression 并非零退出。缺少指标或不足三对也失败。没有预算时只报告测量和等价性。单次 first-entry 仅用于描述，不能套用多轮预算。

## 工具验证

```sh
node test/run.mjs perf-real-bench perf-process-tree perf-paired-bench perf-trace-analysis perf-heap-capture
```

这组离线用例不连接真实应用。采集器改动另用隔离实例跑输入和恢复，平台命令要区分模拟与真机。旧 `recorder`、`analyze`、`profiler`、`profile-analyze` 仅供历史调查，旧版记录可能有标签或漏短帧。不可替代正式采集。
