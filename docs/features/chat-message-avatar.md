# 会话消息头像

> 状态：实现说明（2026-12-01）
> 代码主入口：`src/shared/userAvatar.ts`、`src/main/userAvatarFile.ts`、`src/renderer/src/userAvatar.ts`、`src/renderer/src/components/AvatarPicker.tsx`、`src/renderer/src/components/ChatMessageAvatar.tsx`、`src/renderer/src/components/settings/UserAvatarSettings.tsx`
> 关联：[chat-surface.md](chat-surface.md)（转写布局）· [theme-system.md](theme-system.md)（外观页即时偏好）

用户消息在右侧显示自选头像和气泡，交互调度的回复在左侧显示工作区头像和气泡。两者共享底色、圆角、描边和头像槽尺寸。Worker 的普通回复使用完整内容列宽度。跨会话 Agent 汇报、调度注入与宿主通知靠左。子代理使用 [职业角色头像](subagent-characters.md)。

[宿主邮箱](session-mailbox.md)的收信提醒使用宿主图标，展开后只显示提醒原文。宿主寄出的信件使用同一图标，代理来信及旧 `source=agent` 消息保留发送方的职业头像。

## 1. 用户可见行为

- **头像位**：调度回复、用户、`source=agent` / `source=scheduler` 注入和 `host:true` 通知均显示头像。用户放右侧，其余来源放左侧。普通头像位为 28px，间距 8px，首行顶对齐。宿主文字提醒把图标头像和提醒类型放在同一行，点击任一处都能展开或收起原文。
- **发送者**：
  - 跨会话汇报（`source=agent`）= 发送者 `sourceAgent.characterId` 对应的 24 个内置职业符号之一，使用透明扁平图，无圆形底盘/描边/圆角裁切，仍占既有 28px 槽；无角色的旧消息回落工程师「铆钉」，不借用接收者、用户或调度头像
  - 调度回复与调度注入（`source=scheduler`）= 当前工作区图标（内置图标、图片或 emoji），无图标时依次回落到区名首字和 🤖。本地命令回显沿用独立样式。
  - 宿主通知（`host:true`）= 圆角方底上的 16px 小电脑图标，优先于 `source`。图标在不同语言下保持一致，悬浮提示和无障碍名称随语言显示「宿主」或「Host」。
  - 用户（输入框手打，`role=user` 且无 source/host）= 外观设置所选
  - Worker/assistant = 不渲染头像，runtime/会话身份仍保留在上下文，不占正文宽度
- **连续省略**：同一组的后续消息保留头像空位（`.is-omitted` + `.chat-turn-anchor.is-continued` 压紧间距），省略位无 `title`。时间分隔和压缩线中断分组。调度回复与调度注入分别分组，跨会话 Agent 汇报逐条显示头像。
- **头像材质**：文字、emoji 和宿主图标共用 `--identity-surface / fg / border` 中性色，不随项目色染底。图片保留原色，连续省略时头像位透明。`ChatMessageAvatar` 用 `data-avatar-face` 标记 `image`、`text` 或 `icon`。
- **悬浮名字**：保留的头像带 `title`（完整发送者名），由全局 `TooltipHost` 接管——350ms 延迟、`.app-tooltip.mp-pop`。跨会话汇报=发送时的会话名（职业），调度注入=「调度 Agent」，宿主=「宿主」，用户=设置里的显示名（空则「我」）。
- **消息时间与操作**：简洁会话中，用户和调度注入的 `ChatHoverbar` 位于气泡下方，宿主文字提醒的时间与复制操作位于抬头右侧，窄栏可换行。悬浮消息或键盘聚焦消息内控件时显示。非简洁布局保留顶部时间位，也遵循悬浮和聚焦显示规则。
- **外观设置 → 头像**：仅提供 24 个内置职业符号、上传图片（中心裁方、缩到 128、按圆裁切）和显示名；用户已要求移除 emoji 网格、自定义输入与采用按钮。图案沿用 [子代理职业角色](subagent-characters.md)；点选即时保存并更新已挂载消息的用户头像，重启仍选中，用户显示名保持独立。内置符号用透明头像槽，上传图仍按圆形展示。工作区使用独立的软件/游戏分类符号目录，两处都关闭 `allowEmoji`。历史 emoji 配置仍兼容显示，不主动覆盖用户旧选择。

