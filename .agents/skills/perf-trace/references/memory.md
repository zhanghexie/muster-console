# 内存、CPU 与释放

先在[目标发现](renderer.md)或系统进程列表核实主进程 PID、来源和创建时间。以下 PID 为示例。

```sh
node "$S/process-sample.mjs" 12345 .tmp/perf-os-01.jsonl 30 1000
```

输出 start、sample 和 complete 三种 JSONL 行。缺少 complete、进程退出或身份改变时整轮不可用。时长 2–1800 秒，间隔 1000–5000 ms，至少两段间隔。首个样本及新增进程没有 CPU 差值，保留 null。corePercent 表示占用逻辑核的比例，可超过 100%，machinePercent 除以逻辑核数。按实际间隔读取，跨进程累计只统计同身份存活区间。父进程退出后重新托管的子进程不再包含在后续树内。

| 平台 | 来源及限制 |
|---|---|
| Windows | PowerShell 与 CIM 读取创建时间、CPU、工作集和私有提交量。原 process-sample.ps1 另有句柄与线程数。策略阻止时使用有权限的本地环境，勿绕过策略。 |
| macOS | 系统 ps，RSS 按 KiB 换算，进程启动时间精度到秒。 |
| Linux | 安装 procps，ps CPU 常以整秒表示，延长采样区间减少量化误差。X11 和 Wayland 使用相同的进程接口。 |

总 RSS 含跨进程共享页重复计数。不能与私有提交量、物理独占或 JS 堆直接比较。先测空闲，再固定规模循环切换，回到同一页面静置，重复观察存活进程、CPU、JS 堆、DOM、Documents 与监听器。判断是否持续增长时检查各轮低点和持有路径，不强制 GC。峰值和首末差由脚本给出，不自动判定泄漏。

## renderer 分配归因


```powershell
node "$S/heap-capture.mjs" 9333 .tmp/perf-scenario.json .tmp/allocation-diagnostic
```

它先检查实际 `/json/protocol` 确实支持 HeapProfiler.startSampling 的全部参数：samplingInterval=131072 bytes、stackDepth=64、includeObjectsCollectedByMajorGC/MinorGC=true；缺任何参数就显式失败，不静默降低覆盖。对已核准target开启采样，子进程运行同一个已核准manifest，finally停止/保存 `.heapprof`，原始 `.bench.json` 与 `.summary.json` 全部拒覆写。采样囊括校准/准备/动作/恢复；15分钟runner上限，Ctrl+C/超时/子进程失败/协议不支持/断连/停止失败/写盘失败均 incomplete+非零，尽量保留部分证据，只能终止自己spawn的Node runner，绝不能杀应用或其他进程。独占运行采样器，勿同时运行别的heap/CPU/trace诊断；manifest profile:true会再加CPU开销并写警告。工具不发送业务消息、不reload，不forceGC、不HeapSnapshot、不读取对象值。

summary聚合树节点selfSize一次作为累计分配**采样估计**（不再次累加samples），记录top self bytes/function/最后7层parents、样本和节点数。includeCollected=true涵盖已被GC回收的分配，因此159MB估计不代表159MB仍驻留，更不自动证明内存泄漏；`(V8 API)`根的大分配只能作为桥接/clone线索，仍须IPC与源码路径交叉归因。该轮帧时延不能和未采样正式轮绝对比较。原始profile含源码URL/函数信息，只放私有临时目录；console只打印8条小摘要，URL/路径形式函数名及parents脱敏，不输出profile或完整URL。

real-bench子进程的探针由专用随机owner nonce标记，wrapper只清理匹配nonce的探针；“spawn了child”不能视为拥有当前window.__maRealPerf，child退出后新出现的其它探针也不能被清掉。nonce只通过专用进程环境变量传入，不入manifest/hash/正文采样，普通直接运行仍按自身安装/清理流程；不得据此收集其它环境变量。

线索需源码验证：micromark/Markdown 高频→解析输入/范围；React→订阅和 props；GC→上游分配；getBoundingClientRect→逐帧/离屏测量；main 周期CPU→同步 IO/序列化/扫描。不能仅凭函数名猜修复。
