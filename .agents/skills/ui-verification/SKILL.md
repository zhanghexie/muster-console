---
name: ui-verification
description: 验收 Muster Console 的界面改动、交互故障和视觉回归。按改动匹配定向测试，在真实 Chromium 组件或隔离 Electron 里复现，检查布局、字体、焦点与动画，生成和复核前后截图。
---

# UI 测试与视觉验收

先查 [能力地图](../../../docs/README.md) 和相关功能文档。测试分工见[测试体系](../../../docs/features/testing.md)，字体与视觉规范见 [design.md](../../../design.md)。开合与切换先读[动画系统](../../../docs/features/animation-system.md)，下拉与悬浮读[菜单约定](../../../docs/features/menus-and-tooltips.md)。

## 从用户的动作出发

1. 明确哪一步、什么状态、应该看到什么。例如输入列表后按 Shift+Enter，发送前检查新编号，发送后核对收到的原文。先保留失败证据和同条件基线。
2. 用本次涉及的文件名找现有入口。只选覆盖风险的组合。改交互补组件用例，修 bug 补能拦住旧行为的回归。分层与用例见[回归指南](references/regression.md)。
3. 使用生产组件、样式、实际按键与鼠标复现。按风险选择深浅主题、窄容器、长文本、英文、缩放、减少动态效果等。场景选择和参数见[采集指南](references/capture.md)。
4. 分开报告行为断言、几何与字体、截图复核和未覆盖范围。先看整图，再查局部。修复发现的问题后，用新目录重测。正式计时另用 [perf-trace](../perf-trace/SKILL.md)。

## 从仓库根目录运行

```sh
S=.agents/skills/ui-verification/scripts
node "$S/scenarios.mjs" src/renderer/src/components/AgentComposer.tsx
node "$S/capture-component.mjs" --preset editor --locale en --themes dark --widths 390 --strict
```

PowerShell 用 `$S = '.agents/skills/ui-verification/scripts'`。不带参数的 `scenarios.mjs` 列出预设。它只推荐，不执行。传 `--fixture` 和 `--scenario` 可换成自己的生产组件与动作。

| 任务 | 参考 |
|---|---|
| 输入、撤销、拖选、菜单、焦点、响应式、真实窗口 | [场景与隔离](references/capture.md) |
| 遮挡、换行、间距、设计 token、字体、动画中间帧 | [断言接口](references/checks.md) |
| 同条件前后对照、像素差异、逐图结论 | [对比与复核](references/review.md) |

## 证据边界

- 默认行为模式至少需要一个传入的 `assert` 或显式 `check`。只拍图用 `--capture-only`。意外隐藏、页面异常、未知 mock 或断言失败都要调查。不能删除失败轮、放宽预期或用静态仿制品换取通过。
- 打开需要验收的本地 PNG，按实际观察填写输出目录的 `review.json`，再运行 `node "$S/review-ui.mjs" <目录>`。待检或无法看图时如实列出。自动生成 PNG、零像素差异、脚本退出成功均不足以证明观感符合需求。
- 只运行可信夹具。原始证据保留在忽略的 `.tmp/`，不上传、不提交。禁止访问工作区私有存储。组件夹具使用模拟 IPC。真机输入法、窗口层级、主进程、webview 等需要相应的 Electron 或现场验证。真实数据实例不得擅自启动、改动、重启或关闭。