## 2. 数据与落盘

- `AppConfig.userAvatar`：`{ kind: 'emoji', value, displayName? }`、`{ kind: 'builtin', value: characterId, displayName? }` 或 `{ kind: 'image', displayName? }`。`displayName` 最长 32，空则悬浮回落「我」。内置 id 由 `getSubagentCharacter` 白名单校验，无效 id 回落缺省 emoji；配置不保存打包 URL 或图片副本，主进程保存/重启 hydrate 保留 id，渲染层将 id 映射到静态资源。
- 自定义图像素在 `userData/avatars/user.png`；`config.json` 的 image 项不内嵌 data URL。`config.get()` 会 hydrate 成 data URL 给渲染层。
- 从上传图改为内置符号或 emoji 会清除用户上传文件；切回上传仍走原文件持久化路径。`setUserAvatar` 的慢响应守卫和失败回滚同时适用于内置符号，避免陈旧保存结果覆盖新选择。
- **热更新兼容**：旧主进程不认识 `kind=builtin`，会把 `value=scout` 回写为 `kind=emoji`。归一层将这类白名单 id（含旧字符串形式）恢复为 builtin，适用于保存返回、旧配置加载与重启，避免符号闪一下变成 ID 文字；任意 URL 和未知 id 不走该恢复。2026-10-20 用户现场主进程启动时间为 15:45，早于本次类型扩展，新启动 Electron 用例不能独自覆盖这个版本差异。
- [渲染层头像状态](../../src/renderer/src/userAvatar.ts)先使用默认值，启动时由 `initUserAvatar` 读取配置。用户选择头像后，`setUserAvatar` 立即更新显示并调用 `config.update` 保存。
- 头像图片超出落盘上限或数据无效时，保存失败原因按当前语言提示，已有头像保持不变。
- 子代理 `SessionMeta.subagentCharacterId` 保存创建时角色。投递核从发送者生成 `sourceAgent={sessionId,name,characterId?}`，只允许内置角色 id，经 GUI 注入、排队、历史落盘/恢复、分叉和展示转换保留；旧汇报不随发送者改名/删除换脸。图片由 `src/renderer/src/subagentAvatars.ts` 静态导入，无任意 URL 或正文解析。

## 3. 接线

- `ChatSurfaceView` 从 workspaces / sessions / runtimes 拼 `ChatAvatarContext`，传入 `ChatTranscript`。
- `ChatMessageView` 自己订用户头像模块态（设置一改，已挂载气泡立刻换脸），不经 props 打穿；`hasChatMessageAvatar` 判断显示条件，仅用户使用 `is-right-aligned`，其他带头像来源使用 `is-left-aligned`，`is-avatarless` 去掉 AI 头像轨和间距。
- `ChatMessageView` 将 agent 消息的身份快照解析成角色图片与名字，再交给既有头像 resolver；24 个角色及选择规则以 `shared/subagentCharacters.ts` 为单一目录。调度/宿主优先级与用户即时设置不变。
- 外观页与新建/编辑工作区共用 `AvatarPicker`，两处均为 `allowEmoji=false`。用户头像选 24 个职业符号，工作区选 [36 个软件/游戏分类图标](workspace-icons.md)，各自保留上传；通过 `imagePresets` / `selectedImagePreset` / `onPickImagePreset` 接线。用户图案以 `ChatAvatarContext.userBuiltinAvatarUrl`、工作区图案以 `workspaceBuiltinAvatarUrl` 交给 resolver 生成透明 symbol 头像，避免内置 ID 显示成文字。用户上传仍走 `cropScaleAvatarFile` + `setUserAvatar`。
- 用户气泡与调度回复镜像对齐，正文列在头像对侧留白 4%。头像样式由 `ChatMessageAvatar` 统一绘制，身份图案分别由用户设置和工作区提供。插话分段和贴底按用户回合计算，历史停靠点按 `isHumanUserMessage` 判断。
- `resolveAvatarFace` 将宿主身份解析为 `icon` 类型的 `host`。`ChatMessageAvatar` 用 [IconHost](../../src/renderer/src/components/icons.tsx) 绘制，头像容器提供 `role="img"` 和翻译后的 `aria-label`，内部 SVG 对辅助技术隐藏。来信抬头已有寄件人文字，`ReadMailCards` 将该处头像标为装饰，避免重复朗读。省略位不挂载图标或名称。
- 调度回复用 `.is-scheduler-reply` 标记，保留完整 Markdown 标题排版。调度注入与跨会话汇报共用 `--font-body`，h1–h6 继承正文字号与行高。跨会话汇报的标题还继承正文的字重，兼容旧记录被 Setext 误解析为标题的情况。
- 用户本人消息（`.chat-msg.user`）和调度回复使用 `--surface-canvas`、`--radius-chat-card` 和 `--border-subtle`。Markdown 链接和围栏代码使用统一的主题与窄列换行规则。

