# 会话与文件存储

先读 [调度存储](../../../../docs/features/scheduler-session-storage.md)。配对规则、输出文件和报警见 [methodology.md](methodology.md)。

```sh
node "$S/paired-bench.mjs" "$P/scheduler.json" .tmp/perf-baseline . .tmp/perf-db-01
node "$S/paired-bench.mjs" "$P/files.json" .tmp/perf-baseline . .tmp/perf-io-01
```

- 调度采用实际 SchedulerSessionAdapter。基线一次生成 10,000 条交替消息和两条排队记录，每十条有一条后台消息。每轮复制同一个 SQLite 文件，测恢复、追加、300 次双字流式写入、队列重排、撤回、通知插入和预热后的 30 次尾页投影。每项记录墙钟与进程 CPU。逐次写入另报 p50/p95/p99/max。恢复前静置 300 ms，恢复后静置 settleMs，保留执行快照采 RSS 与堆。重开检查顺序、正文、快照、版本和广播载荷。若变更有意改变语义，先独立审查差异，不修改旧证据绕过拒比。
- 测量发生在 Node 子进程。编辑使用生产 commitDisplayEdit，广播端仅接收载荷。磁盘页缓存可能已热，不代表冷盘、完整应用或模型吞吐。性能改动另验证事务拒写、恢复、非正文历史、分页与搜索一致性。
- 文件场景在新目录内循环调用生产 writeTextAtomicSync，写入序号加固定 ASCII 正文，单独测同步读回，逐次核对文本。覆盖临时文件和 rename 路径，不含故障注入、崩溃恢复或 fsync 保证。

文件场景可用下列预算格式。两个字段都要给，absolute 单位为毫秒。数值仅展示格式，实际值先测同版噪声再确定。

```json
{ "writeP95Ms": { "absolute": 0.1, "percent": 10 }, "readP95Ms": { "absolute": 0.05, "percent": 10 } }
```

`report.json` 的 regression 表示完成了对照且超预算。incomplete 表示测量、见证或参数有问题，不能判断性能回退。两种情况退出码均非零。形状错误在构建前拦截，未知指标名在首轮取得实测键名后拦截。

## 历史传输复用

完整历史传输的复用须单独审查新鲜度：本仓 `host/messagesVersion.ts` 使用 live entry 的 UUID 代际/版本，不能拿消息数、字符数或数组引用代替。任何消息写入（含隐藏页）必须在 await/IO 前推进版本；共享 SDK/摘要对象的静默变化也是写入。磁盘、light、closed、clearing 和文件采集 collecting 过渡态保守全量。renderer 只有实际应用的完整响应可认证缓存，消息时钟变化不能继续认证旧版本；clear/resync 强制全量，epoch/clearSeq 守迟到响应，单飞不能吞强制刷新。unchanged 只省正文，mode/usage/injections 等元数据仍按各自时钟刷新；非法标记/版本、null、条件请求失败最多一次全量兜底。隐藏页仍退订，每次重现仍请求；保留旧无 token 调用与 Web 全量路径。用真实桥接/后台更新和竞态测试核对，再采样分配收益，不能只凭 memo 命中或堆末点验收。
