# 真实界面与输入

## 识别目标

```sh
node "$S/discover.mjs"
node "$S/discover.mjs" --pid 12345
node "$S/discover.mjs" 9333
node "$S/eval.mjs" 9333 '({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,hidden:document.hidden})'
```

优先传已核实的端口。无参数时 Windows 用 PowerShell/CIM 和 Get-NetTCPConnection，macOS/Linux 用 ps 寻找显式调试端口。Muster 可在启动后动态选择端口。已核实主进程时用 --pid 查询该进程的监听端口，macOS/Linux 需 lsof。Linux X11、Wayland 同用本地 CDP，脚本不发送系统输入。工具向本机候选端口请求 /json/list，只报告应用页的脱敏入口。若权限不足或只监听 IPv6，先确认本机 IPv4 回环端口可用。不要猜测端口、附加其他应用或重启用户实例。

开发版 localhost、安装版 app.asar 和生产 out/renderer 都可能存在。检查 PID、工作区归属和页面状态，不能只凭 URL 或端口判定。多窗口明确指定 manifest 的 targetId，eval/shot 可用最后一个参数指定 ID。eval 只传授权的只读检查。需要且有权限时用 shot.mjs 截图到新私有路径。

## 场景

把 [scroll.json](../scenarios/scroll.json) 或 [idle.json](../scenarios/idle.json) 复制到私有目录。**正式对比必须填 build**，例如版本号和变更摘要。换构建只改 build 和目标 ID。核对可见选择器、命中点和恢复路径，再运行。下面为组合场景示意。
## 固定矩阵与正确性见证

按消息数/parts/字节等元数据选用户指定工作区的数个真实大会话；记录 ID/规模/代码块表格工具卡/展开态，不落正文。至少考虑以下矩阵，按实际影响说明已测和未测：

| 场景 | 固定条件 | 正确性见证 |
|---|---|---|
| 大会话首次进入 | 该实例首次进入/首屏实际正文就绪 | 目标 ID、高亮及真实内容，不能量到隐藏旧页 |
| 热会话来回切 | 同目标/顺序，至少 3 轮 | 内容完整、无串会话、焦点正确 |
| 连续上/下滚动 | 可见 scroller、同起点方向输入量及实际节奏 | 收到真实 wheel、确实移动、已展开内容不丢 |
| 阅读中切出切回 | 可见消息锚点和像素偏移 | 阅读态不强拉底，位置保持 |
| 贴底/流式 | 原贴底状态/速率/规模 | 既有跟随规则、消息顺序/不丢事件 |
| 界面切换 | 设置/搜索/看板/Dock/虚拟屏/文件/Git 等真实入口 | 交互/尺寸/状态/开合/滚动完整 |
| 空闲/循环后资源 | 同窗口/展开态/循环次数/静置时长 | 无隐藏持续工作，无持续增长的 DOM/listener/堆 |

第一个 `.chat-list` 经常是保活隐藏页，必须按可见性过滤并验证命中点。不要一直向已到底的容器发 wheel；上/下分步并断言真实移动方向。

`first-entry` 仅指该实例未进入目标，不是 OS 冷缓存，只允许 1 轮。`warm` 单独 manifest 至少 3 轮。不要为冷测截图先打开目标，也不把 reload 当磁盘冷缓存。cacheState/build 是操作者声明，工具不假装能自动证明。

## 真实 wheel/导航基准

先确认实际 DOM 选择器再填 manifest。示例从会话 B 切到 A，末尾回到 B，下一轮才能重复。替换两个会话的占位 ID 和各自的正文就绪选择器。

