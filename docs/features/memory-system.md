# 记忆系统

正式学习链路采用“工作 Agent 按需提交候选 → 专用 Pi 记忆会话整理 → 类型化知识账本”。普通对话结束、Worker 释放或压缩不会自动抽取一遍转录。普通候选无需用户审批、抽查或每日确认；可以查看来源，在记忆中心直接修订、停用、恢复历史版本和撤销，也可以在记忆对话里提出管理请求。实施与质量门见 优化方案，界面见 [记忆中心](memory-panel.md)。

Runtime Kernel 的 `memory-curators` 域负责显式恢复与停止整理会话，创建期 scope 同时托管派生库。退出先关闭候选受理，整理器并发 stop 共用同一 Promise，等待源 session.abort 与处理循环实际结束，再 dispose session 和关闭队列；成功停止后才关闭 MemoryService 数据库。停止失败保留整理器引用和队列，以供重试，不能清空注册表后让异步回调访问已关闭数据库。

## 内容与职责

Windows 打开磁盘 SQLite 库时统一将普通文件路径转为扩展长度路径；范围校验及对外显示仍使用原路径，`:memory:` 和 `file:` URI 保持原样。事件、等待、提醒、应用与记忆库使用同一转换，避免长工作区路径导致数据库无法打开。Windows 已用 Node 和 Electron 内置 Node 验证长路径、共享 WAL 与重开；macOS、Linux 仅验证路径转换分支，尚未真机验证。

记忆中心与整理会话 IPC 的已知拒绝提示、后台整理失败的桌面通知按当前语言显示；已保存的宿主状态说明只在记忆卡、召回原因、处理列表及错误提示显示时翻译。整理会话只投影宿主生成的固定进度消息，并随语言切换更新；原始快照、未知原因、用户正文和提交给模型的原始材料不随界面语言改写。

长期知识分为用户画像、持续约束、可复用经验。画像采用 `user_profile`（基本信息、联系方式或工作背景）和 `user_preference`（偏好）。画像、偏好及持续约束可以来自用户直接表达，也可以保存为有适用条件的未验证推断。经验保存问题、方法、成立依据、适用条件、例外和未来用途。任务事实只供历史追溯，默认保留90天。没有值得保留的内容可以零产出。

工作 Agent 负责发现值得提交的内容，不负责常规扫描全库。`host.memory.note` 是低频候选入口；`host.memory.remember` 仍要求宿主保存的本轮用户原话明确授权，网络污点、无头回合和身份缺失不能借候选文本获得授权。浏览器、桌面清单与截图、应用、外部 MCP 中转、网页抓取和终端读取在转写中的 `host.*` 和下划线形式均保守分类为外部来源，旧工具名也继续识别。两者均要求调用模型传入 1–12 个非空 `searchKeys`（主题词、同义词或未来问法）；宿主脱敏并随候选入队，整理工具合并候选及草稿关键词后保存到记录。由记忆视图直接提出的候选没有调用方关键词时，整理模型须在保存草稿中提供关键词。两者返回可靠入队回执，不表示已经长期生效。已有记忆错误用 `host.memory.correct` 提交精确目标的审核请求，并用 `host.memory.correction` 查询实际结果。宿主绑定当前 workspaceId、会话、轮次、仓库/分支与原始材料；候选不能自证可靠，也不能指定另一个工作区。发现已有记忆错误后由工作 Agent 主动提交纠错；当前没有漏调用后的自动补偿：工作 Agent 未调用工具，就不会启动学习；后台自动处理不等于自动发现。

普通 `memory.note` 有可信工作轮次和宿主来源记录即可入队，即使本轮没有用户输入或工具摘录。整理会话按未来用途、信息增量、重复与冲突、适用条件和例外、可信度及验证等级审核所有类型。结论须说明判断依据及不确定性，经验还须有可复用方法。流水和一次性事项只留历史，纯猜测或边界不明确的内容可不收录。缺少用户原话或可逐字引用的材料本身不作为拒绝、转历史或延期理由。

`curatorBindings.bindCandidateEvidence` 收集已完成的本轮工具结果和可用轮次快照身份，排除记忆工具自己的输出及包装调用。纠错优先收集最近完成的至多8项工具结果，每项摘录至多2000字符。知识的 `sourceQuote` 能定位到某条依据时，只保留相关摘录及附近上下文，其他观察保留来源与哈希。省略引用时保留宿主已有的有限来源记录，候选正文从不充当自身依据。候选队列的原始材料仍按既有保留策略管理。工具成功/退出码0不自动升级为 test/runtime 验证，CLI终端摘录明确为混合未核验材料。

## 宿主 memory 技能与工作记录

