# 跨 Harness 账户额度调研

2026-12-06。覆盖 Muster 已注册的 Harness、Core 服务商和常见 Coding Plan。目标是查清余额、订阅窗口和请求限流的来源，找出能复用的开源采集器，并确定显示与归属规则。

**建议做成账户额度总览。** 每条额度以实际计费的供应商、账号或工作区、计量范围为身份。Harness 提供会话与计费来源的关联。Muster 负责匹配账号、缓存和展示，采集优先走官方协议和已接入的引擎，其他套餐用一个只读外部 JSON 入口扩展。首版即可让所有 Harness 查询覆盖状态，同时用多种计费类型验收。

## 用户看到的数值是什么

| 类型 | 典型数值 | 展示与归属 |
| --- | --- | --- |
| 订阅窗口 | 五小时、每周、计费月或套餐定义的独立额度桶 | 展示剩余比例或数量、重置时间、适用模型或功能。同一请求可能同时耗用多个窗口。 |
| 可用余额与付费超额 | 余额、购买的 credits、余额不足状态 | 保留货币或原始单位。有余额且套餐用尽时，是否能继续取决于供应商的超额付费设置。 |
| 账户、成员或 Key 预算 | 组织成员预算、项目额度、Key 的累计花费上限 | 标记限制范围。一个 Key 仍有预算时，账户余额也可能不足。 |
| 短时限流与容量 | RPM、TPM、并发、请求返回的 `Retry-After` | 展示临时限制及可重试时间。通过现有请求的协议字段或结构化错误取得。 |
| 历史用量及上下文 | 已发生的 Token、缓存量、费用估算、当前上下文窗口占用 | 继续放在已有统计或 Composer 上下文显示。余额、额度窗口、费用估算分别保留来源。 |

