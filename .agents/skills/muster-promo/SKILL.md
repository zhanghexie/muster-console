---
name: muster-promo
description: 为集序 Muster Console 录制或补拍真实产品演示，剪辑中英文宣传片，按功能同步双语官网、README、GIF、截图和字幕。适用于新增功能后的宣传素材更新、单镜头重拍、全片复剪或宣传资料一致性检查。普通功能开发、应用发版和单独的技术文档修订无需触发。
---

# 集序宣传素材同步

在仓库根目录工作。以用户本次指定的范围为准。只讨论文案时先发对照表。用户已决定方案或要求直接更新时，执行到本地验收。不要把小范围补拍扩成全片重录。

## 先确定要同步的内容

1. 查看 `git status --short` 和用户给出的功能或变更范围。先查 [能力地图](../../../docs/README.md) 与对应功能文档，再核对界面和代码。区分现有能力、演示数据、实验选项和平台限制。保留其他会话的工作。
2. 对照 [双语时间线](../../../apps/website/film/timeline.mjs)、[素材映射](../../../apps/website/film/assets.mjs)、[官网章节](../../../apps/website/features.mjs)、[中文 README](../../../README.zh-CN.md) 与 [English README](../../../README.md)。列出每项功能的用户收益、可见操作和结果、拍摄组、素材名及三个位置的改动。需要用户核对时再把表发到对话。
3. 产品定位是多 Agent 协作与调度平台，也展示编程工作台的具体体验。官网与 README 讲通用功能，片中大标题点明功能，下方字幕推进同一实例。已有音乐节故事可延续。拍摄用的项目和会话数量只描述当下画面。英文界面用英文操作内容，逐条润色英文标题和字幕。
4. 同步的是意思和证据。分别**编辑文案与版位**，再用脚本同步媒体。官网优先让用户随滚动看到操作结果。README 选能独立看懂的 GIF，有阅读密度的界面附原图。保留真实界面和产品动效。

## 选择执行路径

- **仅改文字**。直接改相应中英文源文件。若动到片内标题、字幕、顺序或时长，执行下方的 `build JOB film`，无需重新录屏。
- **界面变动或增加功能**。按 [拍摄手册](references/recording.md) 补拍受影响组。新增镜头、版位和素材按 [同步手册](references/publishing.md) 接入。不要复用已经过时的界面。
- **只验收**。直接执行 `check`，不要覆盖原片。
- **复剪与同步**。下例用已备份的原帧替换浏览器两段。换成实际任务名、备份位置和导出名。拍摄组名与导出名可用 `list` 查询。

```sh
P=.agents/skills/muster-promo/scripts/promo.mjs
node "$P" list
node "$P" init browser-update "$BACKUP"
node "$P" shoot browser-update web
node "$P" build browser-update film browser-home agent-browser
node "$P" sync browser-update
```

脚本在 `.tmp/muster-promo/任务名/` 隔离拍摄、原帧与待发布文件。先核对画面、语言及上一步差异。确认没有无关改动后在同一任务执行 `node "$P" sync browser-update --apply` 和 `node "$P" check`。每次构建包含两种语言。一次列齐需要发布的导出名，只有最后一次成功构建可同步。检查失败就定位并修复缺项，不能用旧片填空。

## 交付

- 给出双语入口、改动镜头的时间点和真实验收范围。说明预设回复、模拟器或未实测的平台。若要求预览，按 [官网说明](../../../apps/website/README.md) 启动本地服务并核对实际返回内容。
- 画面有更新时按同步手册保留可复剪的原帧，明确归档位置。保持原始大文件、演示实例、个人目录和签名信息在 Git 之外。发布网站、推送仓库和清理旧备份各自按用户授权执行。
