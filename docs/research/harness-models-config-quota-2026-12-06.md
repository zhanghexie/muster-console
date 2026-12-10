# T3 Code、Orca、CC Switch 的 Harness 模型、配置与额度

2026-12-06。对照公开源码、产品文档和 Codex 官方协议，并用隔离目录运行本机 Codex 的无推理探针。

| 项目 | 模型与配置 | 额度与显示入口 |
| --- | --- | --- |
| T3 Code | 每种 Provider 有独立探针。Codex 分页读 App Server 模型目录，并同时取得账号和有效配置。模型行可分别声明 Reasoning 和 Service Tier。 | Usage 分开呈现历史 Tokens、估算费用、订阅 Limits。当前聊天也可打开额度快照，同一账号跨宿主合并。 |
| Orca | 模型探针尽量共用真实会话的二进制、环境和账户。模型菜单由各引擎的查询结果驱动，Codex 同时读取目录档位和线程回执。 | 状态栏默认展示最紧张的窗口，可展开所有窗口、余额和更新时间。额度按 provider 和账号读取。 |
| CC Switch | 以供应商卡片为入口，按鉴权方式拉模型，也可以生成 Codex 的原生模型目录和配置。Fast 可作为第三方原生 Responses 模型的逐行配置。 | 卡片显示套餐额度或余额，OAuth 账号、显式启用的模板、用户自定义查询各有入口。用量统计页汇总请求、Token 和费用。 |

