# 呈现链路与归因

renderer 归因：同场景另加 `profile:true`，每步 1ms CPU profile。profile 轮与无 profile 轮不可直接比较毫秒；正式前后用无 profile。CPU profile 的 `(program)` 不能独自证明 layout，需 timeline。Chrome trace 可看 main/style/layout/paint/compositor/GPU 和输入实际呈现；禁截图、原始 trace 只放私有目录，报告仅聚合/源码位置。

对同一已核准 manifest 收集呈现链路诊断（不并发另跑 real-bench）：

```powershell
node "$S/trace-capture.mjs" 9333 .tmp/perf-scenario.json .tmp/diagnostic-baseline
node "$S/trace-analyze.mjs" .tmp/diagnostic-baseline.trace.json .tmp/diagnostic-baseline.analysis.json
# 仅在追查样式/布局的全树失效时启用；保留新的 prefix。
node "$S/trace-capture.mjs" 9333 .tmp/perf-scenario.json .tmp/diagnostic-invalidations --invalidations
```

capture 先在已核准主 target 开 Tracing（无 screenshots、ReturnAsStream），异步启动同一 real-bench 子进程，不调用业务 API，不额外启动 CPU Profiler（manifest 的 profile:true 仍照常执行）。finally 始终 end、分块 IO.read/close；benchmark 失败也保留 trace 和 incomplete summary，拒绝覆盖旧产物。数据丢失/断连/无流/读流失败均非零；部分文件只是证据，不算完成。诊断 trace 包含 runner 的校准、准备、动作、还原，不能冒充只量 wheel 的窗口；其开销也不能与无 trace 的正式计时直接比较。

采集窗口从工具自身 `performance.now()` 计时，summary 的 `captureElapsedMs` 边界明确为发出 Tracing.start 请求前至 Tracing.end 确认后（包含控制往返，排除读流/写文件）；失败未确认停止则为 null、captureTiming.complete=false。不能用 trace 里最早/最晚所有事件时间戳推采集时长：Chromium 会回放采集前仍在途的 FrameSequenceTrackerV3/Frame 等 async begin，可能早数分钟。analyze 的 `rawTimestampSpanMs` 是原始跨度，旧 `durationMs` 仅保留兼容别名且已弃用；`observedSynchronousSpanMs` 只包围有效同步 X 事件，也不是精确 capture 或 action 时长。CLI 同时显示两种跨度和边界警告。EventLatency 原字段保留所有原始配对，`withinObservedSynchronousWindow` 另外排除跨同步观察窗口的配对，显式报告 excludedPairs 与越界起止；CLI使用这个有边界的诊断桶，缺同步窗口则明确 raw-unbounded，不把缺埋点当零。即使在同步窗口内也不代表仅发生在用户动作中。

全 trace 的 Long RunTask 可能来自 Profiler.start/stop、探针准备、校准或还原；必须按时间范围/父链核对正式动作窗口，不能将它们和无 profile 的 action-only rAF/longtask 直接相加或归咎于应用交互。报告明确区分工具控制采集窗口、同步观察跨度、正式步骤观察窗口与原始 async 跨度。

`--invalidations` 额外启用 `disabled-by-default-devtools.timeline.invalidationTracking`。这是高开销归因轮，文件可能很大；只用于定位 selector 触发的 subtree invalidation 与 UpdateLayoutTree 范围，不能把不同 category 的毫秒直接前后相减。默认关闭，summary 记录开关与警告。全树重算也可能来自动态 `<style>` / `@property` 注册与注销；CPU 中第一个 `scrollHeight`/`offsetWidth` 读取可能只是强制冲刷之前积累的样式工作，不能把所有成本归咎于测量函数本身。保留纯样式壳时仍须销毁原本应销毁的业务子树，隐藏壳必须无可聚焦内容、无动画/RAF，并用真实库检查样式节点及文本不重写；依赖库根据 children 读样式的 effect 也要检查。

analyze 按 thread_name 与 X 事件聚合 count/total/max；嵌套/并行事件 total **不可相加为 CPU 总量**。Long RunTask（≥50ms）保留线程身份，主进程的数百 ms RunTask 不能因 renderer 空闲而忽略。EventLatency 的异步 b/e 必须按 pid、category/scope、name、id2（兼容 legacy id）配对，允许跨 tid，按 event_type 分桶，显式保留未匹配起止；不同 PID 的相同 local id 不能串配。ScrollJankV4 只数明确的 is_janky 布尔值，无埋点=不可用。PipelineReporter 只报 state 直方图；STATE_PRESENTED_PARTIAL 或 Presentation 原始最大间隙都不能直接当掉帧。报告需要同时解释输入、main、renderer、compositor/GPU，而非拿一个 rAF/FPS 数替代。

`MISSED_VSYNC_DURING_FAST_SCROLL` 等规则结果还须核对同事件 span、相邻滚动输入、FrameTimeline/提交/交换与是否跨步骤停顿。相对前帧的原始 missed/vsyncs 计数可能远大于这条滚动更新的时长，不能直接报“连续掉了 N 帧”，也不能未经该 build 埋点验证就说它是假 jank。另一轮正式 rAF 尖刺不能强行对应到诊断轮的某个事件；无 CPU 长任务也不能直接归因 OS/GPU，或证明实际呈现流畅。

有 invalidation 埋点时 analyze 仅聚合受控事件名、`Invalidation set invalidates subtree` 的显式 CSS selectors 和次数；同条记录的同selector只记一次，缺selector的事件另计，绝不输出 nodeName/nodeId/stackTrace/extraData。selector次数不是受影响节点数。UpdateLayoutTree 聚合 duration 与 `args.elementCount`（不是 beginData）；缺elementCount仍不可用，不补零，elementCount是Chromium诊断范围而非实际变更节点数。有 output 参数时完整JSON只写新文件，stdout仅打印小摘要；无output参数则完整stdout便于管道。原始trace/CPU profile仍可能含源码URL与运行时元数据，不外发真实trace。