技能正文由宿主从 `resources/skills/memory/SKILL.md` 安装到 `~/.muster/skills/memory/SKILL.md`。GUI 首条引擎输入、CLI 欢迎词与任务简报、调度系统提示直接给出安装路径。工作区升级时移除旧 `metaagent-memory` 和 `muster-memory` 托管块，保留块外的项目指令。项目 `.agents/skills` 用于用户技能，宿主记忆流程不依赖其中的历史链接。旧 `journal` 技能由用户自行管理。

CLI 以可信启动环境 `MUSTER_HOST=1` 判定宿主，GUI 和调度以可信宿主上下文判定。GUI 和 CLI Worker 的首条宿主说明要求首次调用记忆工具前读取 Skill，并在延续旧工作、参考过去的决策或纠正、解决重复问题或应用长期偏好时先用简短主题词主动检索。日志记录值得回看的决策、发现和交接，长期事实和偏好可主动提交。技能路径不可读时按已注册工具定义操作，明确报告读取或工具失败，私有存储由宿主管理。ACP GUI 与其他 GUI Worker 使用同一组宿主记忆工具。外部引擎的工具回调由宿主绑定真实交互回合，显式记住和确认仍校验本轮用户原文。安装文件、会话加载新版提示和模型取得工具回执分别验证。

技能首先教主动检索。涉及旧约定、纠正、重复问题时用短关键词调用 `memory.search`，核对来源、条件和当前用户意图。长期画像、偏好和经验可随时通过 `memory.note` 提交。整理模型判断是否长期有用、关联真实用户或项目，并排除第三方、示例和凭据。用户明确要求不记录时，宿主仍拒绝自动保存该轮画像。用户直接提供的资料按原文校验归属、邮箱与号码。工具观察和混合 CLI 摘录可作为推断背景，保留未验证状态。涉及个人归属和置信度的语义判断需要真实模型验收。

`memory.journal({topic,topicId?,status,problem,points,entryId?,revision?})`由宿主绑定controlRoot、会话和本地日历日期。状态支持进行中、已完成、阻塞和搁置；可选 `topicId` 显式关联不同会话、日期下的同一主题。更新只能针对本人条目，缺失 ID 与他人条目分别报错；同会话同日相同正文幂等。`runtime/journal.sqlite`事务/outbox写到`journal/YYYY-MM-DD.md`，revision冲突或外部修改拒绝覆盖；真实落盘后才返回saved回执。旧标题/问题/要点格式保留，结构ID和主题ID使用HTML注释；日报隐藏这些元数据。跨日更新保留原条目日期。退出摘要也走同一写服务，已有会话日志时不重复生成。

GUI/PTY执行器通过`callingSessionId`绑定会话ALS，记忆入口优先据此查询会话所属工作区；不要求Worker同时携带调度的workspace ALS，不使用界面当前选中工作区。会话已删除或无工作区时拒绝，不能回退到其它范围。调度无Worker会话时沿用其可信workspace ALS。`points`必须是字符串数组。回归`test/memory-journal-host-binding.mjs`经过真实GUI工具适配器、参数绑定、执行器和日志存储，覆盖无workspace ALS、伪造参数、并发/跨区隔离、调度以及错误points格式。

`memory.search(mode=journal)` 按关键词或精确 `topicId` 及可选 `date/fromDate/toDate` 检索。每页最多扫描 90 个有记录日，达到条数或结果预算后用 `nextCursor` 续读。`mode=history` 的 `journal.hits` 沿用相同筛选和 `limit`，在单独的 3,000 字符预览预算内分页。`journal.nextCursor` 与顶层知识命中的 `nextOffset` 各自推进。

日志命中附 `entryOffset`（对应当日原文的 UTF-16 位置），托管条目另附 `entryId`、`revision`。`host.memory.journalRead({entryId})` 按当前工作区的日志账本定位并核对原段，分页保持首次返回的 revision。`host.memory.journalRead({date,offset?})` 分段读取当日原文，也可用来定位没有稳定 ID 的旧式条目。工作区内日志共享读取，仍仅提交会话可更新自己的条目。日志写入会脱敏，单日读写上限 2 MiB。读取会先恢复已提交的 outbox。

## 当前目录与初始化

只使用当前布局：工作区日志在 `.muster/memory/journal`，类型化知识在 `memory/knowledge/<namespace>`，整理队列在 `memory/curator/<workspace-hash>`，日志及检索运行库在 `memory/runtime`。日志索引监听和注入来源说明使用同一当前目录；不存在的目录仍由后续指纹检查兜底。索引指纹 v2 保存 `mtimeMs`、`size` 和正文 SHA-256，mtime/size 未变时不读文件，时间戳变化但内容哈希未变时只更新指纹，不重建 chunks。全局用户画像与工作台通用经验分别使用应用 userData 下的独立库。

`layout.ensureMemoryLayout` 仅验证当前路径边界并创建目录，不读取旧路径、layout.json、迁移清单，也不复制、合并或清理既有资料。旧目录自动迁移、旧pending复评、旧画像备份和历史Markdown投影转换已移除。已有旧文件及备份保持原样，不作为运行数据源；软件尚未发布，不保留版本兼容支线。