```json
{
  "id": "large-chat-v1",
  "cacheState": "warm",
  "build": "baseline-<commit>-<dirty-source-hash>",
  "rounds": 3,
  "settleMs": 500,
  "calibrationMs": 1800,
  "steps": [
    {
      "name": "session-a", "kind": "click", "intent": "navigate",
      "selector": "[data-session-row='ACTUAL_ID']",
      "ready": [
        { "selector": "[data-session-row='ACTUAL_ID'].active" },
        { "selector": ".ACTUAL_VISIBLE_CONTENT_READY_SELECTOR" }
      ]
    },
    {
      "name": "up", "kind": "scroll", "selector": ".chat-list", "index": 0,
      "startRatio": 0.65, "deltaY": -30, "count": 40,
      "intervalMs": 16, "maxInFlight": 4, "assertStableWitness": true
    },
    {
      "name": "down", "kind": "scroll", "selector": ".chat-list",
      "startRatio": 0.35, "deltaY": 30, "count": 40,
      "intervalMs": 16, "maxInFlight": 4, "assertStableWitness": true
    },
    { "name": "idle", "kind": "idle", "durationMs": 1500 },
    {
      "name": "session-b", "kind": "click", "intent": "navigate",
      "selector": "[data-session-row='RETURN_ID']",
      "ready": [
        { "selector": "[data-session-row='RETURN_ID'].active" },
        { "selector": ".RETURN_VISIBLE_CONTENT_READY_SELECTOR" }
      ]
    }
  ]
}
```

动作目标选择器只从有尺寸的元素中取 index，中心 `elementFromPoint` 验无遮挡。click 必须 `intent:navigate` 和非空 `ready`；高亮断言不足以证明正文就绪，另加真实内容标记。ready 支持 `{selector,attribute,value}`，对全部候选过滤 display/visibility、hidden/aria-hidden/inert 祖先、视口与滚动祖先裁剪，不再接受第一个有尺寸的隐藏保活节点。不额外等待 opacity 动画结束；ready 是可见布局/状态就绪见证，不等于 GPU 实际呈现。禁止空数组、`||true`、无条件成功、仅固定等待。ready 必须能证明本动作的目标切换/打开/关闭；可使用组合条件，不要求每个子条件在动作前都为 false，但不能拿原本已满足的无关条件证明一次有效切换。

左栏目标可能被滚动祖先裁剪；只有显式 `revealTarget:true` 才会在测量外 `scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})` 并等待既有 settle。默认不自动滚。导航项跳转后消失时用 `afterSelector` 指定持续存在的新检查区域；关闭浮层可用 `ready:[{selector:'.modal',absent:true}]`，要求该匹配 DOM 真正移除，不能空 ready。错误附 round/step.name/stage；受控 missing/obscured 等白名单原因可见，任意页面异常正文仍隐藏。

全局导航可用 `kind:'key'`，`key` 仅允许 `Escape`、`Ctrl+P`、`Ctrl+Shift+G`、`Ctrl+Shift+Backslash`；必须 ready，不发送 text，不允许 Enter 或其他输入/提交键。`kind:'hover'` 对经过命中验证的 selector 发原生 mouseMoved，也必须 ready。key 无需 selector，afterSelector 可选；hover 需要 selector，afterSelector 可选。两者计时/探针与既有动作一致，不用 JS click 代替原生输入。

虚拟屏切页用 `key:'Ctrl+Shift+Backslash'`（`src/shared/keybindings.ts` 的 virtualScreen.toggle，默认 ctrl+shift+backslash，when:notTyping）。先确认焦点与实际用户快捷键配置，ready 验证真实 dock/切页状态。旧 sweep 把分割把手短按当切屏已失效：`App.tsx` 明确把手无短按动作，不能把点击后没变化算作切屏成功。右栏开合用 `.chrome-right-toggle`，它保留 dock 姿态，不保证切到右页；右栏开合与虚拟屏切页须分别验证。

```powershell
node "$S/real-bench.mjs" 9333 .tmp/perf-scenario.json .tmp/perf-baseline.json
node "$S/real-bench.mjs" 9333 .tmp/perf-scenario-after.json .tmp/perf-after.json
node "$S/compare.mjs" .tmp/perf-baseline.json .tmp/perf-after.json
```

runner 不启动/刷新 app、不调用 window.api、不造数据、不存正文，拒覆盖旧文件。每步输出：

- 校准 rAF p50/p95/p99/观测 Hz；帧间隔 p50/p95/p99/max，超 1.25/1.5/2/4 倍预算、超 50/100ms、估算错过的节奏槽；包含窗口起点到首个 rAF 回调，不能漏首次挂载冻结。
- Long Task 数/总时长/长尾；Event Timing 总延迟/输入等待/处理时长；输入收到至下一 rAF 的代理指标。Event Timing 下限 16ms 且不覆盖 wheel；代理不是实际呈现延迟。

