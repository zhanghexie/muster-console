# 集序官网

官网是静态站点。中文首页在根目录，英文首页在 `en/`。两个版本都包含功能演示和自托管指南。主片由访客点播。每段功能短片进入视口就静音循环，离开时暂停，同屏短片可一起播放。短片封面由视频的 `poster` 提供，画面下方不另设操作栏。打开减少动态效果、浏览器报告节省流量或阻止自动播放时，可用原生控件手动播放。交互和资源约定见[官网实现说明](../../docs/features/product-website.md)。

## 本地预览

在装好仓库根依赖的环境中，从仓库根目录运行以下命令。已用 Node.js 24 验证，构建脚本直接导入共享的 TypeScript 产品名称。

```sh
node apps/website/build.mjs
node apps/website/check.mjs
node node_modules/vite/bin/vite.js preview apps/website --host 127.0.0.1 --port 4175 --strictPort
```

打开[中文首页](http://127.0.0.1:4175/)或[英文首页](http://127.0.0.1:4175/en/)。也可以直接打开构建后的 `apps/website/dist/index.html`。下载、GitHub 和外部文档链接需要联网。静态托管只需上传全新构建生成的 `dist/` 内容，保留子目录结构。

## 更新与验证

- [build.mjs](build.mjs) 管理两种语言的页面布局，[features.mjs](features.mjs) 组织功能章节，[art.mjs](art.mjs) 绘制首屏轨道与工作流示意图，[style.css](style.css) 控制视觉样式。[player.js](player.js) 启用页内播放和章节定位，不支持时仍可打开带时间标记的 MP4。[tour.js](tour.js) 让六组演示的文字和画面一起切换，按滚动位置更新章节过渡，切换语言时保留当前场景。
- 自托管说明从[中文版](../mobile-signaling/SELF-HOSTING.zh-CN.md)与[英文版](../mobile-signaling/SELF-HOSTING.md)生成。TURN 配置复用[区域部署说明](../mobile-signaling/REGIONAL.md)的中文原文。修改后重新构建，运行 `check.mjs` 核对本地文件、跨页锚点、两份 README 中的媒体引用与官网正文边界。
- [演出表](example/index.html) 是拍摄用项目，供影片和 README 演示使用，不随官网发布。首尾相接的两场没有重叠，第一场和第二场重叠 15 分钟。预览交互、播放器和回退行为由 `node node_modules/vitest/vitest.mjs run test/unit/website.spec.tsx --maxWorkers 1` 检查。
- [桌面录屏与手机截图](../../docs/plans/product-launch-media.md)使用虚构项目和预设回复。首页与 README 共用[原图](../../docs/media/readme/)，示例项目预览和中英文短片在 [media/](media/)。更换素材后核对手机窄屏、视频播放、图片原尺寸、界面语言和公开信息。

在已安装 Playwright Chromium 的环境中，构建后执行 `node apps/website/check-browser.mjs`。脚本在临时端口验证中英文首页、十档宽度、动画和减少动态效果、滚动播放、切换场景暂停、语言切换和禁用 JavaScript 的回退。

## 更新双语影片

V11 使用同一份[时间线](film/timeline.mjs)驱动 32 段画面、中英文字幕、声音提示和章节位置。官网读取章节起点与总时长，构建站点无需原始帧或配乐工具。成片及字幕位于 [media/zh](media/zh/) 和 [media/en](media/en/)，每种语言另有十三段页内操作视频。专家朋友、收藏首页和 Agent 操作网页分别从 `friends`、`browser`、`agent-browser` 原帧导出，对应 `expert`、`browser-home`、`agent-browser` 三组 MP4、GIF 与静帧。主片中 Agent 操作网页沿用 `result` 镜头编号。

以后增加功能或替换画面，使用项目技能 [`$muster-promo`](../../.agents/skills/muster-promo/SKILL.md)。[拍摄手册](../../.agents/skills/muster-promo/references/recording.md) 说明录制环境、场景与模拟器配置，[同步手册](../../.agents/skills/muster-promo/references/publishing.md) 说明如何改两种语言的文案、复剪、导出和验收。完整复剪需要原帧归档。以下命令展示从已有原帧重做全量素材的方法，`BACKUP` 指向原帧归档，`refresh` 为未使用过的任务名。

```sh
P=.agents/skills/muster-promo/scripts/promo.mjs
node "$P" init refresh "$BACKUP"
node "$P" build refresh all
node "$P" sync refresh
```

预览 `.tmp/muster-promo/refresh/source/` 中的两种语言。确认后用 `node "$P" sync refresh --apply` 同步媒体，再运行 `node "$P" check`。底层的 [原帧映射](film/assets.mjs) 同时提供给[渲染脚本](film/render.mjs)、[导出脚本](film/export.mjs)和技能，单独修改宣传文案仍需编辑各处源文件。

## macOS 录屏检查

音乐节演示使用 macOS 非全屏窗口和有色背景。[拍摄流程](../../docs/features/session-replay.md#macos-宣传录屏)说明如何保留原生按钮与毛玻璃。录制看板前用自由视图的「自动布局」排好卡片，再回到状态视图开始录。构建时自动检查两种语言的桌面静帧、动图首帧和交接画布的分组间距。更新录屏后，再运行以下命令检查动图中段和剪辑后的视频。

```sh
node test/website-capture.mjs
node apps/website/check.mjs --video
```

第二条命令需要在 PATH 中能找到 FFmpeg 和 ffprobe。它会检查静态站点本地链接、章节时间、两支 168 秒主片的分辨率、总帧数和音轨长度，并从每支影片的桌面段各抽取 33 帧，检查标题栏、窗口按钮和四角，还会核对全部功能短片的首帧四角，并将片中选中答复的手机画面与 Android 原始截图对比，检查时机与暗部亮度。更换拍摄平台、窗口尺寸或剪辑构图时，同步核对 [window.mjs](film/window.mjs) 中的原生圆角和 [capture-check.mjs](capture-check.mjs) 的取样位置、时间点与预期。还要人工核对左栏、镜头衔接和画面中的隐私信息。

## 海外部署

[中文站](https://muster-console.1479406235.workers.dev/)和[英文站](https://muster-console.1479406235.workers.dev/en/)共用 Cloudflare Workers 静态资源项目 `muster-console`。它没有信令脚本、存储绑定或国内域名路由。从仓库根目录使用 Node 24、FFmpeg（含 libx264）和已登录目标账号的 Wrangler 4。

```sh
node apps/website/build.mjs
node apps/website/web-video.mjs
node apps/website/check.mjs --video
npx wrangler@4.170.0 deploy --config apps/website/wrangler.jsonc
```

第二步只转换构建目录中超出 25 MiB 的主片，保留原片和字幕。重新构建会恢复原片，发布前要再执行转换和验证。手动部署后核对首页、英文版、自托管页、影片和分享图。需要回退时从该项目的部署历史选择上一个可用版本。

[Website 工作流](../../.github/workflows/website.yml)在官网相关改动合入 main 时构建、验收并保留七天的构建产物。仓库 Actions 变量 `CLOUDFLARE_ACCOUNT_ID` 与密钥 `CLOUDFLARE_API_TOKEN` 同时存在时才部署。令牌只授予目标账号所需的 Workers Scripts 编辑权限，勿把本机登录信息写入仓库。缺少凭据时会明确提示仅构建。添加凭据后可在 main 手动运行工作流。

可用 `SITE_URL` 指定正式 HTTPS 站点根地址。同步核对 README 和 GitHub 仓库主页。需要独立访问统计时可把 Cloudflare Web Analytics 的公开站点标识放入变量 `CF_WEB_ANALYTICS_TOKEN`，未设置时不加载统计脚本。分享卡由 `node apps/website/share.mjs` 生成，依赖同宣传片渲染。GitHub 仓库的 Social preview 单独使用英文卡。