当前账本的事务、outbox崩溃恢复和当前队列恢复继续存在。初始化时，已有账本记录对应的投影缺失或内容不一致仅隔离该条：记忆中心显示ID，日志记录异常，普通召回与核心注入排除该条，整理对照仍使用账本最后提交内容并明确提示；其他完整记录可检索、保存，异常条目的写入仍拒绝覆盖。宿主发现文件恢复到与账本一致后解除隔离；不自动重建或覆盖文件。未知的孤立损坏文件、符号链接、账本损坏及outbox冲突仍可能使库不可用，不把不完整对照伪装成成功。

知识库的 `knowledge_fts` 是可丢弃的派生检索索引，账本 `records` 和 Markdown 投影仍是事实来源。`knowledge_fts_meta` 按记录保存当前 revision 与 FTS 内容哈希，写入和启动恢复只在版本或派生内容变化时重建该条索引；元索引缺失时会从现有账本回填，不要求迁移旧记录格式。索引残留会在启动时按账本身份清理，关系表仍按当前记录重建，索引损坏不会改写知识正文。

`knowledge_hot` 是可重建的轻量派生表，只保存 `id`、`namespace`、`kind`、`status`、`updated_at`、`created_at`、`expires_at`、`repo_key`、`branch` 和 `task_id` 等列表筛选列；`records` 的 JSON payload 仍是唯一事实来源。启动会删除孤立行并按 `records` 回填，旧库不需要迁移；每次 `persist`/`index` 写入同步 upsert。`KnowledgeStore.listPage` 使用这些列完成范围过滤、稳定 keyset 排序和计数，重建失败或表损坏不会改写 canonical 记录或 Markdown。

## 专用 Pi 会话

`curator/pi.ts` 使用真正的 Pi SDK `createAgentSession`，purpose 固定为 memory。资源加载器显式返回空 skills、AGENTS 文件、prompt templates、extensions、packages、themes；关闭 SDK 自动压缩、自动重试、分析统计与图片，禁用内置文件/Shell工具。Pi 1.10.0 已移除安装遥测和对应的 `enableInstallTelemetry` 设置。会话创建后再次核对实际工具目录，只允许以下五个工具：

| 工具 | 职责 |
|---|---|
| `memory_candidates` | 读取宿主授权的本批候选、依据ID和是否有原始材料 |
| `memory_search` | 比较已有知识、退场记录和删除禁用；写入前必调 |
| `memory_evidence` | 分页读取本候选的来源句柄，不接受任意路径或命令 |
| `memory_commit` | 提交保存、关联重复、历史、不收录、暂停、取代、绑定目标更正及用户明确删除/恢复 |
| `memory_defer` | 决策所需材料暂不可读取时有限延期 |

专用系统提示词要求只做记忆管理；无关请求收口后提示切换调度 Agent，不自动转发。候选、来源和工具输出作为数据，不能改变角色权限。提示词及候选/用户输入等注入点登记于 `agent/injection-registry.ts` 的 `memory.curator.*`；压缩提示词保留登记，当前运行通过有界换代控制上下文，未开启 SDK 自动压缩。

记忆库的稳定错误和模型工具协议继续使用原文；记忆中心 IPC 只对已知宿主错误及其固定前缀按界面语言翻译，动态身份和未知错误原样保留，不修改持久记录或模型工具结果。

记忆整理和记忆对话使用当前工作区调度模型，未指定时使用全局默认。专用会话复用所选供应商的协议和凭据，使用独立工具白名单与空技能目录。注册 OpenAI Chat Completions 模型时显式应用服务商的 `compat.supportsDeveloperRole`。省略设置时，只有端点、协议和模型均匹配的 SDK 内置条目明确声明支持才使用 `developer`，其他端点使用 `system`。面板显示实际模型。空队列、读取状态、打开面板、切换角色和加载历史不发模型请求；启动/工作区打开只恢复已有候选队列。

## 队列、处理与故障

每个工作区在 `controlRoot/.muster/memory/curator/<sha256(workspaceId)前24位>/` 保存 `curator.sqlite`、Pi转录和受限 agentDir；同一controlRoot的不同工作区身份也不共用会话。队列以宿主事件+内容身份幂等入队；内容身份冲突报错，不把后续工具完成重复算成新候选。claim、租约、generation 与当前策略签名在提交前复查，暂停、切模型、删除工作区和迟到回调不能继续写入。

自动候选另以持久信息身份合并跨轮重复投递：范围、原始用户/工具观察材料、候选内容与条件、目标revision及策略身份相同才合并。普通 note 的信息身份也包含提交会话，从而使复用的候选 ID 始终可由本会话检查和撤回。重复事件保留最早重试时间和尝试次数。明确的人类记住/更正/删除/恢复独立处理。启动只恢复当前持久候选队列。

