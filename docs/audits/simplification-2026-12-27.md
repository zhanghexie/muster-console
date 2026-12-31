# 代码与文档精简评估

2026-12-27 · 基线 `a9d7bedd` · 桌面端源码、开发脚本、测试和文档。前三项已实施，验证使用独立的演示仓与测试数据。

## 1. 统一开发沙箱的 Git 初始化

旧版[重置脚本](../../scripts/reset-dev-sandbox.mjs)无快照时自行建仓。它把 Git 失败转为空字符串，继续配置、暂存、提交和切换分支。若子仓初始化失败，Git 可能向上找到当前项目。[`test:ui`](../../test/ui-sandbox.mjs) 和[默认 E2E 夹具](../../test/e2e/fixtures/electron.ts) 都会调用它。

[脚本回归](../../test/dev-sandbox.mjs)在临时父仓预先暂存一个文件，仅模拟子仓的 `git init` 失败，其余命令使用真实 Git。原脚本把父仓用户名改成 `Muster Demo`，提交了暂存文件，新增 `feature/dark-mode` 分支，最后返回 0。现行脚本复用应用的 [seedSingleRepo](../../src/main/devSandboxGit.ts)，清除继承的 Git 仓库变量并在写入前核验仓库根。相同用例只尝试一次初始化，返回 1，父仓配置、分支和暂存区保持原样。

无快照时脚本使用项目已有的 esbuild 在内存中编译 Git 模块，支持包含中文、空格、百分号和 `#` 的工作路径。加载失败会在替换演示仓前中止。快照还原无需加载该模块。演示仓作者名与应用统一为 `Muster Console Demo`。运行 `npm run test:integration -- dev-sandbox` 可验证两条路径。

后续可合并[应用](../../src/main/devSandbox.ts)与脚本中的四条预设会话。[通知账本](../features/notification-system.md)已改用内存，重置和[保存脚本](../../scripts/save-dev-sandbox.mjs)仍生成或复制 `workspace-notifies.json`。可停止生成新样例，保留已有快照和用户文件。

## 2. 移除 11 个旧文件

| 范围 | 文件 | 源码行数 | 需要保留的行为 |
| --- | --- | ---: | --- |
| 旧记忆中心 | `src/main/memory/center.ts` | 1,177 | [提醒 IPC](../../src/main/memory/ipc.ts) 已直接使用 [centerState](../../src/main/memory/centerState.ts)。保留知识服务、数据格式和另行待决的 [旧面板 IPC](../../src/main/ipc/memory.ts) |
| 旧背景与灯带 | `src/renderer/src/` 下的 `components/FrameBackdrop.tsx`、`components/settings/FrameBackdropPicker.tsx`、`frameBackdrop.ts`、`frameBackdropChrome.ts`、`frameFx.ts`、`panelGlow.ts`、`styles/backdrop.css` | 1,088 | [共享配置解析](../../src/shared/frameBackdrop.ts)、壁纸管理、旧数据与原生窗口材质 |
| 旧反馈令牌 | `src/main/feedback/credentialStore.ts` | 101 | [现行反馈入口](../../src/main/feedback/wiring.ts)、人工审核与既有凭据文件 |
| 未使用的辅助函数 | 渲染层 `hooks/useHarnessCatalogCancellation.ts` 和 `panelAxisFocus.ts` | 20 | 现行目录请求逻辑与 [usePanelAxisFocus](../../src/renderer/src/hooks/usePanelAxisFocus.ts) |

移除的文件共 **2,386 行**。同步更新旧模块重导出检查、背景 CSS 检查、Vitest 全局初始化及过时的允许列表。保留正式入口、配置兼容和窗口材质的回归检查。

基线与精简后的 `npm run build` 均生成 283 个文件，按相对路径和 SHA-256 逐个一致。收益在于减少维护和误读，未观察到构建体积下降。

## 3. 文档索引保留两种查找方式

