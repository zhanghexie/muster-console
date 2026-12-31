# 外部项目与工具调研

这些文章记录公开项目、工具和方案的对比，以及对 Muster Console 的设计启发。实现现状见[文档总索引](../README.md)。

- [T3 Code、Orca 和集序的桌面架构与多会话性能对照（2026-12-31）](desktop-architecture-session-performance-2026-12-31.md) — 从源码分析 Codex 进程复用、后台正文订阅、终端限流和单机并发上限。

- [同一仓库跨设备调度（2026-12-31）](cross-device-dispatch-2026-12-31.md) — 对照 T3 Code 的负载均衡、Orca 的跨机派活与 Symphony 的并发控制，附两份 Git 克隆之间交接提交的实验。

- [多 Agent 看板与交付状态（2026-12-26）](agent-board-status-2026-12-26.md) — 从人要接手的动作、自动核验和交付证据比较七款产品，另附手机审查参考与[分组建议](../plans/implemented/board-status-redesign.md)。

- [MiniMax Bunny 与 Muster 调度机制对照（2026-12-26）](minimax-bunny-scheduling-2026-12-26.md) — 对照公开源码和技术报告，复现同一 Worker 返工后的回执与告警合并期间重启，给出验收、恢复和通知策略建议。

- [Pi 1.10.0 升级与插话复测（2026-12-19）](pi-upgrade-steering-2026-12-19.md) — 1.8.0 之后的变化、连续插话时机、调度工具注册与设置兼容性。

- [DeepSeek Harness Computer Use 迁移可行性（2026-12-10）](deepseek-harness-computer-use-2026-12-10.md) — Windows 驱动真机对照、后台点击路由和跨平台适配边界。

- [Claude Code 斜杠命令与 Muster 接入建议（2026-12-07）](claude-code-slash-commands-2026-12-07.md) — 对照现有会话能力，比较审阅、上下文、分叉、后台任务及旁问命令。

- [跨 Harness 账户额度调研（2026-12-06）](harness-account-quota-2026-12-06.md) — 各套餐、余额与限流来源，开源采集复用、实际计费账号归属和首批验收。

- [T3 Code、Orca、CC Switch 的 Harness 模型、配置与额度（2026-12-06）](harness-models-config-quota-2026-12-06.md) — Codex 速度档、有效配置和账户额度的源码对照，含本机隔离验证与 Muster 实施顺序。

- [Pi 1.8.0 升级与插话调研（2026-12-03）](pi-upgrade-steering-2026-12-03.md) — 上游版本变化、插话对照和升级兼容性。

- [T3 Code 远程控制与 Muster 多设备方案（2026-12-02）](t3-code-remote-access-2026-12-02.md) — 主机目录、独立授权、原生 App 的公网直连与锁屏通知。

- [Open Artifact 的作品编辑与会话协作（2026-11-30）](open-artifact-2026-11-30.md) — 九种作品的源文件、专用编辑器、批注回投与 Agent 宿主接入。

- [个人助理如何跨周接续对话、主动跟进与提出建议（2026-11-30）](personal-assistant-context-compaction-2026-11-30.md) — 对照 OpenClaw、Hermes 与 Letta Code 的记忆、历史取证、定时和条件跟进，以及用户可以拒绝的建议。压缩专项在附录。

- [dsh-im 多渠道接入方式与本仓移植可行性调研（2026-11-16）](dsh-im-multi-channel-integration-research-2026-11-16.md)：归一化渠道适配器、公共会话桥、凭据与状态隔离、连接监督，以及与本仓飞书桥、Agent Apps 和扩展运行时的差距。

- [开源 README 差距分析（2026-11-10）](open-source-readme-gap-analysis-2026-11-10.md)：对照 OpenHands、Cline、Open WebUI、Aider 的首屏定位、语言、安装、截图、代码入口、社区和发布信号，并记录本次 README/贡献流程落地项。

- [Agent 文件审阅与并行回退方案对比（2026-11-03）](agent-checkpoints-parallel-review-2026-11-03.md)：Claude Code、Cursor、Cline、Codex 官方机制及工作台共享目录并行边界。

- [开源工具的 GitHub PR 审查接入（2026-11-24）](github-pr-review-integrations-2026-11-24.md) — CLI 与原生 API 凭据、桌面端评审、Webhook 和 Actions

- [DeepSeek Harness 插件发布与目录维护（2026-11-19）](deepseek-harness-plugin-distribution-2026-11-19.md) — 官方插件列表、Git/npm 安装、静态索引生成和 dsh.pub 仓库链接投稿

- [多模型 Harness 的思考选项与目录分发（2026-11-18）](model-reasoning-catalog-research-2026-11-18.md) — Pi、OpenCode、Crush 与 DeepSeek Harness 的档位来源、隔离验证及独立 Git 仓库和静态分发选型

- [GitHub 反馈收件选型（2026-11-16）](github-feedback-intake.md) — 公开发布后的匿名查重、网页提交和应用内提交取舍

- [Magpie 技能、MCP 与子代理研究（2026-11-11）](magpie-library-capabilities-2026-11-11.md) — Library 归属账本、Skill router、MCP router 按需工具、原生子代理投影及工作台对照

- [跨 Harness Skills / MCP 管理实现深研（2026-11-06）](cross-harness-skills-mcp-implementation-2026-11-06.md) — 12 个固定 commit；中央库、声明生成与运行时网关；源码写入/归属/清理边界、Vercel API 发布差距及函数级实验

- [Computer Use / GUI Agent 当前方案校验（2026-11-03）](computer-use-landscape-2026-11-03.md) — 39 个仓库数据快照、驱动/平台限制、语义与视觉范式、任务授权与 host.desktop 修改建议
