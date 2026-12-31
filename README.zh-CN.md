# 集序

**集序是一个开源的多 Agent 协作与调度平台，支持 Windows、macOS 和 Linux。**

每个工作区都有自己的调度。让 Codex 写功能，Claude Code 做测试，同时推进多个项目。并排查看各工作区的对话，从全局看板找到需要你决定的事，离开电脑后也可以用手机答复。

[官网](https://muster-console.1479406235.workers.dev/) · [下载桌面版与 Android 安装包](https://github.com/zhanghexie/muster-console/releases) · [快速上手](#快速上手) · [手机配对](#muster-手机-app) · [English](README.md)

https://github.com/user-attachments/assets/96150582-1bd8-4855-b715-859cefa1ff4c

![多个工作区同时回复，随后切换到台前调度，点选左侧缩略图把项目带到中央。](docs/media/readme/zh/workspaces.gif)

[观看完整演示 · 2 分 48 秒](https://muster-console.1479406235.workers.dev/#film) · [1080p 原片](apps/website/media/zh/demo.mp4) · [中文字幕](apps/website/media/zh/demo.vtt) · [并排原图](docs/media/readme/zh/workspaces.png) · [音乐节演出表示例](apps/website/example/index.html) · [音频署名](docs/media/readme/audio-credits.md)

*录像使用演示项目、预设回复和本地 CLI 测试程序。工作流展示示例配置，手机画面录自 Android 模拟器。*

## 多个工作区同时推进

点击侧栏的工作区名会切换项目。只想问进度，点那一行的对话按钮就能单独找调度。按 **Ctrl + Shift + O** 展开所有工作区的对话。每一列都有独立的输入框和草稿。

| 工作区 | 你在这一列追问 | 调度在跟进什么 |
| --- | --- | --- |
| 音乐节排期 | 哪个用例还没通过？ | 确认首尾相接的演出是否被误判为冲突 |
| 场地导览 | 能标出无障碍入口吗？ | 把步行路线改到东门，同步离线地图 |
| 票务服务 | 重复扫码会扣两次名额吗？ | 验证两台设备同时检票时只记录一次入场 |

**台前调度**适合仔细读其中一个项目。点右下角的布局按钮，让当前对话占据中央，其余工作区缩成实时预览。点击缩略图换焦，切回并排模式时仍能接着刚才的草稿写。这个动作不会切换底下工作台的活动项目。

[切换工作区、打开调度并派发两项任务](docs/media/readme/zh/switch-project.gif) · [台前调度原图](docs/media/readme/zh/stage.png) · [派发后的会话列表](docs/media/readme/zh/delegate.png) · [并排对话](docs/features/scheduler-panel-entry.md) · [布局和快捷键](docs/features/scheduler-stage-manager.md)

## 把一个需求交给多个 Agent

每个工作区都有自己的调度 Agent。以音乐节的演出表为例，你可以把目标和分工写在一起。

> 给音乐节的演出表加一个收藏按钮。请 Codex 做交互，Claude Code 写时间冲突测试。两场演出首尾相接的情况也要测。

**派发或手动启动。** 调度可以拆解目标、创建工作会话，按任务难度挑选候选引擎。你也可以手动新建任务，在本机可用的引擎中选择一个，指定工作目录，按需创建独立工作树。[查看引擎设置](docs/media/readme/zh/harness.jpg)

**同一项目内分屏。** 把会话拖向窗口上沿，选两格或三格布局。左边放冲突测试，右边放收藏交互。要细看其中一格，先展开它，读完再恢复原布局。[分屏操作](docs/features/center-split.md)

**会话间寄信。** 上一场 16:00 结束，下一场 16:00 开始，测试却报了冲突。Claude Code 可以把失败用例和文件位置直接寄给 Codex。分屏里，一边的信纸折起、装入信封，另一边的信封展开。收发双方都能在原对话里回看信件，寄件的 Agent 还可以查到对方何时读过。[会话邮箱](docs/features/session-mailbox.md)

![测试会话寄出失败用例。信件展开后，双方的对话里都能看到正文。](docs/media/readme/zh/festival-mail.gif)

**换引擎继续。** 你还可以在调度对话里更换引擎。新引擎会收到近期对话摘录，需要更多细节时可以回查历史。切换会让原引擎的上下文缓存失效。[调度如何接续对话](docs/features/scheduler-session-storage.md)

## 一张看板，找到需要你答复的任务

按 **Ctrl + Shift + G** 打开全局看板，按状态查看各工作区的会话。点「需要你」里的卡片，就能在原会话里答复。

![从状态分列切换到按工作区分组的自由画布。](docs/media/readme/zh/board.gif)

- **代办和筛选**。还没开始的需求可以先存为代办。看板可以按工作区或面板筛选。要查看工作流里的任务，展开侧栏中对应的工作流，选择一次运行。
- **画布交接**。点「自动布局」按工作区整理卡片和连线。从会话边缘的圆点拖出一条线到空白处，选择分叉、交接或添加思路便签。接手者可以回查原会话。

[看一次画布交接](docs/media/readme/zh/canvas-handoff.gif) · [全局看板](docs/features/global-board.md) · [从连线创建会话](docs/features/free-canvas-create.md)

## 把发布检查做成工作流

在调度对话中输入 `/workflow-new`，描述每次发布都要做的事。

> 先整理演出表。同时测试收藏冲突和检查手机窄屏布局。等两项都完成，汇总失败项和截图，交给我确认是否发布。

![切换顺序、并行和带审批的工作流，查看冲突测试的配置和运行结果。](docs/media/readme/zh/workflow.gif)

1. **定义**。工作流出现在左栏「工作会话」上方。支持单 Agent、顺序、并行、团队、条件图和动态图六种结构。
2. **配置**。在图下方设置名称、定时规则和默认参数。选中节点，在侧边浮卡里调整职责、任务提示词、Worker 路由和隔离工作树。
3. **追踪**。从侧栏打开一次运行，上面看执行图，下面看执行记录。点节点可以查看结果，回到对应的 Worker 会话。看一条分支卡在哪里、另一条交付了什么。

[工作流全图](docs/media/readme/zh/workflow.png) · [节点配置](docs/media/readme/zh/workflow-settings.png) · [工作流说明](docs/features/workflow-graphs.md)

## 专家朋友，分担调度的长期工作

把专家朋友当作项目里的专属 AI Bot。给它一项长期职责，例如「每次更新演出表，都检查收藏体验」。主调度负责整体进度，专家在自己的会话里跟进细节。

1. **接下委托。** 你可以直接找专家对话，也可以让主调度写信交办，随时补充要求。
2. **安排执行。** 专家可以派自己的 Worker 做回归测试，也能设置定时任务，比如每周五整理本周的测试结果。工作台运行时按计划触发。
3. **核验并回信。** Worker 把结果交给专家。专家逐项核对，向主调度汇报结论和需要协调的问题。

![交互设计专家收到调度委托，安排 Worker 核对收藏体验，收到三组测试结果后回信。](docs/media/readme/zh/expert.gif)

[查看专家回信原图](docs/media/readme/zh/expert.png) · [专家朋友](docs/features/expert-friends.md) · [定时任务](docs/features/prompt-tasks.md)

## 项目记忆

今天定下「两场都能收藏」。下周换个会话做日程导出时，新 Agent 怎么知道两场都要保留？你可以在做决定时顺手留下一条项目约定。

> 请记住，时间重叠的演出可以同时收藏，只提示重叠时长。首尾相接不算冲突。

Agent 可以把项目约定交给记忆系统整理。在同一工作区内，支持记忆工具的不同 Harness 可以按需检索已保存的规则。比如在图形会话里记下收藏规则，再到 CLI 会话查回约定，继续做日程导出。你也可以打开**记忆中心**核对。

- 在「长期知识」里搜索「冲突」，查看这条规则的来源。需求改变后，直接修订或停用它，也可以恢复历史版本。
- 在「任务历史」里找当时的会话，在「整理记录」里查看一条经验如何被处理。任务记录和长期约定分开保存。

![左侧是日程导出方案，右侧在记忆中心搜索「冲突」，查到保留两场收藏和计算重叠时长的规则。](docs/media/readme/zh/festival-memory.png)

[记忆中心](docs/features/memory-panel.md) · [记忆如何整理和召回](docs/features/memory-system.md)

## 从对话读到代码，再回到刚才那一行

**横向虚拟屏。** 点一下旁边的浏览器，试试同时收藏两场演出。点回会话，刚才那条测试结果仍在原处。两页各自保持宽度，段落不用重新换行。也可以在设置里改成悬停切换。

![从音乐节预览切到分屏对话，再回到演出表，两场收藏和重叠提示都保留在原处。](docs/media/readme/zh/festival-screen.gif)

- **逐行审阅。** 在差异上点一行写批注，文件路径、行号和原文会随意见一起发给 Agent。并行任务可以各用独立的 Git 工作树。审阅后可从看板验收并合入，或授权 GitHub 后从「Git → PR」发起拉取请求。
- **恢复布局。** 临时展开一格，退出后恢复分屏。想回到之前一起看的几段会话，可以从[面板历史](docs/features/panel-history.md)找回组合。

### 终端和文件

在终端点「识屏」打开输出中的文件路径或网址，在 CLI 统一输入框里粘贴多行要求、预览截图，再把图文一起发给 Agent。对照需求时，把 Markdown、PDF 或设计图放到对话旁。[看终端识屏与图文发送](apps/website/media/zh/terminal.mp4)

### 等 Agent 回复时，也能继续工作

把文字或图片放进「留待确认」队列，拖动排序，取回一条继续编辑。对话很长时，右键点自己的消息，按提问浏览历史，给关键决定加书签。需要你稍后处理的事，可以放进会话的「我的提醒」。

Agent 也能在回答里生成交互式 UI。先在表格里筛出失败项，再到时间轴上切换两组数据，看看哪一组真正重叠。回复里的 Mermaid 图表可以放大、拖动。[看输入队列、表格和会话历史](docs/media/readme/zh/little-things.gif)

![在交互式报告中筛出首尾相接的演出被误判为冲突的用例。](docs/media/readme/zh/details.jpg)

## 内置浏览器

### 像浏览文件一样，浏览你的收藏

每个项目都有自己的收藏首页。像在 ranger 里浏览文件一样，左栏看上一级，中栏选目录，右栏预览内容。用方向键或 `hjkl` 进出目录，按 `Enter` 打开网页。按 `/` 搜索，`Space` 多选，`e` 整理。还可以选多个搜索引擎，一次查找。

![用键盘在音乐节资料、排期和导览目录间移动，预览收藏并打开演出表。](docs/media/readme/zh/browser-home.gif)

### 你在写代码，AI 在操作网页

> 试着收藏前两场，确认冲突提示是否正确。

Agent 读取页面，点亮两颗星，再核对提示里的 15 分钟是否与排期一致。你可以随时查看页面或接手操作。Agent 还能在后台查文档、填表单、截图反馈。多个 Agent 可以并行操作不同页面，各自打开的标签跟随会话。

![Agent 在内置浏览器中收藏两场演出，读取重叠提示，并在会话里给出验收结果。](docs/media/readme/zh/agent-browser.gif)

[收藏首页原图](docs/media/readme/zh/browser-home.png) · [网页验收原图](docs/media/readme/zh/agent-browser.png) · [内置浏览器](docs/features/builtin-browser.md)

## 通过 SSH 继续另一台电脑上的工作

远端电脑需要运行集序，开启网页访问和 SSH 自动发现。用运行集序的同一系统账号登录，SSH 服务需允许 SFTP 和本地端口转发。两台电脑之间只需能连通 SSH 端口。

1. 在本机桌面端点击「工作区」旁的 **＋**，在「新建工作区」窗口左下角选择 **打开远程工作区**。填写 SSH 主机、端口和用户名，选择密码、私钥文件或 SSH Agent。
2. 点击「查找工作区」。首次连接时，通过可信渠道核对 SSH 主机指纹。
3. 按名称和路径选择已打开的工作区，在独立窗口继续已有会话和任务。切换工作区也会改变远端桌面当前显示的工作区。

文件和命令由远端处理。关闭连接不会停止远端任务。在「设置 → 设备与连接 → 这台电脑」管理自动发现。旧版远端仍可手动输入带凭据的网址。[连接管理、重连和排错](docs/features/ssh-workspaces.md)

## 让其他电脑分担本机任务

两台电脑都打开同一 Git 仓库，远端已有本机当前提交，并配置好要用的模型。在远端的「设置 → 设备与连接」为该项目开启 **允许接收任务**。在本机调度面板打开 **执行设备**，通过 SSH 添加或选择设备，开启 **分担本机任务** 并设置并发数。

第一个任务优先在本机运行。后续符合条件的隔离任务可以使用远端的模型账号执行，提交回到本机的任务分支，在本机看板验收。可在「这台电脑」调整本机并发上限。[派发条件和断线处理](docs/features/device-dispatch.md)

## Muster 手机 App

电脑继续跑任务。手机上的「最近对话」汇集多台电脑的会话，「全局看板」可以按设备、工作区和状态筛选。打开一项任务就能答复提问、处理审批、查看图片和图表。在支持的会话里，还能切换模型、添加照片和文件。

<p align="center">
  <a href="docs/media/readme/zh/mobile-recent.png"><img src="docs/media/readme/zh/mobile-recent.png" width="32%" alt="最近对话中已置顶音乐节排期"></a>
  <a href="docs/media/readme/zh/mobile-board.png"><img src="docs/media/readme/zh/mobile-board.png" width="32%" alt="全局看板上，Codex 等待答复，Claude Code 正在做冲突测试"></a>
  <a href="docs/media/readme/zh/mobile-answer.png"><img src="docs/media/readme/zh/mobile-answer.png" width="32%" alt="两场演出重叠 15 分钟，已选中「保留两场，提示重叠时长」"></a>
</p>

*在 Android 模拟器上使用演示数据拍摄。点击任一截图可查看原图。当前源码支持简体中文和英文，可在「最近对话 → 设置 → 语言」切换。*

1. 在电脑上打开「设置 → 远程访问 → Muster 手机 App」，生成配对码。
2. 在手机「工作区 → 添加设备」扫码，在电脑上确认授权。
3. 同一局域网可以直接配对。跨网连接时，桌面安装版默认使用官方信令协商连接，也可以部署自己的信令服务。

Android 安装包见 [GitHub Releases](https://github.com/zhanghexie/muster-console/releases)。iOS 从源码构建，真机安装需要签名。[手机构建说明](apps/mobile/README.md) · [自托管指南](apps/mobile-signaling/SELF-HOSTING.zh-CN.md) · [连接原理](docs/features/muster-mobile-app.md) · [用浏览器访问](docs/features/web-access.md)

## 在工作区里搭建工具

- **调度面板里的「我的应用」**。点右上角的手机图标，打开待办、提醒、Channel 和阅读。你可以绑定项目邮箱或飞书群聊，授权调度在指定对话里回复，或订阅 RSS 和 Atom。调度创建的待办，也能在面板里直接勾掉。[看待办同步](docs/media/readme/zh/shared-todo.gif)
- **自制应用**。请调度做一份设备借用登记，你可以在界面里登记归还，也能直接问「哪几台还在外借？」应用可共享给本机其他工作区安装，各自保存数据。[应用文档](docs/features/agent-apps.md)
- **技能与扩展**。把常用审阅步骤写成项目 Skill。从[扩展中心](docs/features/extension-center.md)安装扩展或加载本地扩展，按工作区启用。扩展可以增加面板、顶栏操作，或通过 MCP 接入工具。

![工作日报、魔方练习室、代码动画和媒体创作台。](docs/media/readme/zh/extensions.jpg)

## 快速上手

1. [下载安装包](https://github.com/zhanghexie/muster-console/releases)，按[首次设置](docs/features/first-run.md)检查工具，选择一个项目文件夹作为工作区。
2. 在「设置 → Harness 接入」检查本机已安装并登录的引擎。目录包括 Codex、Claude Code、Cursor、OpenCode、Gemini CLI、GitHub Copilot CLI、Kimi Code 和 Qwen Code 等。每项任务可以单独选择引擎和目录。
3. 按引导配置调度模型。使用内置 **Muster Core** 时，在「设置 → 模型与输入」连接模型服务商。第一条任务可以直接写「请让一个 Agent 检查项目的启动说明，另一个核对测试命令，汇总需要更新的地方。先不要改文件。」

### 从源码开始

安装 Git、npm 和 Node.js 24 LTS，然后运行以下命令。

```bash
git clone https://github.com/zhanghexie/muster-console.git
cd muster-console
npm ci
npm run dev
```

[功能文档](docs/README.md) · [Agent 接入说明](docs/features/gui-harness-integration.md) · [各平台打包说明](docs/features/packaging.md) · [贡献指南](CONTRIBUTING.md) · [安全问题反馈](SECURITY.md)

## 许可证

集序自有源码采用 [MIT 许可证](LICENSE)。第三方组件和素材按各自的许可证与署名声明使用和分发。