| 指标 | 基线 | 实施后 |
| --- | ---: | ---: |
| [文档索引](../README.md) 的 UTF-8 大小 | 56.7 KB | 27.4 KB |
| 能力地图覆盖的功能文档 | 140 / 149 | 149 / 149 |
| 文件表覆盖的功能文档 | 147 / 149 | 149 / 149 |

地图按任务分组，文件表按文件名排列，每行只说明能查到什么。补入进程监视器和条件续接等遗漏入口，退役功能单列。调研目录交给[专门索引](../research/README.md)维护。[自动检查](../../test/docs-feature-index.mjs)已核对 340 个本地链接的目标文件。以后修改索引或功能页，日常选测会继续检查两处登记和本地链接。

- [调度记忆](../features/scheduler-memory.md)和原索引曾误写画像预算 800 字符。[共享常量](../../src/shared/knowledge.ts)与[组件测试](../../test/unit/knowledge-center.spec.tsx)均为 2,400。索引不再复制预算，功能页指向[预算说明](../features/memory-system.md#召回与注入)。
- [设置说明](../features/settings.md)原先引导用户寻找反馈令牌。[设置测试](../../test/unit/feedback-settings.spec.tsx)明确要求隐藏该输入框。改为指向关于页的反馈审核入口。
- 已从 7 篇功能说明中清除失效路径，并将飞书旧桥的通配路径改为当前消息接入说明。下一步可把[性能说明](../features/performance.md)中的历次测量按日期归入审计目录，功能页只留现行做法、测量方法和证据链接。

## 4. 后续建议（本次未实施）

- [看板卡](../../src/renderer/src/panels/BoardCard.tsx)、[左栏](../../src/renderer/src/panels/LeftPanel.tsx)和[手机网页](../../src/renderer/src/mobile/sessionStatus.ts)重复维护同一张状态样式表。只共享状态到类名的映射，保留各入口缺省值与筛选逻辑。
- [ACP](../../src/main/agentSession/drivers/acp/driver.ts) 和 [Codex](../../src/main/agentSession/drivers/codex/hostToolsMcp.ts) 的 `resolveHostMcpScript` 可归到[现有启动模块](../../src/main/inboundMcp/launch.ts)。保留调用方基准目录、显式路径优先级、ASAR 解包路径和缺失错误。
- [构建配置](../../electron.vite.config.ts)中 7 个 Node 入口重复设置 esbuild。可用入口表共用两个构建钩子，逐项保留输出路径和模块格式。CLI 的依赖打包方式不同，单独保留。
- 桌面端的 `border-beam`、`rehype-katex`、`remark-math` 可以试移至开发依赖。沿用已安装依赖，模拟打包器收集，去重后从 476 个目录降至 439 个。排除嵌套依赖、源码映射、类型文件、Markdown 和许可等文件后估算少约 4.6 MiB。尚未通过干净安装和安装包验证，未改清单和锁文件。
- 不宜按搜索结果批量删除。原型目录仍有组件测试直接导入。浏览器页面内执行的回调有独立作用域。旧记忆接口中还有明确保留待裁定的条目。

## 验证范围

macOS arm64、Node 24.14.0。日常选测、4 个 TypeScript 项目和生产构建通过。另行执行以下专项，各组可能与日常选测重叠。

- 18 个定向脚本通过，包括真实 Git 父仓隔离、记忆提醒、用户画像、窗口材质及旧配置读写。
- 18 个单测文件中 140 个用例通过，1 个 Windows 专属文件占用测试在 macOS 上跳过。
- Chromium 的窗口间距 25 组和工作区材质 36 组场景通过。真实 Electron 的 11 个用例覆盖启动、沙箱、主题色、知识修订与反馈审核，使用隔离的测试数据。
- 扩展国际化审计仍返回非零。基线与本次均有相同的 279 条原文提示，缺失翻译键为 0。

已模拟 Windows、macOS、Linux 的 Git 参数并检查环境变量清理。Windows 和 Linux（X11、Wayland）未做真机验证。未运行全量测试或制作安装包。