输入到下一回调的代理值使用回调执行时的 performance.now 减 received，并以 observedInput.clock=performance.now-at-callback 标记。rAF 的参数是共享帧时间戳，可能早于输入收到时间，用它相减会产生负值；无此 clock 标记的旧 capture 不可用该代理字段做前后结论。
- **实际发送 cadence/迟到/CDP 往返**。声明 intervalMs=16 只是计划；ack 可能把真实节奏拖成 30–45ms，禁止说“固定 60Hz”。maxInFlight 有界并发 1..16，收齐承诺，不无限积压；前后实际输入差异大须重录。
- Task/Script/Layout/RecalcStyle 时长、renderer 主线程忙碌比例、DOM/Document/listener 与 JS heap 前后。TaskDuration 不是整应用 OS CPU，未强制 GC 的单次 heap 差不是泄漏。
- 字符数/本地内容 hash/代码块表格图片数、起止位置/高度、可见消息锚点。无正文/标签；hash 仅是变化见证，不独自证明语义和视觉完全一致。

可用 witnessSelector 指稳定内容区域。assertStableWitness 适用于不流式且滚动不改变正文挂载的场景；虚拟化/流式需独立语义检查，不能为了全绿忽略缺内容。

原始 manifest 和报告一起保留在私有目录。修改 prepare、reveal 或 ready 后另建文件。

滚后恢复：原贴底按**新 max** 恢复并验证距底，适应 content-visibility 实际高度变化；阅读态仅从至多 3 个可见 hit-test 点找 data-mid/data-message-id 锚点，恢复行偏移。无锚点时合法 clamp 并写 warning/result.restoration，不能声称已验证相同阅读位置。禁止逐个测量离屏行以求恢复，那会强制布局并污染场景。

## v3 正式对比

- 空闲轮中出现 wheel、pointerdown 或 keydown 时采集失败。前后观察时间相差超过 10% 和 100ms 中较大者时拒绝对比。计时包含动作后的等待。
- 只有完整、同环境、同场景、带构建身份的 v3 普通采样可比较。first-entry 单轮，warm 3–20 轮，mixed 仅诊断。步骤名在测量内唯一。导航若在操作前已满足全部 ready 就拒绝执行。校准要求至少 30 帧。采集失败保留 incomplete，不重用旧路径。
- 统计实际收到的 wheel，收到时和下一帧回调分开记。没有回调时延迟为空。混入指针按下或键盘输入的滚动无效。比较输入计数、实际发出节奏 p50/p95、迟到 p95、观察时长、起止滚动高度和视口高度、起止内容哈希、字符数、表格/代码/图片数、锚点、净位移及恢复。几何容差 2px，节奏容差取 10% 和 2ms 中较大者，窗口取 10% 和 100ms 中较大者。单步滚动可作功能诊断，比较节奏需要至少两次发送。
- 每步报告单轮指标。不等价的步骤只给原因和负载，整组禁止汇总，命令非零退出。输入节奏更快、虚拟列表挂载范围变动等可另行描述，不能直接相减当作 CPU 收益。只比较同样的滚轮偏好、字体、主题和内容。导航用目标可见性与页面内容独立核验。预算见 [实验与回归](methodology.md)。
- 报告私下保存 scenarioDefinition，移除 build 和 targetId 后计算 SHA-256，比较时重新验证。采样语义改变后不修补旧报告。v2 不携带完整探针来源，使用 v3 重录。CPU profile、堆、trace 和 invalidations 仅用于归因，不能当作正式计时。
长矩阵可将进度重定向到**新的私有日志**，避免控制终端的输出背压干扰采集进程；先确认日志不存在，退出码仍必须检查。这只是工具侧隔离措施，不是产品修复或超时原因证明。CDP 超时后先保存 incomplete 和失败阶段，用新连接立即只读核实 renderer/探针/内存；随后能响应不证明此前未冻结。若反复出现，可另开诊断轮记录独立连接的只读心跳与采样 Node 自身事件循环迟到，区分 app、单连接与控制进程；额外诊断有负载，不能把它当无探针正式计时。拒绝擅自加长超时、自动重试吞错、reload 或杀应用“恢复”；正式重测另存，不覆盖失败轮，未定位就明确未定位。
