# 个人助理如何跨周接续对话、主动跟进与提出建议

2026-11-30 核对 OpenClaw、Hermes Agent 和 Letta Code 的公开源码与项目文档。考察三个用户场景：几周后追问一项决定、在助理答应的条件满足时收到回信、在新证据影响当前目标时获得建议。以下记录实现机制。未运行这三个产品的跨周实测，也没有其提醒准确率或用户留存数据。

## 几周后问起同一件事，助理从哪儿接上

| 项目 | 当前会话如何继续 | 旧事如何找回，纠正如何生效 |
| --- | --- | --- |
| OpenClaw | 个人主会话默认可以持续滚动。逼近窗口时保留近期对话并做摘要，原转写仍存于会话库。显式重开会换活动会话 ID，同时保留原主会话键下可查的历史。 | 新会话读精选长期记忆，压缩前可先把值得保留的事实写入每日笔记，重开时补回近几日线索。后台整理能把重复或已过时的候选合并、取代并保留出处。跨私聊召回取决于隔离配置。见[主会话与重开](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/docs/concepts/main-session.md#L85-L120)、[带来源的记忆整理](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/extensions/memory-core/src/dreaming-consolidation.ts#L242-L271)。 |
| Hermes Agent | 消息平台可以恢复原会话。每个新会话开始时，只把限长的用户画像和助理笔记作为固定快照加入提示。助理可以增、改、删条目，任务边界重开时会读到更新后的快照。 | 用户问到旧决定时，`session_search` 用 SQLite 全文检索，再按会话和消息定位附近原话，检索本身无模型调用。检索隐藏子代理、看板 Worker 和工具会话，降低定时作业的排名，避免例行报告把真人说的那句话挤掉。见[记忆的读写与生效时机](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/user-guide/features/memory.md#L13-L86)、[历史检索与来源排序](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/tools/session_search_tool.py#L2-L49)。 |
| Letta Code | 同一助理可以有多个对话。它把少量影响后续行为的偏好、纠正和记忆索引放在提示里，把详细资料放在外部记忆。对共享记忆文件的更新提交后供后续调用使用。 | 对话历史由宿主保存。缺少过去的上下文时，可委派检索原对话。保存在记忆库的规则可以经版本历史追踪。可选的后台整理能复盘近期对话，把反复出现的教训写回记忆。见[实际助理提示](https://github.com/letta-ai/letta-code/blob/9a88d03d6542b8577215ccfaf3dee0a44fb9410f/src/agent/prompts/letta_local_memfs.md#L10-L48)、[后台记忆整理](https://docs.letta.com/configuration/memory#dreaming)。 |

以“上次为什么决定不加底栏按钮”为例：近期上下文可帮助理解“底栏”指哪个产品，任务记忆可以记下采用了哪个方案。要回答“为什么”，还要能定位用户当时说底栏太挤的原话。后来如果用户只为某个界面开了例外，回答还应按界面和时间说明适用范围。检索不到原始依据时，助理应把已知决定和推测理由分开说。这个场景同时检验召回、来源区分和纠正，单看压缩后的 token 数无法验收。

## 用户没有再发消息时，谁负责叫醒助理

| 机制 | 在上游实际怎样工作 | 对用户的意义 |
| --- | --- | --- |
| OpenClaw 的定时和条件提醒 | 一次性自动化处理约定时刻。条件意图可在相关会话的新消息命中时带入当轮，执行前检查作用域、到期、冷却和剩余次数。新安装预置的主动检查作业默认关闭，启用后可以空闲执行，对无变化返回静默结果。官方已移除从闲聊推断未来承诺并自动回访的实验。见[条件判断实现](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/extensions/memory-core/src/standing-intents-kernel.ts#L277-L319)、[主动检查](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/docs/gateway/heartbeat.md#first-setup)、[撤下的实验与一次性提醒](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/docs/automation/index.md#retired-inferred-commitments)。 | “周五提醒我”和“下次聊发版时提醒我”需要分别等待时钟和相关对话。后者可以顺着用户当时正在谈的事说。 |
| Hermes 的循环和定时作业 | 用户可为当前会话启动按间隔或按状态调整频率的循环，每个实际执行的 tick 都是模型回合。另一路 cron 可以先用脚本判断是否值得唤醒模型。`continuity` 可带入该作业上一次有实质内容的输出以辅助去重。`continuable` 可让用户直接就已投递的简报接着问。见[会话循环和成本](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/user-guide/features/loops.md#L101-L129)、[唤醒前检查](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/user-guide/features/cron.md#L1392-L1414)、[沿用上次输出](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/user-guide/features/cron.md#L1135-L1151)、[简报后的追问](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/user-guide/features/cron.md#L833-L855)。 | “有变化值得报”“我已经报过什么”“用户追问时能否接上”各有机制。只完成一次消息推送，后两步仍可能断。 |
| Letta Code 的后续调用 | 给助理的指令明确要求，承接未来行动时要安排下一次调用。约定时间用 schedule，正在进行的工作产生结果用 monitor。见[实际调度提示](https://github.com/letta-ai/letta-code/blob/9a88d03d6542b8577215ccfaf3dee0a44fb9410f/src/agent/prompts/letta_local_memfs.md#L93-L112)。 | 助理说“我来盯”时就能检查有没有安排好下一次接手的机会。 |

## 助理主动发现了值得做的事，如何提出

- **OpenClaw 允许执行中的助理顺手提出后续工作。** `suggest_task` 收取标题、简短理由和可独立理解的任务说明。工具举的例子包括过时的文档和缺失的测试，要求已经有证据。提出后原任务继续，操作者接受才另开任务，也可忽略。这个版本只在支持交互的 Gateway TUI 提供这组工具，建议保存在进程内，网关重启后消失。[工具实现](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/src/agents/tools/task-suggestion-tools.ts#L72-L85) · [界面和持久性边界](https://github.com/openclaw/openclaw/blob/0dd4e0a2a83e5fec767e4030639d33e8b96111e6/docs/gateway/config-tools/tool-policy.md#L90-L92)
- **Hermes 为“要不要以后定期替你做”保存用户的决定。** 定时作业建议单独落盘，待处理上限五条，使用稳定键识别同一建议。接受后才注册作业，拒绝记录会留下，后续遇到相同理由会跳过。官方列出从重复请求中发现机会等使用场景。代码可以证明去重与接受路径，机会识别的命中率还要看模型表现。[建议来源](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/website/docs/developer-guide/creating-skills.md#L378-L396) · [建议入库](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/cron/suggestions.py#L35-L38) · [判重](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/cron/suggestions.py#L93-L129) · [接受、拒绝及清理](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/cron/suggestions.py#L161-L202)

对 Muster，可以把调度看到的两份报告与用户的目标联系起来。比如“两个 Worker 的测试都过了，但测的是同一路径。你最担心的断线重连还没人测，建议在 Beta 前补一项。”这条建议指出了证据、影响和下一步。它是否值得单独出现在聊天里，还取决于决策时间和用户之前是否已经回应。落地顺序与验收见[调度设计](../plans/scheduler-conversation-and-delegation.md#让调度跟住承诺并在合适的时候开口)。

## 附录：活动窗口接近上限时

以下保留此前对 OpenClaw agent-core 和 Hermes 本地压缩器的源码核对，供定位手动压缩和图片边界使用。

### 何时启动

- **OpenClaw** 在占用超过触发线时做完整压缩。常规计算取窗口的 85% 与「窗口减去摘要及输出预留」的较小值。切分时从末尾按 token 预算保留最近消息，再调整边界，让工具调用与结果一起进入摘要或一起保留。[触发线](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/ai/src/utils/compaction-threshold.ts#L7-L18) · [触发条件](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/compaction/compaction.ts#L77-L91) · [切分与工具配对](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/compaction/compaction-cut-point.ts#L320-L359)
- **Hermes** 的压缩器按可用输入预算和配置比例计算触发线，包含小窗口修正。回合开始时执行预压缩，每轮重新估算真实待发消息的大小；消息数和估计 token 都没有改善时停止，避免为相同历史反复生成摘要。[预算计算](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor.py#L2649-L2689) · [回合入口与进展检查](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/turn_context_compaction.py#L432-L474)

### 图片与工具结果如何过边界

- **OpenClaw** 将旧图转成“摘要输入已省略图片”的标记，保留同条消息中的文字。摘要输入过长时优先分配预算给近况和用户陈述，旧工具输出取首尾并带调用线索，选材不改原转写。好处是图片不会单独挡住周围文字的摘要；图中没有被记录成文字的事实，摘要模型也无法补回来。[图片投影](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/compaction/utils.ts#L109-L138) · [摘要选材](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/compaction/conversation-serialization.ts#L103-L115)
- **Hermes** 分别寻找最近的用户图片和工具截图，对过期图片写入文字占位，给尚待处理的工具轮保留例外。它也先在副本上裁剪旧工具结果来选定范围，摘要器读取选中范围的原文。有可读归档后端时，提交阶段保存被折叠的工具输出，再把恢复路径附到摘要。归档写入失败时会记录原因，因此不能假定看到占位即可取回原始字节。[图片保留条件](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor.py#L1493-L1532) · [工具原文与归档](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor_window.py#L107-L153) · [恢复路径与后端条件](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor_window.py#L154-L179)

### 摘要后如何接续

OpenClaw 用上代摘要与新历史更新目标、已完成事项、决策、阻塞和下一步；重建上下文时在检查点之后接回保留的近期消息。Hermes 同样保留近期上下文，并把中间区间的工具原件路径交给后续回合。前者有利于快速恢复任务状态，后者有利于核对工具原文。图片占位本身均不构成视觉证据。[OpenClaw 摘要更新](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/compaction/summary-checkpoint-prompt.ts#L48-L65) · [OpenClaw 回放用例](https://github.com/openclaw/openclaw/blob/69c11514684bd2010a8644c4a3755103899bef36/packages/agent-core/src/harness/session/session-context.test.ts#L290-L313) · [Hermes 切分](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor_window.py#L78-L116) · [Hermes 归档线索](https://github.com/NousResearch/hermes-agent/blob/64a0dbbceddb39f81e54f01cc83b48d403b40274/agent/context_compressor_window.py#L145-L174)

### 压缩专项的验证建议

1. **先验证降低评估门槛是否减少手动操作。** 在同一份调度对话上记录候选首次出现的时机、是否成功提交、提交后的实际节省，以及继续问及旧决定时能否取回依据。OpenClaw 的 85% 属于全量压缩触发线，与本仓按可回收字符估算的局部折叠门槛用途不同。
2. **把“有图片”拆成可测的场景。** 用「旧截图 → 长文本工具链 → 用户追问」验证文字仍可折叠，近期图片与尚待消费的工具结果仍可用。若将来要折叠图片本身，应先验证能按稳定 ID 重取原图，且能向当前视觉模型实际重新发送。现有文本检索、分页读取可以复用；仅有图片占位时不可承诺能回答像素细节。
3. **给无收益的尝试一个停止条件。** 本仓已有净收益和重复提示门槛，可复用实际触发记录区分“没有候选”“没有提交”“确实节省”“同一范围反复失败”。先据此判断是否需要自动升级到完整压缩。[Muster Core 上下文压缩](../features/core-context-compression.md)