几个有代表性的真实差异。OpenCode Go 的多个窗口共享同一套餐，允许的额外用量可从 Console credits 扣。OpenRouter 的当前 Key 可以设置单独预算，账户 credits 是另一份数据。Claude Code 快速模式在订阅形态下使用额外 credits。标准档充足和快速档有可用付费额度是两个判断。Codex 的可消费 credits 与可兑换限额重置权益也分别记录。 [OpenCode Go 额度](https://opencode.ai/docs/console/go/) · [OpenRouter 当前 Key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) · [Claude Code 快速模式](https://code.claude.com/docs/en/fast-mode) · [Codex 账户协议](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt)

## 可读数据源和接入边界

表中的「公开接口」有供应商文档或官方 SDK 声明。「开源实现」说明有可查的采集代码或产品，但接口版本、权限和跨平台覆盖仍须用相同账号验收。官方控制台、原生斜杠命令和错误回执各自也是有效证据，机器读取能力另行确认。

| Harness / 计费来源 | 能读取什么 | 接入判断 |
| --- | --- | --- |
| **Codex → ChatGPT** | App Server `account/rateLimits/read` 返回当前账户的 `rateLimitsByLimitId`，兼容旧单桶。桶内可有首要和次要窗口、已用比例、重置时间、套餐、付费 credits 和限额状态。`account/rateLimits/updated` 提供更新。`account/usage/read` 是历史活动，属于另一类。 | 直接复用现有 App Server。先确定账号和有效路由均指向该订阅。API Key、第三方网关和 OpenAI 的不同认证连接各按自身能力处理。更新通知按桶合并，保留没有随本次通知出现的窗口。 [官方协议](https://learn.chatgpt.com/docs/app-server) · [T3 Code 路由校验](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/CodexProvider.ts) |
| **Claude Code → Claude 订阅** | 官方状态栏 JSON 在适用账号的响应之后可带五小时和七天的已用百分比与重置时间。Agent SDK 公开 `rate_limit_event`，含状态和可选窗口、利用率等。T3 Code 另外通过 SDK 的实验性 Usage 读全量窗口，Orca 可选择用 OAuth 查询获取更多数据。 | GUI 先消费已有 SDK 事件，事件只更新它实际携带的桶。无活动的完整窗口查询另验实验接口的版本、账号与开销。终端可选用官方状态栏结果并尊重用户已有配置。API Key / Bedrock / Vertex / 第三方套餐跟各自计费方走。 [Claude 状态栏](https://code.claude.com/docs/en/statusline#available-data) · [Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent) · [T3 Claude 采集](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ClaudeProvider.ts) · [Orca Claude 轮询](https://orca.dev/docs/agents/usage-tracking#claude-usage-polling) |
| **GitHub Copilot CLI** | 官方 SDK `account.getQuota` 返回账号 entitlement 的多桶快照。SDK 另有 `session.quota.get`、`session.quota.refresh` 和 `session.quota_observation`，可以呈现会话所属 provider 的预算、余额或请求准入状态。不同产品保留请求次数、AI credits 等原始含义。 | 已有 ACP 负责会话，额度需验证通过同安装、同账号的 SDK/RPC 能读到。普通月用量、组织用户预算和每个会话的开销上限各自标范围。SDK 文档已经区分权威预算、参考余额和准入状态，可直接借鉴其数据表达。 [Copilot SDK 额度](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing) · [GitHub AI credits](https://docs.github.com/en/copilot/how-tos/manage-and-track-spending/monitor-ai-usage) |
| **OpenCode → Go / Console / 自带 Key** | 官方 Go 有 5 小时、周和计费月窗口。推理响应的 `opencode.allowance` 表示该请求消耗，`billing_source` 说明费用来源。官方 CSV 导出是历史用量。T3 Code 通过支持该能力的 OpenCode 2 server 读取现有 Go 与 Console 窗口。Orca 和 CodexBar 另有按账号查控制台或计划的采集。 | 分别识别 Go、Console 按量和 BYOK。现有 server 有合适接口时复用，其他场景选接外部源。单次扣量数据或历史 CSV 无法独自提供实时剩余窗口。 [Go](https://opencode.ai/docs/console/go/) · [推理计费字段](https://opencode.ai/docs/console/api/inference) · [T3 OpenCode 2](https://github.com/pingdotgg/t3code/blob/main/packages/provider-opencode/src/server/v2/usageLimits.ts) （2026-12-09 复核：官方已公开 `GET https://opencode.ai/inference/go/v1/usage`，用同一个 Go Key 返回 rolling/weekly/monthly 的已用百分比与重置时间；本仓已接入，见 [额度页](../features/usage-stats.md#harness-额度页)。） |
| **Antigravity** | 官方 `/usage` 可观察模型额度。T3 Code 对较新版本 `agy usage --json` 解析模型组、剩余比例和重置时间。Orca 记录了兼容版本的 `agy -p /usage` 路径。 | 优先验证无需推理且能返回结构化数据的本机命令。没有该能力时保留手动查看入口或读取外部源。Google 账号与 API Key、Cloud 项目的额度作用域分别绑定。 [Antigravity CLI](https://antigravity.google/docs/cli/reference/) · [T3 Antigravity 解析](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/antigravityUsageLimits.ts) · [Orca 实现说明](https://orca.dev/docs/agents/usage-tracking) |
| **Gemini CLI / Gemini API** | Gemini CLI `/stats` 提供会话用量，Code Assist 管理方文档说明个人或项目请求配额。CodexBar 有对应登录形态的采集。 | Code Assist、Gemini API Key、Vertex 或 ADC 的项目额度绑定不同。以所用认证和上游为准，账户范围未确认时放在总览。 [Gemini CLI FAQ](https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/faq.md) · [Google Cloud 配额说明](https://docs.cloud.google.com/gemini/docs/quotas) · [CodexBar 来源](https://github.com/steipete/CodexBar/blob/main/docs/providers.md) |
| **Cursor CLI** | Orca 通过其选定的 Cursor 登录读取个人月用量。团队管理 API 和个人订阅各有权限和含义。 | 个人账户先走已配置的外部来源并核对归属。组织级用量可由有权限的团队来源独立提供。 [Orca Cursor 来源](https://orca.dev/docs/agents/usage-tracking) · [团队计费文档](https://prod.cursor.com/docs/account/teams/pricing) |
| **Grok Build** | 当前公开套餐有跨 Grok 产品共享的周额度。旧套餐仍有不同的月池，第三方模型可以从另一余额扣。T3 Code 与 CC Switch 已有相应版本的用量探针。 | 读到哪些桶显示哪些桶，保留模型范围和新旧套餐语义。以当前路由区分订阅与自定义端点，用开源探针的覆盖证据作为起点。 [Grok Build 用量与限额](https://docs.grok.com/build/agents-window/help/models-and-usage/usage-limits) · [T3 Usage](https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md) |
| **Kimi Code** | 官方 `/usage` 给出 Token、上下文和套餐额度，错误说明可指出五小时或七天耗尽。CodexBar 有 Kimi API Key 来源并区分地区。 | CLI 用户可直达官方查询。自动显示优先验证同区域、同套餐的结构化结果或外部源，按响应保留窗口和比例。Moonshot 普通 API 与 Kimi Code 分别显示。 [Kimi CLI `/usage`](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/slash-commands.md) · [Kimi 错误参考](https://www.kimi.com/code/docs/en/kimi-code/error-reference.html) · [CodexBar Kimi](https://github.com/steipete/CodexBar/blob/main/docs/kimi.md) |
| **ZCode / GLM Coding Plan** | ZCode 官方把本机应用用量与个人套餐分开展示，也支持国内 BigModel 与国际 Z.ai。Orca 和 CC Switch 分别有可配置的套餐读取路径。 | 用实际地区和套餐身份匹配外部数据。普通 API、套餐 Key、桌面账号和重置权益各保留来源。Muster 的 ZCode App Server 当前是否提供相同额度能力待验。 [ZCode 使用统计](https://zcode.z.ai/cn/docs/usage-stats) · [ZCode 计费路由](https://zcode.z.ai/cn/docs/configuration) · [Orca GLM](https://orca.dev/docs/agents/usage-tracking) |
| **MiniMax M Plan / Token Plan** | 官方列出控制台、`mmx quota` 和 `GET /v1/token_plan/remains`。计划可能同时有额度窗口、credits 和 API 短时频控。 | 适合作为首个直连第三方套餐。使用用户指定地区的套餐凭据和官方地址，单独保留短时限流和付费余额。 [MiniMax M Plan 官方查询](https://www.minimax.io/m-plan?jump_info=1) |
| **MiniMax Code（`mcode`）** | `mcode acp` 提供聊天接入，交互式 `/status` 显示登录账号与套餐窗口。官方 Token Plan API 支持订阅 Key 查询。 | 使用 `mcode` 实际选中的官方套餐 Key 和对应地区。OAuth 会话使用原生 `/status`。`mmx` 的账户配置有独立作用域。 [MiniMax Code CLI](https://github.com/MiniMax-AI/minimax-code) · [用量面板版本记录](https://github.com/MiniMax-AI/minimax-code/blob/main/packages/tui/CHANGELOG.md) |
| **DeepSeek / OpenRouter** | DeepSeek `GET /user/balance` 返回币种、可用余额、赠送与充值余额和 `is_available`。OpenRouter `GET /api/v1/key` 返回该 Key 的用量、可选预算与剩余，账户余额另有 API。 | 适合作为 Core 或其他 Harness 走这些 Key 时的直连样例。按货币、账号/Key 范围和实际端点显示。 [DeepSeek Balance](https://api-docs.deepseek.com/api/get-user-balance/) · [OpenRouter Key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) · [OpenRouter 余额说明](https://openrouter.ai/support) |
| **Qwen Code / 百炼 Coding Plan** | Qwen OAuth、QwenCloud、阿里云 Coding Plan、Token Plan 与普通 API Key 都是不同模式。百炼控制台可显示套餐用量，官方错误区分五小时、周、月窗口。 | 登录成功只证明当前认证有效。可以展示已确认的限额状态和控制台入口，实时快照需要实际套餐源。 [Qwen Code 认证](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md) · [百炼 Coding Plan FAQ](https://help.aliyun.com/zh/model-studio/coding-plan-faq) |
| **MiMo Code / MiMo Token Plan** | 官方列出套餐 credits 和适用窗口。已有公开请求希望补充用套餐 Key 读取实时额度的接口。本次未核实到该场景的公开读取合同。 | 首版支持供应商控制台入口和显式外部源。MiMo Code 选择其他服务商时用其他服务商的计费范围。 [MiMo Token Plan](https://platform.xiaomimimo.com/token-plan/) · [MiMo-Code 额度接口讨论](https://github.com/XiaomiMiMo/MiMo-Code/issues/2495) |
| **Command Code、Cline、Kilo Code** | Command Code 官方 `/usage` 可看窗口和 credit 余额，CC Switch 有套餐模板。Cline Provider 用自身 credits。Kilo Gateway 有余额与用量查询能力，BYOK 由上游计费。 | 取决于当前会话使用内置服务商还是自带 Key。模板或外部源能明确绑定账号时展示。CLI 人工查询可作为回退入口。 [Command Code 限额](https://commandcode.ai/docs/resources/usage-limits) · [Cline 计费](https://docs.cline.bot/core-workflows/task-management) · [Kilo 计费](https://kilo.ai/docs/gateway/usage-and-billing) · [CC Switch 模板](https://github.com/farion1231/cc-switch/blob/main/docs/user-manual/zh/2-providers/2.5-usage-query.md) |
| **Devin CLI、CodeBuddy Code** | Devin 有组织和企业消耗分析与预算接口。CodeBuddy 可在账户中查看本人积分及团队配额。外部项目有自己的账号探针。 | 将团队范围与该用户会话额度区分。仅有组织报表时按报表显示，实时个人剩余需确认账号与字段。 [Devin API 面](https://docs.devin.ai/api-reference/overview) · [CodeBuddy 计费](https://intl.cloud.tencent.com/zh/document/product/1316/84380) · [CodexBar Devin 来源](https://github.com/steipete/CodexBar/blob/main/docs/providers.md) |
| **Muse Code** | T3 Code 在活跃线程收集原生窗口，文档注明不跨重启保存。Orca 源码还有按 CLI 版本探测 `muse usage` 的实现。Orca 本机历史中的 Token 明细属于统计。 | 已确认来自同账号的运行时额度事件可以接入。独立 CLI 查询留给实际支持的版本，等待数据时不拼出额度百分比。 [T3 Muse 说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md#subscription-limits) · [Orca Muse 探针源码](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/rate-limits/providers/muse/muse-usage-fetcher.ts) |
| **Muster Core、Pi、Oh My Pi、Hermes Agent 及自定义 Harness** | 额度由实际模型服务、代理或账户配置决定。Muster 可以观察自己发出的请求。ACP `usage_update`、历史转写、Token 费用和 RPM/TPM 各自表达不同数据。 | 通用适配按所选服务商绑定。支持官方 API 的读 API，支持本地读取的接驱动，专用额度通过外部源添加。自托管本地推理只有明确配置了限制时才显示对应额度。 [Muster 目录](../features/gui-harness-integration.md) · [ACP 会话使用量](https://agentclientprotocol.com/protocol/v1/prompt-turn#session-usage-updates) · [OpenAI API 限流](https://developers.openai.com/api/docs/guides/rate-limits) · [Claude API 限流](https://platform.claude.com/docs/en/api/rate-limits) |

## 开源方案怎么选

| 方案 | 能复用的部分 | 维护代价 |
| --- | --- | --- |
| **T3 Code** | 同一账号在多个环境可合并，线程可看匹配的窗口。支持配置自有 HTTP 额度源，含 `version`、账号、实例绑定和窗口。 | 很适合借鉴接入合同和路由校验。直接搬 Provider 生命周期和全量聚合层会迁入一套额外的进程、鉴权和持久化。 [T3 Usage 和外部来源](https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md) |
| **Orca** | 状态栏按最紧张窗口显示，展开完整额度。当前账号和其他账号分别可见。Claude 可以用显式 polling 或状态栏数据，打开界面和换账号触发有节制的刷新。 | 适合作为交互和异常处理参考。不同探针涉及本机环境、第三方私有端点、账号和平台兼容，各自有维护成本。 [Orca Usage](https://orca.dev/docs/agents/usage-tracking) |
| **CC Switch** | 供应商卡片按官方订阅、Token Plan、余额和自定义查询读取，已配置的部分来源才后台刷新。 | 适合借鉴服务商绑定和覆盖目录。Muster 的扩展入口可以只消费结果 JSON，通用脚本执行和代理接管各自有独立职责。 [CC Switch 用量查询](https://github.com/farion1231/cc-switch/blob/main/docs/user-manual/zh/2-providers/2.5-usage-query.md) |
| **CodexBar / Win-CodexBar** | 可直接复用用户已装的 CLI 输出。CodexBar 原版有 macOS/Linux CLI、供应商目录及版本化 dashboard 快照。Win-CodexBar 有原生 Windows CLI、JSON 和本地服务。 | 首选的本机外部来源。两套产物独立发版，先以 `usage --provider <id> --format json` 子集做输出夹具，检测 dashboard 版本与可用性后再采用稳定的显示合同。固定请求来源和账号，校验更新时间、原始 scope 和身份是否足以绑定。 [CodexBar CLI](https://github.com/steipete/CodexBar/blob/main/docs/cli.md) · [原版 Dashboard API](https://github.com/steipete/CodexBar/blob/main/docs/dashboard-api.md) · [Win-CodexBar CLI](https://github.com/nesszer/Win-CodexBar/blob/main/docs/CLI.md) |
| **Quotio CLI、clanker-usage、ccusage** | Quotio 提供 CLI/REST 与 OpenAPI，可作为已部署的外部服务。clanker-usage 展示了单一格式表达 stale、时间戳、窗口和余额的例子。ccusage 用本机转写统计 Token 和估算成本。 | Quotio macOS/Linux 有预构建 CLI，Windows 暂无同源预构建版本。clanker-usage 适合参考结构。历史 Token 统计可以独立集成。 [Quotio CLI](https://github.com/nguyenphutrong/quotio/blob/master/apps/cli/README.md) · [clanker-usage](https://github.com/wakamex/clanker-usage) · [ccusage](https://github.com/ccusage/ccusage/blob/main/docs/guide/index.md) |

优先复用数据合同和用户已有安装。Muster 内置适配器只维护能通过官方协议或明确稳定来源取得、且本机有真实使用场景的数据。第三方变动频繁的登录和探测逻辑由外部来源维护。先支持一个版本化只读 JSON 入口，允许本机 CLI 或用户指定 HTTP，具体外部工具按各平台兼容性逐批验证。

## Muster 接入设计

### 先把「会话使用谁的额度」做对

```mermaid
flowchart LR
  S[GUI、终端或调度会话] --> R[解析实际计费路由]
  P[官方协议及已有驱动] --> Q[主进程额度快照]
  E[用户启用的本机 CLI 或 HTTP 来源] --> Q
  Q --> A[设置中的账户额度总览]
  Q --> M[按账号、工作区和额度桶匹配]
  R --> M
  M --> C[当前会话的额度摘要]
```

1. **绑定用上游身份。** 优先使用引擎或服务商确认的不透明账号和计费工作区标识，加上服务商、区域、实际账单路由与 scope。枚举 scope 至少包括账号、组织成员、项目、Key、模型组、功能或当前会话。一个账号有多个工作区时分别保存。无稳定标识的外部来源保留用户配置的来源 ID，可由用户绑定具体连接；同名账号、同名模型、同一 `baseUrl` 都不足以自动合并。
2. **合并重复显示。** 以服务商返回的计量桶 ID 及窗口 ID 去重。确认共享的账户套餐可列出关联的多个 Harness，例如 Core 与 OpenCode 使用同一套餐时只显示一次。切账号、换工作区、改网关或改认证后重新算关联。来自旧连接的异步回包保留在旧身份下或直接丢弃，绝不写进新连接。
3. **保留未绑定来源。** 外部来源能确认余额但无法确认活动会话归属时，在账户总览显示其标签和来源，并允许用户选择关联。显式关联标出来源和更新时间。读额度时继续由引擎或已有外部程序持有凭据。

例如，同一台宿主在 Claude Code 保留 Claude 订阅登录，又用 GLM 套餐 Key 跑一个工作区。订阅额度仍可出现在总览，该会话摘要使用 GLM 套餐。如果另一个 OpenCode 会话确认用的是同一份 GLM 套餐，总览只计一个额度桶，两个会话都能看到它。

### 一份快照可以包含不同类型的额度

- 结果保存 `sourceId`、采集方式、快照时间、账号/计费范围、检查状态和分桶结果。每桶保留原生 ID、单位、适用模型或功能、窗口长度、已用/上限/剩余中的实际可得字段、重置时间及可选可用性标记。金额保留精确十进制和币种，原生 credit 保留原名，正负余额和超出百分比按来源表达。
- 在适配层转换秒、毫秒和 RFC 3339 时间，按源明确区分比例与百分数。只有总量与已用量同单位且总量大于零才计算比例。明确的零、未知、无限制和供应商未报告是不同状态。预算、余额、请求容量与按请求计量分开。重置时间到达后触发刷新，再采用新结果。
- 组合使用快照和运行时事件。较新的单桶通知可以补齐已有窗口。上游确认全量结果时用其完整作用域替换；失败保留上次成功值并标明时间。通知或缓存中的窗口过期后显示「待刷新」，避免旧额度遮盖当前真实报错。 [Copilot SDK 预算、参考余额和准入状态](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing#overview)

### 界面与查询节奏

- 账户总览显示每个账号/套餐全部窗口与余额，附来源、账号作用域、更新时间和手动读取入口。Harness 详情显示与它绑定的额度。Composer 可用 `Claude · 5 小时剩 18% · 21:10 重置` 一类紧凑信息。余额类用原币种，缺少分母时直接显示余额。摘要选当前模型或功能命中的最低剩余比例，其他窗口和对应的重置时间放到详情。
- 有推送就消费推送。前台首次查看、切换账户和手动刷新可触发读取。后台复用缓存并按来源合并请求，较慢来源独立超时。高频限流按上游 `Retry-After` 或来源退避。Claude 一类需要活跃会话才上报的来源显示「等待引擎报告」；有账号但接口未开放、未登录、读取失败、旧快照分别说明。
- 外部命令复用现有进程生命周期，显式选择来源和账户，限制超时及输出规模。对外部 HTTP 只读取已配置的地址和预期 JSON，凭据留在主进程适配器。GUI、手机选用同一份脱敏投影。外部源只负责读取，不由渲染层启动进程或修改厂商设置。

### 跟现有功能如何接

- **`llm.quota`** 当前从扩展调用、Pi Worker 请求观测推算近窗失败情况，返回 `remaining: null`，已知重置提示也只来自错误。它可以继续解释「刚才为什么被限流」。账户额度读取先提供独立的数据入口。后续若需要给调度读取，在保留现有行为的同时加明确的作用域和来源字段，并同步工具及全局技能合同。 [当前 `llm.quota`](../../src/main/capabilities/hosts/llm.ts) · [归一及失败分类](../../src/shared/llmQuota.ts)
- **Worker 路由** 当前对 429、硬配额、鉴权及未确定投递分开处理。额度首版只展示。若以后用于调度，应只让新鲜、同一计费作用域、上游明确的硬耗尽参与候选预检，并沿用户的候选池规则继续。聚合器估值、旧缓存、没有数据、查询 429 和普通请求 429 不能证明硬耗尽。 [Worker 路由现状](../features/worker-routing.md)
- **使用统计与上下文** 沿已有入口表示历史发生量和当前上下文。套餐百分比不能从已观察 Token 或推理次数倒算，多客户端和计费倍率都会影响余额。 [使用统计](../features/usage-stats.md) · [ACP 会话用量](https://agentclientprotocol.com/protocol/v1/prompt-turn#session-usage-updates)

## 首批范围和核验

1. 基础入口覆盖全 Harness，包括绑定实际计费身份、总览、Composer 摘要、来源状态和统一刷新。内置来源并行验证 **Codex** 多窗口、**Claude** 原生窗口/限额事件、**Copilot** 的账户或会话额度、**MiniMax** 套餐，以及 **DeepSeek 或 OpenRouter** 的余额/Key 预算。外部入口用 **OpenCode Go 或 GLM Coding Plan** 验收，用来验证同一个来源结构能接社区工具和用户已有网关。
2. 夹具覆盖额度 0、未知、无限制、多窗口、模型专属窗口、超额付费、不同币种、动态切换账号、不含账号信息的外部结果、同模型名走两个端点、局部通知、缓存过期、时区与秒/毫秒、超出额度和查询限流。校验相同计费账号跨 Harness 的去重，以及旧响应不会污染新会话。只对 UI 已确认数据做额度展示。
3. 本机 macOS 的临时 HOME 探针确认 Codex CLI `0.173.0-alpha.4.1` 的 `account/read` 判定为未登录，`account/rateLimits/read` 返回需要鉴权。Claude `2.1.310`、Antigravity CLI `1.5.16` 只确认版本和可启动，未读取登录态。当前 `agy usage --help` 只返回总帮助，不能用来证明机器可读 `usage` 子命令可用。没有执行推理或额度变更。各来源的已登录行为、原生 Windows、WSL 和 Linux 真机，以及 CodexBar 两个项目当前输出对照待集成验证。
