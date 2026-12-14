# 真实组件截图与真 app 验证

## 选择入口

在仓库根目录设置 `S=.agents/skills/ui-verification/scripts`。PowerShell 用 `$S = '.agents/skills/ui-verification/scripts'`。根据改动文件名找预设和相关测试。匹配只提供线索，未命中和跨组件行为需手动核实。

```sh
node "$S/scenarios.mjs" src/renderer/src/components/CustomSelect.tsx
node "$S/capture-component.mjs" --preset picker --themes light,dark --widths 780,390
node "$S/capture-component.mjs" --preset editor --themes dark --widths 390 --locale en --zoom 1.1 --strict
```

| --preset | 主要动作 |
|---|---|
| composer（默认） | 输入、列表续写与退出、发送原文与消息排版 |
| editor | 首键、撤销重做、指针拖选、中英文长行与换行 |
| picker | 生产 CustomSelect、真实顶层、禁用项、焦点、快速反转及减少动态效果 |
| overlay / focus | 菜单子层、键盘和提示框 / 导航树焦点环和强制颜色 |
| motion / activity | 中间帧、反转、分段选择 / 活动指示器与完成态卸载 |
| markdown / tasks | 代码块和复制 / 后台任务、终端和输入区 |

默认各组独立上下文。按风险覆盖典型与极限状态，不把所有维度相乘。--widths 是视口，--height 默认 900，--container 单独指定 #root 的 CSS 宽度。--scale 指设备像素比，--zoom 是根 CSS zoom，两者范围 0.5–3，都不能替代 OS 缩放真机验收。--locale zh-CN 或 en 设置浏览器语言和夹具初始缓存；依赖中文名称的场景换语言需适配断言。--motion reduce 模拟系统偏好，部分动效专项会在动作中主动切换偏好。--show-scrollbars 保留滚动条。

## 自定义生产组件

```sh
node "$S/capture-component.mjs" --fixture .tmp/example/fixture.tsx --scenario .tmp/example/scenario.mjs --target .panel --styles base,float,dialogs --out .tmp/ui-captures/example
```

- 从 assets/composer-fixture.tsx 和 fixture-api.ts 起步。夹具挂载到 #root，@workbench 指仓库根，最先导入模拟 API，再导入实际组件。通过 query 的 theme 调用生产 applyTheme 和 builtinTheme。传入场景的 API 见[断言接口](checks.md)。
- 脚本用 esbuild、回环端口和 Playwright Chromium。挂载前按 src/renderer/src/styles.css 加载全部入口样式。显式传 --styles 时仅加载指定文件并按入口排序。TooltipHost 记得 dialogs，不能漏掉父容器、浮层和键盘样式。局部选择不能证明整套 CSS 兼容。启动与默认 OPPO 字体预取各可重试一次。缺浏览器时用 `npx playwright install --only-shell chromium`，Linux 另检查系统依赖。--chrome 或 CHROME_EXECUTABLE 可显式指定。
- 想只生成图片时加 --capture-only。正常模式没调用 capture 会自动截 current，但仍需行为断言。场景失败保留已拍的图片和可取得的失败截图。未知模拟 API 默认失败，先补正确返回值和调用断言，必要时用 --allow-api 跟逗号分隔的已核实无关读取名。页面及清理错误非零，--strict 另把未声明的布局风险和失败请求升为失败。不要以允许列表跳过关键写入。
- --font 默认 OPPO Sans。明确接受字体回退时用 --allow-fallback-font，不能据此验收字体或做正式对比。核对控制台、请求和 mock 证据。产物位于仓库 .tmp/ 下，如果指定目录已非空会创建子目录，使用控制台实际路径。详见[对比与复核](review.md)。

## 完整应用 / Electron

先读 `docs/features/ui-capture.md`。本仓 `npm run capture:ui` 会启动**真实 userData 的非沙盒实例**并遍历主要页面，导航可持久化布局/页签；它不是隔离组件测试，也不是每个 UI 修改的必跑项。只在明确授权使用真实数据且不触及受限内容时考虑，优先隔离验证。

需要主进程链路时，复用 `test/e2e/fixtures/electron.ts` 的 dev-sandbox 隔离，并执行本次 spec：

```powershell
npm run build
npx playwright test test/e2e/composer-send-actions.spec.ts
```

只用新构建验证新的源码；不能拿安装版旧产物的图验收当前补丁。未启用独立模式的沙盒夹具共享 `.dev-sandbox` 且会重置数据，因此不要和其他 Electron E2E 并行跑；先确认该沙盒没有被别人占用。

已经有合适的真 app/CDP 实例时可以聚焦目标状态截图，避免为了一个控件重跑全页面。附加后不关闭自己没有启动的应用，不改真实会话/任务来造数据，除非任务已有授权。只有性能/掉帧任务才另读项目 `perf-trace` 技能。

## 视觉检查：数字与图结合

- **字体**：中文、英文、数字、placeholder、辅助文本；OPPO Sans 只用 400/500，600 会匹配到 700。实际字体以当前设置为准，不擅自换成 MiSans。
- **对比**：将透明色与祖先底色合成后再计算对比，检查选中与闲置项并排的效果；CSS token 自身的值不等于最终像素。
- **边距**：比较实际框边与可见内容边；margin/padding/滚动条/缩放可能共同作用。统一 token 后仍需看展开、折叠、悬浮等本次相关状态。
- **拖动重影**：固定背景快照与活内容重排容易形成两套字；需要像素/真实截图对照，静态 DOM 或 z-index 断言不够。
- **长文与窄屏**：长名称、列表换行、消息/文件正文、按钮可达性；弹层不能被输入条或祖先 overflow 遮掉。
- **指针与焦点**：稳定态对照截图将鼠标移到不触发 UI 的空白处；hover/速览状态保留指针。记录焦点，因为它会改变描边/选区/工具提示。
- 仅有故障后的图无法评估回归幅度时，补同尺寸/主题/内容的前后对照；不同窗口与字体造成的差异不要归因到本次代码。

如果截图工具因权限/访问策略拒绝某页面，说明限制；不能换工具重开被拒页面或把同一页面另行托管来绕过。只可在允许的范围内用独立生产组件夹具，并说明覆盖边界。