## 4. 回归

- `test/chat-avatar.mjs`：发送者 / 省略 / 归一 / face / 悬浮名 / 调度注入 vs host
- `test/chat-message-source.mjs`：历史来源判定与用户/宿主消息构造
- `test/subagent-characters.mjs`、`test/subagent-role-delegation.mjs`、`test/sessions-message.mjs`、`test/gui-host-lifecycle.mjs`：内置资源、工具选角、创建名、主动/自动汇报与忙时排队/历史身份。
- `test/e2e/subagent-role-avatar.spec.ts`：真实 Electron 走受控模型派活、主动汇报、角色图片加载及历史落盘；组件测试另覆盖全部 24 角色的展示转换。
- `test/user-avatar-config.mjs`：缺省、emoji 落盘、image 文件、重启 hydrate、显示名往返、全部 24 个内置 id 保存/重启、非法 id 拒绝以及上传/内置/emoji 切换
- `test/unit/chat-message-avatar.spec.tsx`：调度回复头像随工作区图标变化，连续回复省略头像，调度回复与注入分别分组。覆盖 Worker 普通回复和用户头像布局，宿主图标点击、悬浮名字、无障碍名称、时间、设置修改与省略位。
- `test/unit/user-avatar-settings.spec.tsx`：24 个符号逐个点选、保存 id、设置预览和消息头像即时更新、旧主进程回写 emoji:scout 的恢复、用户设置无 emoji 控件、显示名/失败回滚、上传和通用选择器旧调用兼容
- `test/e2e/workspace-icons.spec.ts` 在同一个隔离应用内验证工作区图标和个人内置符号。覆盖旧 `emoji:scout` 配置恢复、真实设置入口点选保存，以及重启后的选择与图像加载。

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D06.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：会话流身份视觉：用户输入使用右侧头像与气泡，调度注入/宿主通知/跨会话 agent 汇报使用左侧头像与气泡，普通 AI 回复零头像释放正文宽度；24 个内置职业符号+上传图，外观设置点选即时生效并更新已挂载消息。
- 为什么这样设计：2026-10-20 v3 按用户明确要求收敛（移除 emoji 网格/自定义输入/采用按钮）；头像材质统一 resolver 中性配对不随项目色染底；连续同来源省略脸不省位、跨会话 agent 逐条头像防多代理混淆且身份快照落盘（不随改名/删除换脸）；旧主进程把 builtin 回写成 emoji 的归一层恢复（热更新兼容已实测）。
- 当时的范围：通用 Worker 回复用完整正文列；用户头像与工作区图标使用独立目录；历史 emoji 兼容显示。展示层保留消息来源及停靠点语义。
- 歧义点：无真决策（v3 即用户返修定稿，边界即用户裁决）。