产品入口：[T3 Code Usage](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/docs/user/usage.md) · [Orca 原生聊天](https://orca.dev/docs/agents/native-chat) · [Orca 额度说明](https://orca.dev/docs/agents/usage-tracking) · [CC Switch 添加供应商](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/docs/user-manual/zh/2-providers/2.1-add.md) · [CC Switch 用量查询](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/docs/user-manual/zh/2-providers/2.5-usage-query.md)。

## 模型列表和有效配置从哪来

**T3 Code。** Codex provider 先用 `account/read` 探测登录，在 `model/list` 中分页读取原生候选，同时读取 `config/read` 的有效配置。列表映射保留模型自己的推理档位、速度档和默认值。单独的 ChatGPT 连接也有通过该账号调用 `GET /v1/models` 获取可见模型的实现，再按 slug 合并本机 CLI 能力。它的官方文档把该连接方式和「复用 Codex CLI 登录」列为独立方式，分别说明可用速度。原生目录的响应可以来自 CLI 内置或缓存，因此只凭目录项无法确认账号实际授权。[CodexProvider.ts](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/CodexProvider.ts) · [CodexChatGptModels.ts](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/CodexChatGptModels.ts) · [T3 Code Codex 连接说明](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/docs/user/providers-codex.md) · [OpenAI 账号目录说明](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)。

**Orca。** Codex 探针复用聊天的启动解析，带上对应的 `CODEX_HOME`、二进制和环境，分页取 `model/list`，并独立判定未登录。账号级列表探测刻意隔离项目配置，活跃线程再结合原生回执解析当前选项。Orca 也分别实现了 Claude 模型元数据解析（包括 `supportsFastMode`）和 OpenCode 的模型列表解析。适配器可以返回准确的当前选项、部分目录或明确的不可用原因。[Codex 目录探针](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/codex/structured/catalog/codex-model-catalog-probe.ts) · [Codex 模型和会话选项](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/codex/structured/catalog/codex-structured-model-catalog.ts) · [Claude 模型目录](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/claude/structured/launch/claude-structured-model-catalog.ts) · [OpenCode 模型目录](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/opencode/model-launch/opencode-model-catalog-listing.ts)。

**CC Switch。** 「获取模型」既支持配置端点的模型协议，也有 Codex OAuth 的专门目录。供应商切换或聚合可生成 `model_catalog_json`，Codex 启动后从该文件加载自定义目录。CC Switch 维护按账号身份、工作区和 CLI 版本区分的官方模型快照，与第三方条目合并。无法取得账号目录时可退到本机 CLI 的 bundled 列表。它把来源明确为自有账号目录、CLI 内置、第三方拉取或用户配置。[按供应商发现模型](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/services/model_fetch.rs) · [Codex OAuth 目录](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/services/codex_oauth_models.rs) · [官方 Codex 目录缓存与写入](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/services/provider/codex_official_models.rs)。

**Claude 的另一种做法。** T3 Code 用不产生提示词的 Agent SDK 会话读取 `initializationResult()`，把原生返回的模型、自定义模型和按 CLI 版本筛选的内置目录合并。高级探针可另外读 SDK 的实验性 `getSettings()`，从配置来源识别思考强度上限。模型列表来源、配置覆盖和账号状态可分别变化。[Claude 探针及目录合并](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/ClaudeProvider.ts#L478-L600)。

## Codex 的速度档如何识别和设置

1. **目录声明。** `model/list` 的 `serviceTiers` 给出每个模型可用的档位 ID、标签和说明，`defaultServiceTier` 是模型目录的默认值。旧协议可能只有 `additionalSpeedTiers`。Fast 常见原生 ID 是 `priority`，旧目录也可能给出 `fast`。Ultrafast 独立呈现，按当前目录和账号/路由证据决定能否选。思考强度继续用独立的 `supportedReasoningEfforts`。官方 UI 把普通档叫 Standard。速度费率随模型、计量方式和账户而变。[Codex 模型协议](https://github.com/openai/codex/blob/4a7cc49a2350e06aed1fcda8125a043bc18ed36b/codex-rs/app-server-protocol/schema/typescript/v2/Model.ts#L13-L32) · [Codex 速度说明](https://learn.chatgpt.com/docs/agent-configuration/speed) · [Codex 价格](https://learn.chatgpt.com/docs/pricing?site_locale=en)。
2. **当前生效。** 原生配置中的 `service_tier` 是一个配置来源，`config/read` 的 `origins` 可以标明配置来源。线程的 `thread/start`、`thread/resume` 回执及 `thread/settings/updated` 可报告生效的线程档位。回执中字段未返回、明确为 `null`、显式为 `default` 和显式为 `priority` 应分别保留。线程回执能确认引擎应用的设置，服务端实际用了哪种处理模式需要另外的执行证据。[配置回执](https://github.com/openai/codex/blob/4a7cc49a2350e06aed1fcda8125a043bc18ed36b/codex-rs/app-server-protocol/schema/typescript/v2/ConfigReadResponse.ts) · [线程启动回执](https://github.com/openai/codex/blob/4a7cc49a2350e06aed1fcda8125a043bc18ed36b/codex-rs/app-server-protocol/schema/typescript/v2/ThreadStartResponse.ts) · [App Server 协议](https://learn.chatgpt.com/docs/app-server)。
3. **会话设置与按轮覆盖。** 当前协议中 `turn/start.serviceTier` 修改本轮和后续轮的线程档位。`turn/start.serviceTierForTurn` 只对新回合生效，省略或 `null` 继承线程，`"default"` 明确选择 Standard。T3 Code 在 `turn/start` 中传 `serviceTier`，并在适用场景调用 `thread/settings/update`。Orca 把会话选择归一到原生档位，按模型校验，发送前组装原生选项，也读取打开线程后的回执。CC Switch 的逐模型 Fast 选项改变生成目录中声明的档位，Codex 随后可用自己的 `/fast` 或下拉选项来设置速度。[Codex 按轮字段](https://github.com/openai/codex/blob/4a7cc49a2350e06aed1fcda8125a043bc18ed36b/codex-rs/app-server-protocol/schema/typescript/v2/TurnStartParams.ts#L54-L61) · [T3 Code Codex adapter](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts) · [Orca 速度档适配器](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/codex/structured/catalog/codex-structured-service-tier.ts) · [Orca 回合选项](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/codex/structured/turns/codex-structured-message-options.ts) · [CC Switch 目录写入](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/codex_config.rs#L2715-L2776)。

### 本机 Codex 探针

macOS 随 ChatGPT 安装的 `codex-cli 0.173.0-alpha.4.1`，使用临时 HOME、`CODEX_HOME` 和项目目录。`initialize` 回执经路径归一后匹配临时目录，`generate-ts` 生成的 schema 包含新旧目录字段和两种按轮字段。

| 调用 | 实际结果 |
| --- | --- |
| `config/read` | 读取到夹具中的 `model_reasoning_effort = "high"` 与 `service_tier = "default"`，两项均有来源。 |
| `account/read` / `model/list` | 空账号目录返回待登录，仍列出 11 个可见模型。模型行暴露 `priority`，目录默认可为 `priority`。独立加上 `[features] fast_mode = false` 后，目录仍声明 `priority`。 |
| `thread/start`（临时线程） | 显式设了 `service_tier = "default"` 的配置下，选一个声明 `priority` 的模型，线程回执报告 `modelProvider: "openai"`、`serviceTier: "default"`。 |
| `account/rateLimits/read` | 明确返回需要账户鉴权，无法取得订阅额度。 |

本次验证只执行协议读取和一条空线程创建。已登录额度、真实 Standard/Fast/Ultrafast 请求及计费、Windows/Linux 真机行为均待实现阶段验收。

## 额度、余额与历史用量

更完整的供应商矩阵、额度语义、开源复用和账户匹配见[跨 Harness 账户额度调研](harness-account-quota-2026-12-06.md)。

| 来源 | 能显示什么 | 产品证据 |
| --- | --- | --- |
| Codex App Server | `account/rateLimits/read` 返回 `rateLimitsByLimitId` 和兼容的单桶 `rateLimits`。每桶可有多个窗口，带用量百分比、重置秒时间戳，以及可选套餐、credits 等。`account/rateLimits/updated` 推送新快照。 | T3 Code 先确认账号与有效路由，再查询官方订阅；Orca 本机优先使用 RPC，按路径、WSL 或故障情况走账号后端。 |
| 厂商订阅或余额端点 | 每家可用数据不同，可能是套餐窗口、月预算、付费余额或状态。带登录的本机 CLI、JWT/OAuth 对应账号、用户显式提供的套餐密钥各有边界。 | Orca 有 Claude OAuth、OpenCode Go/ZCode 等单独适配器。CC Switch 有内置 OAuth/Token Plan/余额模板和自定义查询。T3 Code 还可绑定自有 HTTP 额度源。 |
| 本机转写与代理计量 | 扫描已记录的 token、缓存和本地估价，或汇总经代理的请求。只有厂商返回计量窗口，才能显示可用额度和重置时间。 | T3 Code 经用户按 Agent 授权读取历史，费用是 API 等价估算。Orca 的 Muse 本地统计以 token 为单位。CC Switch 单独导入 Codex rollout，并提供用量统计页。 |

Codex 的账户探针有一个值得复用的判断。T3 Code 同时看登录形态和有效发送地址，再决定是否把官方订阅额度挂到该 Provider。Orca 对 WSL 和部分失败使用账号后端。CC Switch 的 Codex 模板也读账号后端 `wham/usage`，并合并可用的重置券。T3 Code 的内置订阅共享连接会过滤速度档，说明同一 Codex 模型在不同连接方式下可以有不同能力。[Codex 账号和额度协议](https://learn.chatgpt.com/docs/app-server) · [T3 Code 额度探针](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/CodexProvider.ts#L700-L825) · [T3 Code 订阅共享连接](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/Drivers/CodexManagedProvider.ts) · [Orca Codex 额度读取](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/rate-limits/providers/codex/codex-fetcher.ts#L215-L326) · [CC Switch 官方订阅查询](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/services/subscription.rs#L1050-L1100)。

其他引擎也有不同覆盖范围。Claude 在 T3 Code 可通过 SDK 的实验性 Usage 查询获取窗口，Orca 走 Claude OAuth 用量查询。OpenCode Go 可来自 T3 Code 的 OpenCode 2 server 或 Go API Key，Orca 文档给出账户控制台方式。Orca 的 ZCode/GLM 读取套餐端点，独立套件密钥可以覆盖 CLI 登录配置。Orca 源码也有对较新 `muse usage` CLI 的额度探针，产品文档另列本机 Muse token 统计。CC Switch 的历史统计有独立的 Codex rollout 导入。额度覆盖应按可用数据和实际账户逐项展示。[T3 Claude Usage](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/apps/server/src/provider/ClaudeProvider.ts#L534-L573) · [T3 各引擎额度说明](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/docs/user/usage.md#subscription-limits) · [Orca Claude](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/rate-limits/providers/claude/claude-active-usage-fetch.ts) · [Orca ZCode](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/rate-limits/providers/zcode/zcode-usage-fetcher.ts) · [Orca Muse](https://github.com/stablyai/orca/blob/1e63cf00c51a007fa591b8ad5a39d47336b31a12/src/main/rate-limits/providers/muse/muse-usage-fetcher.ts) · [CC Switch 历史导入](https://github.com/farion1231/cc-switch/blob/39f1059dd500f8741166e146244af8e33b7dd775/src-tauri/src/services/session_usage_codex.rs)。

## 对照 Muster 现状

| 能力 | 已有基础 | 增量 |
| --- | --- | --- |
| 模型发现 | 共用 `HarnessModelPicker`、手动刷新、持久缓存和按引擎的可选模型。Codex 已分页读 `model/list`，从有效配置取模型和思考默认。Claude 用 SDK `supportedModels()`，ACP 从空会话协商模型和配置，Muse/ZCode 各走原生发现。 | 在已有目录为模型记录可展示的能力、来源和检查时间，区分手动配置候选、上次快照和当前确认。保留按注册源目录读取与失败保留。 |
| 生效配置 | 通用模型参数支持描述符、作用域默认、会话覆盖和回合快照。ACP 已有通用 `select` / `boolean` 原生设置投影，模型栏主要专门处理模型和思考强度。Codex 与 Claude 有各自的原生回执和配置。 | 共用展示层读取当前值、默认来源和修改范围。ACP 按标准类别放置选项，SDK/RPC 驱动提供等价描述。 |
| 额度 | 现有「使用统计」是产品活动/调用统计；Codex `thread/tokenUsage/updated` 用于上下文占用；`llm.quota` 根据近窗失败观测计算，`remaining` 固定未知。 | 增加独立的 Harness 账号额度快照。设置页展示完整窗口，Composer 可显示当前账号最紧张的一个窗口。现有上下文指示继续表达当前对话的窗口占用。 |

Muster 入口：[Harness 接入](../features/gui-harness-integration.md) · [通用模型参数](../features/model-parameters.md) · [设置页](../features/settings.md) · [使用统计](../features/usage-stats.md) · [Codex 目录解析](../../src/shared/codexModels.ts) · [Codex 回合传输](../../src/main/agentSession/drivers/codex/appServerTransport.ts) · [`llm.quota` 实现](../../src/main/capabilities/hosts/llm.ts)。

## 建议方案：全 Harness 共用模型、配置和账户额度入口

Muster 维护一份产品目录、配置身份与用户界面，沿用驱动已有的协议和执行生命周期。Agent 设置对每个已注册 Harness 展示模型与当前配置、来源与刷新状态，以及取得到的账户额度。Composer 与定时任务从同一份能力描述生成控件。每项能力能独立刷新，目录、配置或额度的失败只影响对应数据。

| 接入范围 | 模型与配置 | 额度来源 |
| --- | --- | --- |
| ACP 全部预设，包括 Cursor、OpenCode、Gemini、Kimi、Copilot、Grok、DeepSeek、MiMo、Qwen | 优先复用 `configOptions` 和 `session/set_config_option`。按标准类别 `model`、`model_config`、`speed`、`thought_level` 和 `mode` 放置控件，保留原生标签、分组、有无选项与回执。未知类别可以作为引擎自定义选项保留。按实际会话与模型重新获取选项。 | `usage_update` 表示当前会话的上下文 token 和可选累计费用。订阅额度从当前账号对应的供应商、受管网关或用户配置的外部源取得。 |
| Claude Code、Codex | Claude 复用自己的 SDK 模型和配置发现，按 `supportsFastMode`、可用账号和原生配置验证开关。Codex 对接 `serviceTiers`、线程回执和 `serviceTierForTurn`；跟随时省略该字段，显式 Standard 传 `default`。旧版本按能力降级并明确提示。 | Claude Code 的原生状态栏 JSON 可报告 Fast 与订阅限额，Agent SDK 已有订阅事件和实验性查询，按版本和账号验证后选择。Codex 用 `account/rateLimits/read` 和更新通知。两家额度分别按真实计费规则呈现。 |
| Muster Core、外部 Pi、Oh My Pi、Muse、ZCode 及自定义驱动 | Core 复用已配置服务商、模型及 Models.dev v2 资料。外部 Pi/OMP 用各自 RPC，Muse/ZCode 用各自已有的模型发现。每种协议优先把已声明的选项投影到共用详情和选择器。 | 配额由当前服务商计划决定。Muse 若已安装 CLI 提供 `muse usage` 可接原生结果。ZCode/GLM、OpenCode Go、Kimi 等计划先验证上游能否用同一账号和实际路由读取。自定义驱动能独立提供额度来源。 |

协议依据：[ACP 标准选项类别](https://agentclientprotocol.com/protocol/v1/session-config-options#option-categories) · [ACP 会话用量](https://agentclientprotocol.com/protocol/v1/prompt-turn#session-usage-updates) · [Claude 状态栏字段](https://code.claude.com/docs/en/statusline#available-data) · [Claude Fast](https://code.claude.com/docs/en/fast-mode) · [Codex App Server](https://learn.chatgpt.com/docs/app-server)。

### 1. 一次交付全注册目录的覆盖框架

- 用现有 `HarnessModelPicker`、`ModelParameterDescriptor` 和 `NativeConfig` 扩展同一套界面。模型目录仍按引擎、执行端、账号/配置根和来源目录隔离。默认配置、用户选择与引擎确认值同时可查，各项明确是立即应用、下一轮、重连、下次启动或只读。普通刷新保留最近快照及其时间，用户切换来源时丢弃旧回包。
- 每个 Harness 明确列出模型发现、可读配置、可写配置、上下文占用和账号额度各自的覆盖状态。已登录但接口未提供、未登录、未启用、旧快照和读取失败要区分。Agent 设置显示完整信息，Composer 显示当前模型、可选参数和能确认归属的最紧张窗口。
- 验收用 ACP、SDK、App Server、Pi RPC、MSP、ZCode 和 Core 各自的现有适配器或模拟夹具覆盖共用入口。产品目录生成覆盖表，用录制或构造的协议响应验证，不使用测试账号全家桶。每批再按实际支持报告 Windows、macOS 和 Linux 真机结果。

### 2. 用一个只读额度接口复用各家的采集

- 额度归属实际计费账号和路由。OpenCode 连接 OpenCode Go 与同一 OpenCode 连接第三方网关需要分别识别。相同官方账号由多处 Harness 使用且能确认同一计量范围时，合并显示同一额度。身份无法确认的外部结果留在账户总览。
- 主进程归一额度的来源、查询时间、账号与路由范围、桶、窗口、单位和重置时间。百分比、请求数、Token、付费 credits、余额与本地估算分别保留自身单位。Codex 旧单桶与新多桶兼容，通知按桶合并。默认使用推送或低频合并刷新，断线保留已确认的上次结果。
- 官方协议或稳定的原生 CLI 优先。其他可从已有的 CodexBar / Win-CodexBar JSON 或版本化 HTTP 额度源读入；用户显式选择要呈现的账户数据。外部适配壳解析脱敏后的结果，原生进程与现有外部来源继续管理各自凭据。额度来源变更只需升级对应适配器或外部工具。

## 用开源上游降低维护成本

| 要复用的能力 | 候选 | 接入边界 |
| --- | --- | --- |
| 通用模型资料 | **Models.dev**（MIT），Muster Core 现有生成器已经引入其 v2 数据。 | 给上下文、输入类型、价格和已声明的推理档位补资料，按实际服务商、协议和模型 ID 匹配。用户当前在 Harness 中可选的模型继续由实际引擎发现。 [Models.dev](https://github.com/anomalyco/models.dev) · [Muster Core 数据源](../features/model-providers.md#core-官方端点思考档位目录) |
| Harness 会话选项 | **ACP** 的 `configOptions` / `session/set_config_option`，以及 Codex App Server。 | ACP 适用于当前由预设返回的模型、模式和自定义选项。ACP 的 `usage_update` 表示会话上下文和费用。Codex 的 `serviceTiers` 和按轮写入仍走官方 Codex 协议。 [ACP 配置选项](https://agentclientprotocol.com/protocol/v1/session-config-options) · [ACP 会话用量](https://agentclientprotocol.com/protocol/v1/prompt-turn#session-usage-updates) · [Codex App Server](https://learn.chatgpt.com/docs/app-server) |
| 多供应商订阅额度 | **CodexBar**（MIT），macOS/Linux 原版有 CLI，Windows 可用独立的 **Win-CodexBar**（MIT）原生 Rust CLI。 | 两边都支持 `usage --provider <id> --format json`，Windows 安装/发布包中的本机控制台程序叫 `codexbar-cli.exe`。两边分别发版，集成时按版本验证字段、账号身份和供应商覆盖。 [CodexBar CLI](https://github.com/steipete/CodexBar/blob/main/docs/cli.md) · [Win-CodexBar CLI](https://github.com/nesszer/Win-CodexBar/blob/main/docs/CLI.md) |
| 已有额度网关或个人仪表盘 | **Quotio CLI** 支持 JSON 和有 OpenAPI 定义的本地 REST 服务，已发 macOS/Linux CLI。**OpenQuota**（MIT）是三平台用户可独立安装的桌面仪表盘。 | Quotio 适合已有额度服务的用户选接，Windows 暂无 Quotio CLI 预编译发布。OpenQuota 优先作为独立界面使用。T3 Code 的版本化 HTTP 额度格式可用作外部源接口参考。 [Quotio CLI](https://github.com/nguyenphutrong/quotio/blob/master/apps/cli/README.md) · [OpenQuota](https://github.com/deviffyy/OpenQuota) · [T3 Code HTTP 额度源](https://github.com/pingdotgg/t3code/blob/9d4413a9267daaef5a5d0a3103bd91e93a9a2d71/docs/user/usage.md#connect-an-http-quota-source) |

三平台候选已按上游文档核对。额度外部源的版本兼容性、账号归属与真实登录态待集成验证。