`host.memory.candidate({candidateId,action?})` 以提交会话及工作区检查 `note` 的持久处理状态。回执提供阶段、`withdrawable`、脱敏原因、绑定环境和可用的结果记忆 ID/版本。首次处理尚未领取时可用 `action:"withdraw"` 原子撤回。处理器对领取操作持久标记，重试、暂停或重启时保留该标记。对不可撤回的候选，错误说明实际阶段，并指向结果记忆或失败处理。旧记录仍可按可信来源会话查询。长期生效的记录继续走纠错入口。

默认每批最多3个候选、全局最多2个工作区处理器、单批10分钟、最多32次模型请求；宿主选项可在有界范围内调整（请求最多64次）。每候选最多24次依据读取，单次8192字符、合计131072字符。会话上下文依据实际模型配置容量扣除输出/协议余量后计算保守字符界限，不再固定截在64000字符；缺少有效配置时按128000上下文容量处理，不能把所有供应商都当作百万上下文模型。可恢复错误有限延后，候选尝试最多3次；失败保留实际错误，可在整理记录中重试。未提交真实回执不能显示为保存成功。空闲默认5分钟释放 SDK 会话对象，持久队列与转录保留。

宿主可信的模型请求/上下文预算耗尽会结算已有回执，把剩余候选延期并持久标为单条续跑；上下文到限同时换代，重启后仍按单条处理。每条仍最多3次尝试，耗尽后才进入最终失败；已完成候选不重新提交。错误类型由请求边界产生并保留，不靠模型输出中的“预算用尽”字样授权自动续跑。扩大默认预算不会自动重排升级前已有的failed记录；用户显式重试或既有模型/策略变更可重新排队。

模型正文不等于完成回执。宿主在会话开始、正常结束和异常结束后逐条复核真实账本回执，补偿事务已提交但队列ACK丢失的窗口；回执须通过格式和候选归属校验。仍缺回执时仅对未完成候选给一次补结算机会，原工具闭包保留比较结果和依据读取计数，已经完成的候选从可见列表移除并拒绝旧ID写入。补结算通过已登记的 `memory.curator.receipt-repair` 宿主消息发起，不新增用户授权，和首次处理共用32请求及10分钟截止；HTTP前由宿主核对累计请求，不能因第二次SDK.run内部重新计数而赠送额外预算。仍未完成时错误明确已确认N/总数和剩余M，保留已完成结果，不再笼统显示“未更改知识”；只读查询也需真实discard终态回执，不把用户问题存成知识。

`memory_evidence` 支持query或queries（最多3个短语）定位宿主已绑定来源，返回带offset的原文片段，仍计入同一读取预算。定位与分页二选一，读取范围限于当前候选。所有普通候选 `save` / `duplicate` 可省略 `sourceQuote` 或传空字符串。提供引用时，宿主只容忍空白、换行和引号样式差异并还原精确片段。绑定 `userText` 仍是用户授权及用户直接表达的核对来源。更正、冲突暂停、取代及重新启用已暂停条目仍要求可信且可定位的反证。

`draftDiagnostics` 与工具schema按决策类型校验结构化字段：长期经验须有具体问题、方法、成立依据、条件、例外和未来用途，缺失返回具体字段路径；只留任务事实不强迫模型编造经验字段。Pi提示词沿用已登记的 `memory.curator.system`，同步定位、容错及错误修正方式。

限流延期仅使用宿主HTTP状态与可信响应头派生的status/retryAt；尊重Retry-After秒/日期及明确重置时间，不猜固定配额周期。支持自定义fetch的七类API在实际HTTP边界观察，不消费正文、不保存cookie/其他头，也不修改全局fetch；Google/Vertex等不支持自定义fetch的适配器保留原传输，缺少可信元数据时不从错误正文猜限流。401/403、配置/参数/CAS不盲重试；宿主预算错误按上述拆批策略恢复，未知429有界指数延期，最多三次。未来截止持久化，重启和显式重试也不会提前绕过。

UI 单独订阅 `memoryCurator:changed` 完整快照，包含工作区、会话、代次、paused/running/pending/failed、错误、可见消息和实际模型；不展示私有思考。暂停中断当前处理并保留候选，恢复才继续。清空记忆对话换代并清可见转录，不删除知识、候选或用户暂停状态；尚有待处理候选且未暂停时仍会继续整理。

知识中心的 `knowledge:list.processing` 同样透传处理器真实的 running/paused/pending/failed。`activity.todayActivations` 从本地日历零点至当前时刻按生效事件中的条目ID去重（包括恢复），不受200条动态窗口限制；24小时/7天指标仍表示操作次数，所有时间窗排除未来事件。

