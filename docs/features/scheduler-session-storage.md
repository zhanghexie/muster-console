# 调度会话存储

调度聊天的可恢复展示投影按 session 保存为 SQLite。一个工作区可以先使用基础 session，也可以通过 active pointer 切换到一个独立 fork session。Pi 原生会话文件仍由 Pi 存储负责，本功能只保存调度界面需要的消息投影。

## 入口与关键文件

- `src/main/runtimeKernel/schedulerSqlite.ts` 创建数据库、写入消息片段和工具行、分页读取、fork 元数据和时间归档。
- `src/main/runtimeKernel/schedulerSession.ts` 把 `agent:message`、`agent:token`、`agent:thinking`、`agent:tool` 和结构性编辑映射到 SQLite。
- `src/main/agent/orchestrator/buckets.ts` 创建 session adapter，并在生命周期边界保存 metadata 或当前 assistant 的变化。
- `src/main/agent/orchestrator/eventBus.ts` 先写 durable projection，再发布渲染事件。
- `src/renderer/src/components/ChatMessageView.tsx` 识别 `archived`，保持归档回合收起并卸载工具内容。

## 数据流

数据库文件位于 `scheduler-sessions/<session-id>.sqlite`。消息身份、顺序和生命周期在 `scheduler_message`，正文/思考/工具位置在 `scheduler_part`，工具参数和结果在 `scheduler_tool`，API、Pi 文件指针、fork 关系和 revision 在 `scheduler_meta`。正文只保留在 part 表，工具结果只保留在 tool 表。

流式正文合并到相邻 part，工具事件更新同一工具行。重复的 assistant 生命周期快照只更新变化的元数据，不复制工具参数和结果。底层 ordinal 保留后台处理顺序供恢复、审计和 fork。用户历史与搜索索引使用前台消息序号。后台消息中附带的问答、计划卡仅返回卡片和原消息 ID，正文、思考、工具结果、信纸和建议回复留在内部记录。

热历史和实时尾页使用 `src/shared/schedulerForeground.ts`。冷分页使用 SQLite 的前台消息部分索引计算总数和目标位置，只装载本页的消息，纯卡片行跳过 part/tool 读取。冷浏览不建立执行 bucket。跨页搜索通过同一入口定位，命中的序号可以直接用于聊天跳转。内部记忆证据读取使用完整分页，原始快照仍包含后台消息。

旧库存留的 `host`、`hostEvent`、宿主插话和明确代理来源可识别。V1 SQLite 首次打开时，宿主按 `mailbox-wake-` ID 索引找到有完整 64 位十六进制哈希的独立收信输入，核对其 `host: true`、非排队、非插话，以及下一条助手的来源后补记归属。新导入相同形状的历史沿用相同判断。普通事件摘要可能随真人回合投递，因此其后的无标记回复继续向用户显示。

## 时间归档

超过 `STALE_TURN_MS` 且已经完成的 assistant 回合会自动归档。归档保留最终正文、工具 ID/名称/状态和必要元数据，清除 thinking、工具参数、结构化输入、完整结果、预览路径和 patch。正文为空时才保存短摘要。归档消息带 `archived=true`，渲染层不再提供工具展开入口。

这一步只清理调度 SQLite。Pi 原生 session 文件不读取、不改写、不迁移。

## 已知边界

- 当前是 clean-break 存储格式，旧 scheduler NDJSON 不提供兼容读取或迁移。
- 归档依赖有效 `createdAt` 和完成状态。缺时间戳或未收口的回合不会自动清理。
- 真实 Electron 主进程内存、Windows/macOS/Linux 真机和安装包验证需要单独进行。
