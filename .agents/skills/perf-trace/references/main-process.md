# 主进程与 IPC

渲染线程空闲但界面、CDP 回应或 IPC 很慢时，检查同步文件访问、序列化、数据库事务、扫描与加密。用独立诊断轮关联调用栈和事件循环延迟。

已获授权并确认是自己的实际测试实例，需要 main Inspector 时由启动者设置 `--inspect=<port>`，不擅自重启用户实例。附加现有 Inspector：

```powershell
node "$S/main-profiler.mjs" 9335 .tmp/main-baseline 15
```

它只接 type=node，验证 Electron main，1ms Profiler 加自己的 25ms诊断 timer；保存 cpuprofile 和 summary（callback gap/迟到 p50/p95/p99/max、超 10/50/100/250ms，cpuUsage、RSS 等）。finally 清自身 timer，不读 env/argv/keys/正文、不发消息、不 reload/kill。timer 与 profiler 有开销，保持前后同条件；timer 迟到不是 renderer/GPU 帧。


## Electron IPC 基准

```sh
node "$S/paired-bench.mjs" "$P/ipc.json" .tmp/perf-baseline . .tmp/perf-ipc-01
```

使用本仓 Electron 启动独立临时 userData、隐藏窗口和 sandbox preload，只加载内联静态页。主进程从被测源码投影固定合成尾页。预热 5 次后按 iterations 循环测 ipcRenderer.invoke 往返，核对每页条数、总数和末条身份。计时含桥接和序列化，排除预先完成的投影、数据库、业务 handler 和视觉呈现。两侧使用同一 Electron，测试用于传输成本和负载变化诊断。变更业务 handler 需要另外验证真实入口。

Linux 需能启动 Electron 的桌面会话，记录实际 X11、Wayland 或 XWayland 环境，不绕过 sandbox。启动失败检查私有 failure.log、显示服务与权限。配对选项见 [methodology.md](methodology.md)。