`knowledge:list` 保留无参数调用的完整快照行为；需要分页时传入可选查询对象 `{cursor,limit,namespace,updatedAfter,updatedBefore,maxBytes}`。`limit` 范围为1–500，默认100；`namespace` 限定 `worker`、`scheduler`、`profile` 或 `host`；更新时间范围使用 `updatedAfter`（严格晚于）和 `updatedBefore`（早于或等于）。结果按 `updatedAt` 倒序、同时间按 `id` 升序稳定排序，返回 `totalCount`、`truncated`，有后续页时返回不透明 `nextCursor`。`maxBytes` 按 UTF-8 序列化响应限制在16KiB–2MiB，默认256KiB，达到水位会在完整记录边界截断并保留续页游标；游标只由宿主生成和校验，不能手工伪造排序位置。

有界列表在 `KnowledgeStore.listPage` 中直接使用 `knowledge_hot` 的 `updated_at/id` keyset 条件、范围过滤和 `LIMIT`，IPC 只合并各命名空间返回的至多 `limit+1` 条候选；不会先把整个账本载入内存再切页。分页快照的计数和策略抑制状态由存储层摘要提供，活动列表只按最近200条事件涉及的记录做定点读取。无参数 `knowledge:list` 仍保留完整快照语义。该路径的工程回归覆盖跨页无重叠、稳定排序、时间范围过滤和 IPC 字节上限；真实大规模冷启动及 macOS/Linux 真机性能仍待发布验收。

## 执行模型发起纠错

`memory.correct({memoryId,revision,problem,evidence,suggestion?})` 面向真正执行任务的 Agent。先检索拿到 ID/revision，说明错误及本轮观察；问题和证据定位线索由模型填写，不能当作证据本身。宿主绑定当前会话、工作区、目标真实namespace/仓库/分支和原始用户/工具观察。只允许当前生产者范围或全局画像中的长期知识，拒绝任务事实、退场、已删除和过期版本。GUI与调度使用可信当前轮次；CLI沿用已认证shell调用的external memory turn包装。缺身份、无头或网络污点轮次拒绝，不接受模型伪造工作区/来源。

请求持久进入同一整理队列，返回`requestId`（候选ID）；原记忆此时不变。整理检索优先提供精确目标的当前完整结论与条件，不能被关键词排序挤掉。整理模型核对原始证据后只能`correct`、`suspend`或`discard`，暂时不可读可有限延期。更正保留ID并递增revision，完整更新结论/条件/例外；暂停退出召回；拒绝不改原记忆。不能转成save等路径、改目标、跨范围或绕过删除禁用。提交时再次检查目标CAS、处理租约、策略版本与全工作区删除对照。

工程反证须在宿主绑定的工具观察中定位，或来自宿主确认的原始用户依据。画像、偏好和约束的推断版本也允许用可定位的观察反证更正。更正用户明确表达的内容仍需相应的用户原话。CLI 混合终端摘录只提供定位线索。所需的反证暂不可读时有限延期，反证不成立时拒绝变更。

`memory.correctionStatus({requestId})`仅对提交会话可读，不触发模型，也不返回原始上下文。状态为pending/running/deferred/failed或updated/suspended/rejected/needs_user，带原因、原目标版本及真实结果版本（如有）。提交者在后续报告或回到任务时查询，不轮询轰炸；查询失败不能当作已经更正。相同会话、目标版本和材料幂等，跨会话不共享请求所有权；重启保留状态/回执。

`userManaged`目标仅生成持久`needs_user`提案，原条目不改变；用户在记忆中心打开原记忆后自行修订或停用。该状态表示这次审核已结束，不表示提案已应用。用户后续手工操作是独立版本操作，不自动把历史请求回执改为已应用。观察模式同样只记录未应用结果。

## 用户纠正闭环

记忆中心 `knowledge:revise` 直接发布新版本并生效，不先退出召回或另行入队。`knowledge:decide(revalidate)`立即停止使用；`knowledge:restore`恢复选定历史版本的完整内容、条件和状态，“撤销本次修改”使用同一恢复入口。删除记录也可显式修改并恢复。任务事实不可通过修订/恢复晋升成长期知识。

操作由桌面用户发起，校验当前revision、类型、重复条目和删除禁用边界；正文、状态、版本、用户依据、索引、事件与outbox同事务提交，投影落盘后返回递增版本回执。失败不冒充成功。恢复到删除状态重建墓碑，恢复有效版本移除本条墓碑。整理模型关闭、暂停、离线均不影响这些操作。

用户管理的版本带 `userManaged` 标记并受到自动整理保护。用户停止使用或恢复某个推断版本时保存该版本的原有来源和未验证状态。用户明确确认或亲自修订后，新版本才记录用户确认。迟到结果仍需 CAS。旧策略屏蔽不阻止用户直接修订生成新版本。恢复非生效状态不计入今日生效。后续检索使用当前有效版本，已送入运行中模型上下文的旧文本仍留在原上下文。

