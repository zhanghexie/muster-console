# Open Artifact 的作品编辑与会话协作

Open Artifact 原名 `baoyu-design`。它给已有 Agent 提供本地作品库和浏览器编辑器。Agent 生成一份作品后，人可以直接修改，在具体内容上留下批注，发回负责这份作品的会话，再从编辑器导出交付文件。生成使用接入的 Agent 及其模型。项目采用 Apache-2.0 许可。调研对应 2026-11-30 的 `main` 提交 `61027f9`。 [项目说明](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/README.zh-CN.md) · [源码快照](https://github.com/JimLiu/open-artifact/tree/61027f9ea917c422e8a42a7edbaa5db75408a7e0) · [许可证](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/LICENSE)

## 一份作品怎么交付

以产品发布幻灯片为例。Agent 调用 `Artifact.publish` 创建 `slides` 类型的作品，拿到作品 ID、文件夹和预览地址，再写入 `project/deck.json` 和逐页 HTML。用户通过本机预览地址打开编辑器，可以直接改标题，也能在第三页批注「把这张图换成按月趋势」。点击 **Send to agent** 后，宿主将请求交给作品所属会话。支持主动投递的宿主可以立即交给会话处理，其余通过工具结果或会话钩子在后续交互中取回。修改保留在同一份作品里，定稿可以导出 PDF、PPTX、HTML 或 PNG。 [Agent 工作流](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/agent-guide.md) · [Slides 类型清单](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/artifact-types/slides/artifact-type.json) · [各宿主投递方式](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/plugins/README.md)

## 九种内置作品

| 类型 | 用途 | 源文件或存储入口 | 常见交付形式 |
| --- | --- | --- | --- |
| Slides | 演示文稿、讲稿 | `project/deck.json` 和逐页 HTML | PDF、PPTX、HTML、PNG |
| Design | UI 设计、可点击原型 | `project/canvas.json` 和 HTML 画板 | PNG、JPEG、PDF、HTML |
| Design System | 品牌规范、设计 token、组件预览 | `project/design-system.json` | 供 Slides、Design、Data、Motion 引用 |
| Whiteboard | 便签、流程图、脑暴板 | `db/board/meta.json` 和元素记录 | PNG、GIF、MP4 |
| Sheets | 公式、数据表、图表 | `sheet/sheet.json` 和编辑日志 | XLSX、CSV |
| Data | 数据看板、交互报告 | `db/dash/meta.json` 和数据记录 | PDF、HTML、JSON |
| Docs | 分页签文档、建议修改 | `doc/doc.json` 和文档块 | Markdown、DOCX、PDF、HTML |
| Motion | 短片、动效 | `db/film/meta.json` 和场景记录 | MP4、GIF、HTML、ZIP |
| Page | 小工具、投票、交互解释页 | `index.html` 和同目录资源 | 可发布到自托管站点 |

作品源数据可保存在工作区的 `artifacts/` 或个人的 `~/OpenArtifact/`。幻灯片、设计和设计系统允许 Agent 直接写项目文件。白板、看板和动效通过 `ArtifactData` 更新 JSON 记录，表格和文档通过各自的编辑操作维护版本与编辑状态。`Page` 由 Agent 编写完整 HTML，按声明和用户授权使用数据库、模型或 MCP 工具。 [类型与存储说明](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/artifact-types.md) · [保存位置](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/settings.md) · [工具与页面能力](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/agent-guide.md)

## 运行方式与宿主接入

- **本地服务。** Node.js 守护进程管理作品库、类型服务、MCP、评论投递和统一浏览器外壳。`/a/<id>` 打开对应的编辑器。已有 Agent 可用插件接入，能执行命令的 Agent 也可以用 skill 加 CLI。本地编辑无需 Open Artifact 账号。 [守护进程入口](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/packages/daemon/src/index.ts) · [插件与 CLI](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/README.zh-CN.md)
- **会话绑定。** 深度接入使用 `@open-artifact/harness-kit` 或 stdio 桥。示例适配器在工具调用时带上会话身份，由守护进程将用户发起的反馈通过 `wake.deliver` 路由给作品所属会话。路由器在即时投递失败时保留消息，供会话重连或后续交互领取。示例适配器把作品所有者的请求作为用户输入，协作者的留言作为通知。 [SDK 接入说明](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/integrating.md) · [投递路由](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/packages/daemon/src/wake.ts) · [示例适配器](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/examples/harness-node/wakes.mjs)
- **聊天内展示。** 支持 MCP Apps 的宿主可以通过 `ShowArtifact` 展示作品。Codex 的卡片仅允许 HTTPS 页面，本地 HTTP 作品通过浏览器链接打开。宿主也能用 SDK 在原生视图内嵌浏览器外壳。上游 Electron 接入示例的验证范围是与 Node 示例共用的模块。 [Agent 展示指南](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/agent-guide.md) · [接入验证边界](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/integrating/limits.md)
- **独立桌面与团队站点。** 独立 Electron 应用用来打开本地作品库。2026-11-30 发布的 `desktop-v0.19.0` 安装资产为 macOS Apple Silicon 的 DMG 和 ZIP。Agent 插件另有 `v0.19.0` 插件包，常规插件运行时要求 Node.js 22.18+。团队还可部署 Node 服务或 Cloudflare 站点，发布需要多人访问的作品。 [桌面应用清单](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/apps/desktop/package.json) · [桌面发布](https://github.com/JimLiu/open-artifact/releases/tag/desktop-v0.19.0) · [插件发布](https://github.com/JimLiu/open-artifact/releases/tag/v0.19.0) · [部署说明](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/hosting.md)

## 与 Muster Console 的交集

Muster 的文件预览和内置浏览器能打开本地文件与网页，会话邮箱负责将持久消息投递给指定会话。Open Artifact 在这些环节之间以作品 ID 串起源文件、类型编辑器、定位批注和导出。宿主接入的交点是作品的呈现位置，以及作品 ID 与工作区、会话身份之间的关联。 [文件预览](../features/file-preview.md) · [内置浏览器](../features/builtin-browser.md) · [会话邮箱](../features/session-mailbox.md) · [宿主接入说明](https://github.com/JimLiu/open-artifact/blob/61027f9ea917c422e8a42a7edbaa5db75408a7e0/docs/integrating.md)

官网开放九种作品的在线编辑演示，Agent 修改由演示回放模拟。 [官网演示](https://openartifact.net/)