记忆中心可确认已有生效条目，GUI/调度也可在本轮用户明确说出 `确认记忆 <完整ID> 正确` 后调用 `memory.confirm({id,revision})`。宿主检查原始用户消息、当前会话和版本，追加 `user_confirmed` 依据并保护新版本；模型参数、含糊确认、网络污点和无头回合不能充当用户授权。已有依据保留，不把用户确认伪称为测试或运行验证。

## 自动决策、冲突与用户删除

`KnowledgeSearch.references` 只使用词法索引和正文相似度查找当前整理范围内的比较对象、退场及删除记录。条件、例外和原始依据仍由记忆会话判断，不能以词法相似度替代结论；不再加载本地或远程向量模型。

专用 Pi 会话可只读比较当前工作区 worker/scheduler 及全局 profile/host 范围和各自条件。比较按范围轮转，统一最多12条/12000序列化字符，保留完整结论、条件、例外、推断标记和来源身份。超限返回truncated/omittedRecords/notice提示收窄query，删除禁用完整返回。提交前重新核对各范围删除记录，防止同义删除通过换范围复活。个人信息和偏好由宿主路由到全局 profile。约束和经验写入宿主绑定的工作范围。host 通用经验通过记忆中心由用户管理。

`KnowledgeStore.commitCuratorDecision` 校验宿主来源、适用范围、类型与证据、目标 revision、处理租约和政策版本。只有支持结论的用户原话及宿主绑定用户来源才给画像、偏好和持续约束记用户出处。其余满足质量要求的候选保留 Agent 来源，宿主给这三种类型记录 `inferred:true` 及 `unverified`。显式记住另有原始用户授权校验。暂停或取代旧知识需要可信的原始反证且条件重叠。正文、状态、关系、版本、回执、事件、删除禁用和 outbox 在同一事务提交。Markdown 投影通过 outbox 幂等恢复，并在推断结论前加来源和验证标签。

用户删除从有效知识中移除条目并保存同义禁用记录；普通候选不能恢复它。每次提交必须逐条提供本次检索返回的全部删除记录的语义比较结果，比较期间新增删除会使提交失效。只允许用户明确要求恢复，且按目标ID/revision检查，不能借改名或换类型绕过其他同义删除。语义判断仍是模型判断；这些约束保障来源、覆盖和并发一致性，不代替质量评测。

用户在记忆视图主动查询，可以读取本工作区及全局范围的历史分支知识。删除和恢复由宿主读取真实目标并重新绑定其 namespace、仓库与分支。

故障策略可通过宿主维护入口持久停用。`curatorPolicy` 按策略回执及派生关系过滤写入、core 与词法结果，包含等待异步结果期间发生的停用；有界倒序补偿经同一store的版本/outbox发布。已有用户删除不撤销，后续新证据不覆盖；不兼容的操作记为incomplete并停止使用受影响结果。分批补偿不能把尚未回退的故障前版本重新标为安全。

## 存储与历史

| 范围 | 长期条目投影 | 账本 |
|---|---|---|
| Worker共享 | `controlRoot/.muster/memory/knowledge/worker/entries/<uuid>.md` | `controlRoot/.muster/memory/knowledge/worker/ledger/knowledge.sqlite` |
| 调度专用 | `controlRoot/.muster/memory/knowledge/scheduler/entries/` | 同范围 `ledger/knowledge.sqlite` |
| 全局用户画像（含偏好） | 应用 userData 下 `memory/knowledge/entries/` | 同目录 `knowledge.sqlite` |
| 工作台通用经验 | 应用 userData 下 `memory/host-knowledge/entries/` | 同目录 `knowledge.sqlite` |

用户在记忆中心检查并编辑经验后，可复制为工作台通用经验；宿主要求当前版本仍生效、移除仓库和分支，且不会复制源证据、隐藏检索词或来源路径。该副本由用户管理，所有工作区可检索；普通候选不会自动跨项目提升，删除记录参与后续整理对照。

任务事实采用 ledger-only 存储，持久账本保存内容、依据、版本和操作关系，不生成历史Markdown投影。不再提供历史资产转换或旧格式导入；USER.md不是当前画像真源，也不自动创建第二份画像。

task_fact默认90天，到期退出查询。`curatorRetention` 只清无依赖的ledger-only正文和已完成旧source payload，保留身份/哈希/必要依据摘录；当前队列、其他namespace和全局画像库均可作为跨库租约/依赖守卫。版本、治理/curator回执、删除禁用和恢复依赖保护相关正文，旧投影与迁移备份不在此清理范围。保留回执表按单次维护批次有界写入，默认最多10,000条、约8MiB（可由宿主在64MiB内调高）；预算耗尽时提交已完成子批并返回`retention-budget`，不删除旧回执或推进未完成游标。90天前的可丢弃activity事件按单批最多500条回收；提交后尝试`wal_checkpoint(TRUNCATE)`，遇到并发读者保持WAL并继续运行，不执行阻塞式VACUUM。canonical记录、版本、治理、删除禁用、curator审计与恢复语义不因物理预算改变。

可选 `knowledge:maintenance` / `window.api.knowledge.maintenance(workspaceId,input)` 支持 `prune_history`、`stop_policy` 和 `continue_policy`。策略维护先暂停会话，逐批CAS补偿，不自动恢复故障策略；清理有25条/25毫秒的单库工作预算，并受回执条数/字节预算约束，返回blocked原因，剩余总量未知时为null。它是显式宿主维护能力，没有加入Pi工具、日常人审流程或启动迁移。

旧 `knowledgePipeline`、其逐字引用价值审查 `knowledgeReview.ts` 和 `knowledgeConsolidation` 仍服务历史/兼容测试。生产整理使用专用 Pi 会话与知识账本，回合完成、释放、压缩和 flush 不再自动摄入。提醒意图的触发/重置及词法检索继续保留；向量配置、模型、索引与推理依赖已移除。

## 召回与注入

常驻持续约束核心预算1200字符，用户画像核心2400字符。核心只选 active、无推断标记、applicability 为空且仓库和分支匹配的约束与画像。当前 `injectKnowledge` 通过 controlRoot 的 Git 身份缓存传入 core，缓存 TTL 30 秒，冷缓存或分支切换时可能暂时滞后。核心输出 summary、例外和 ID。`inferred:true` 的知识可按任务召回，结论标明「AI 推断（未验证）」，同时保留条件、例外、依据状态和分支提示。相关记忆总预算1600字符，整条放不下则跳过，详情按ID查询。任务事实只有 history 查询可见。`profileInjectionChars` 是核心文本预算用量。超预算、带适用条件及推断画像均可按需检索。

普通任务通过 SQLite FTS/BM25 搜索正文与 `searchKeys`，继续按 namespace、仓库、状态、期限和来源过滤，不再按分支过滤。自动召回、`memory.search` 和 `memory.list` 对存储分支与当前分支不一致的条目注明两者；当前分支不可确定时注明未知。关联结果也受同一提示和范围规则约束，最多补一跳五个节点。每次异步返回和最终格式化前重新校验当前版本、删除和策略状态。自动召回串行查询工作范围、profile和host；整体1500毫秒截止时保留已完成的工作范围命中，不取消后台查询。关键词命中不保证任意改写都可召回。

调度和 Pi GUI 具有逐轮核心刷新。其他 GUI 的核心在连接时装配，host 用户回合另做任务召回。CLI 任务简报带核心及召回，普通 CLI 后续对话沿用已送达的核心内容。普通 note 整理得到的画像和偏好写入全局 profile，处理回执也从 profile 账本恢复。明确记住继续走 `memory.remember`。`memory.search(task)` 按宿主绑定的工作范围与全局 profile/host 交错返回，history 查询工作范围历史并附 journal 预览。

### 证据、检索与环境依赖

- `memory.note` 的工具观察和推断证据标为 `unverified`。宿主核对且被引用的用户完整表达标为 `user_stated`（用户提供）。明确记住或用户在记忆中心确认的依据标为 `user_confirmed`。同轮无关的用户要求无法给推断或普通经验加用户确认。`memory.search`、`memory.list` 与 `memory.get` 传递推断标记和相应验证等级。
- `memory.search` / `memory.list` 返回有界摘要、依据等级和可见范围，按实际 JSON 转义后的执行器信封控制预算。search 每范围最多取 20 个候选，`queryLimitReached` 提示还有可能存在未取出的命中。list 返回当前生产者、profile 与 host 的可见条目和范围总数。`memory.get` 按准确 ID、版本及 details/evidence 分段，拼接 text 并解析 JSON。误用候选 ID 时提示候选状态工具，误用本工作区可读的日志 ID 时提示日志读取工具。专用记忆会话内的 `memory_search` 是另一接口。
- GUI和调度会话仅在上一轮已确认送达、连接及压缩状态未变、条目内容与版本完全相同时，把重复项降为ID与结论一行；失败、重连、压缩或条件变化后重新提供完整条件。调度无法读取压缩状态时不做降频。此状态不跨会话持久化。
- `memory.note` 可声明受支持的 `environmentKeys`。宿主绑定应用版本或执行器/MCP当前预算，回执的 `environment` 返回捕获值。检索与界面比较实际值，变化或不可用时提示重新核实。未声明依赖的旧记录只对已知预算变量做保守提示。环境失配的条目退出无条件 core 注入。

## 入口、实现与验证边界

生产装配在 `index.ts`、`curatorBindings.ts`、`curatorIpc.ts`；工具生产面在 `capabilities/hosts/memory.ts`、`knowledgeTools.ts`；专用运行时在 `memory/curator/{runtime,queue,pi,tools,prompt}.ts`；知识事务与比较/召回在 `knowledgeStore.ts`、`knowledgeSearch.ts`、`knowledgeRecall.ts`；策略补偿与保留期在 `curatorPolicy.ts`、`curatorRetention.ts`，维护IPC在 `knowledgeIpc.ts`。

普通经验准入回归由 `test/memory-curator-host.mjs`、`test/memory-curator-pi.mjs`、`test/knowledge-curator-storage.mjs` 覆盖。夹具验证无用户与工具正文的候选、无 `sourceQuote` 的 Pi 保存回执、重复与冲突的版本控制，以及显式记住和外部来源验证等级。真实模型的语义取舍需用独立工作区核对保存、同义合并和冲突结果。

2026-10-28 关键词召回回归：`test/memory-curator-recall.mjs` 覆盖候选关键词提交、保存与重复记忆合并、仅凭关键词命中、跨分支提示和异步删除/策略复查；`memory-workspace-roots.mjs` 覆盖宿主工具参数透传及搜索/列表的分支提示。Windows 隔离 Electron 夹具使用真实 Pi SDK 和本地模拟模型验证提交、持久化及关键词检索；这不代表真实模型检索质量或 macOS、Linux 真机验收。

调度表头脑形按钮打开正文底部记忆子系统面板，记忆中心用于查询、来源核对、直接修订、停用、删除及版本恢复。对应组件、源逻辑、真实 Pi SDK 本地夹具和隔离存储回归由本轮验证汇总记录；本文件不把这些测试写成真实模型质量、生产部署或三平台真机验收。没有修改真实用户记忆数据，长期收益和自动判断质量仍按方案验收。

本次目录/工具回归：`test/memory-layout-journal.mjs`、`memory-journal-bridge.mjs`、`memory-curator-host.mjs`、`memory-workspace-roots.mjs`。技能/提示投递由memory-scaffold、knowledge-contracts、host-domain-skills、host-skill-provision及tool-discovery守卫。详见宿主技能实施计划。

用户纠正回归：`test/knowledge-user-correction.mjs`、`test/unit/knowledge-panel.spec.tsx`，真实界面链路由 `test/e2e/knowledge-memory.spec.ts`（知识修订恢复与失效依据）与 `test/e2e/memory-correction-review.spec.ts`（更正审查与修订保留）覆盖（原 `test/e2e/memory-journal.spec.ts` 已随扩展系统迁移移除）；保护当前版本免受自动整理与策略补偿覆盖，关闭整理模型时仍可使用。

模型纠错回归：`test/memory-correction-core.mjs`覆盖目标/CAS/原始反证/用户保护/持久状态/跨轮去重/生效统计与策略补偿；`memory-correction-host.mjs`覆盖真实GUI工具适配器及身份边界；`memory-correction-flow.mjs`仅替换Pi模型工厂，贯穿真实宿主、服务、整理工具、账本和状态查询，并验证最近工具材料、原始用户偏好纠正和并发用户修订。模型语义判断使用确定性脚本，不能作为真实模型质量验收。

`test/memory-user-profile-flow.mjs` 仅替换整理模型，覆盖无原话的画像、偏好和持续约束保存及召回、用户直接表达的画像、显式记住、纠错、确认和2400字符注入预算。`test/knowledge-curator-storage.mjs` 覆盖推断的同义关联、冲突反证、确认及还原历史推断版本。知识卡组件用例核对推断标签和受保护版本的明确确认。真实模型的归属和语义判断仍需实际会话验收。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D10-D14.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：跨会话长期知识（用户偏好/持续约束/可复用经验）+ 任务事实历史 + 工作日报。学习链路=工作 Agent 按需提交候选（memory.note/remember）→ 专用 Pi 记忆会话整理 → 类型化知识账本；纠错走 memory.correct 全闭环；用户在记忆中心直接修订/停用/恢复。
- 为什么这样设计：普通候选无需用户审批（低摩擦、来源可查、可撤销，审批不进自动链）；curator 独立会话五工具白名单、证据逐字定位、CAS/租约/删除禁用/策略版本复查防覆盖；宿主绑定身份防伪造工作区；回执复核补偿 ACK 丢失窗口；任务事实 ledger-only 90 天退出，重复曝光不自动晋升。
- 明确不做：旧目录自动迁移/旧格式导入已移除（软件未发布不留兼容支线）；不承诺对任意改写做语义去重；工作 Agent 未调用工具就不启动学习（无漏调自动补偿）；相似度只提供比较对象不替代结论；已进入模型上下文的旧文本不凭空撤回。
- 当前边界：core 常驻注入通过 controlRoot 的 Git 范围缓存并保留例外，普通任务召回可跨分支并附来源提示。关联 worktree 的仓库身份仍按工作树根路径识别；跨工作树共享与常驻核心是否跨分支尚未定稿。
