# 测试体系

> 三层测试地图：离线自测（run.mjs）/ 渲染层组件单测（Vitest）/ Electron 端到端（Playwright）。
> 2026-09-14 升级引入组件层与 E2E 层，存量离线套件原样保留（双轨）。

## 总览

桌面开发建议使用 Node.js 24 LTS 的 24.15.0 或更新补丁。jsdom 30 要求 `^22.22.2 || ^24.15.0 || >=26`，旧版 Node.js 可能在安装时提示 `EBADENGINE`。Vitest 4 在 `vmThreads` 池中通过 `maxWorkers` 限制并发，测试回调按实际签名声明，避免把可构造的 mock 当作普通函数传入。

| 层 | 命令 | 框架 | 位置 | 跑什么 |
|----|------|------|------|--------|
| 离线自测 | `npm test`；显式专项见下文 | 自造 runner（`test/run.mjs`，默认并发 2） | `test/*.mjs`（平铺） | 日常纯函数/主进程回归子集 + audit 静态守卫按改动闭包并入；真实 Git、视觉走专项。EXCLUDE 白名单里的脚本需要活的应用/本机配置，不进离线套件 |
| 组件单测 | `npm run test:unit` | Vitest 4 + jsdom + Testing Library | `test/unit/**/*.spec.{ts,tsx}` | 渲染层组件/Hook/store 行为；`window.api` 由 Proxy mock 提供 |
| Electron E2E | `npm run test:e2e` | Playwright 1.66（`_electron`） | `test/e2e/**/*.spec.ts` | 真 app（out/ 构建产物）+ dev-sandbox 隔离 + mock-llm：启动冒烟、沙箱 fixture、Agent 管线与危险操作确认门 |

应用和 [重置脚本](../../scripts/reset-dev-sandbox.mjs) 共用 [seedSingleRepo](../../src/main/devSandboxGit.ts) 初始化演示仓库。脚本有快照时直接还原，无快照时通过项目的 esbuild 在内存中编译并加载 Git 模块，加载成功后才替换演示仓。无需预先构建 Electron。若加载失败，请确认源码完整，并在根目录运行 `npm install --include=dev`。

初始化失败会中止并返回错误。每次修改 Git 配置、暂存、提交或切换分支前都会核验本地 `.git` 与实际仓库根目录，避免误操作父仓库。Windows 从短路径启动 Git，通过 `-C` 指定目标并启用 `core.longpaths`。系统或 Git 仍可能拒绝过长路径，此时请缩短测试目录或项目路径。

`npm run test:integration -- dev-sandbox` 在临时目录验证两条路径。[共享函数测试](../../test/dev-sandbox-git.mjs)覆盖平台参数、错误仓库、初始化失败和真实 Git 长路径。用例按临时目录的物理路径控制仓库根目录长度，确保 Git for Windows 能先读取 `.git/config`，再验证超过 260 个字符的文件能在两个分支分别提交并在切回主分支后恢复。[脚本测试](../../test/dev-sandbox.mjs)在路径包含中文、空格与 `#` 的临时父仓中暂存文件并执行真实脚本，检查初始化失败、重试、多分支、加载失败和快照恢复，核对父仓的配置、分支与暂存区不变。

`node test/sqlite-long-path.mjs` 验证 SQLite 长路径、共享 WAL、重开和内存库，并启动 Electron 内置 Node 覆盖同一长路径；该用例不替代 macOS/Linux 真机验收。`MUSTER_TEST_LONG_UPLOAD_PATH=1` 可让浏览器上传 E2E 使用长工作区，同时保持沙箱自身路径较短，以隔离 Git 长路径限制。

在 `test/unit/node-main` 中，导入使用 Electron 的 IPC 模块时，用 `vi.mock('electron', …)` 提供所需接口。回合快照的保留与翻译用例只调用查询函数，并断言查询不会注册处理器。这样在干净环境并发运行时，两个测试不会争用同一个 Electron 下载解压目录。真实应用启动由 Electron 端到端测试覆盖。

`test/unit/node-main/dev-sandbox.spec.ts` 在Windows用独立隐藏PowerShell进程持有禁止删除的真实文件句柄，验证清理被拒绝或明确记录延迟墓碑，释放后可以清理；macOS/Linux跳过此Windows专属锁例。外部进程持续持锁是系统限制，重试/重命名都失败时必须报告错误，不能返回重置成功。

Electron 消息专项使用隔离应用数据和替代传输。`logical-channels.spec.ts` 验证全局 Channel、工作区绑定和远程权限，`phone-feishu-setup.spec.ts` 用专用 CLI 夹具验证旧手机来源。测试入口向各夹具传递统一截止时刻和构建加载所需的环境变量。

`native-mobile-access.spec.ts` 启动已构建的桌面端时清除 `NODE_ENV_ELECTRON_VITE`，避免重启配对测试中的桌面进程退出时把 Playwright 父进程当成开发服务器关闭。构建阶段保留原环境。

`CustomSelect` 有现代 picker 与旧浏览器主题回退两条路径。jsdom 默认缺少 base-select，原有组件测试覆盖回退；`custom-select-native.spec.tsx` 显式启用能力桩，验证现代分支 React/DOM 接线。UA 的选择、滚动、Tab/Escape、顶层布局和动画必须使用 `test/fixtures/custom-select-native.tsx` + `custom-select-native-scenario.mjs` 的真实 Chromium 夹具；不能将 jsdom change 或 Playwright selectOption 当成原生 picker 交互验收。浏览器/Electron 的现代触发器按 combobox 定位，打开态用 `select:open`，选项使用实际 click/键盘；不要再假设 body portal 的命名 listbox。

## 日常验证与显式专项（2026-10-05）

常见本地改动的日常验证争取在 **30 秒以内**完成，计时包含选测、离线测试和组件测试。保留 55 秒的常规超时预算，直接改动较多时仍须执行所有必跑项。超时或未完成按失败处理。默认低并发，不自动安装 Git 测试钩子。

历史 WebView 迁移 spike、旧侧栏状态演示、分屏手柄/Snap、手机 Metro、旧配色及毛玻璃/原生材质小样已退出测试套件。现行浏览器、侧栏、分屏、手机和窗口材质由对应产品组件及视觉/Electron 回归覆盖。

已结束的开发验收也退出 E2E。WebView 容器切换验收和 CSS 锚定探针由现行浏览器回归覆盖产品行为，旧侧栏脚本只服务独立原型。知识治理切换验收使用的旧标签和空库开局由现行知识治理测试接替。旧 GitLab 反馈验收依赖开发机凭据，当前反馈回归走 GitHub 审核流程。驱动注册验收依赖当时存放于 `.tmp/packaged` 的本地产物，现行 MCP stdio 回归和发布 smoke 使用各自的正式入口。

```bash
npm test                         # 日常有界验证，同 test:changed
npm test -- --list                # 只列范围，绝不启动离线测试或 Vitest
npm run test:integration          # 真实 Git 仓库/工作树集成专项
npm run test:visual               # Chromium 视觉/键盘/布局专项
npm run test:audit                # 全仓扫描、CSS/架构/打包静态守卫
node test/i18n-coverage.mjs --audit # 扩展扫描主进程/共享层中文，需人工区分用途
npm run test:unit -- confirm-dialog # 指定组件 spec
node test/run.mjs codex-driver    # 按文件名过滤离线专项
npm run build                     # 干净检出先生成全量夹具所需的 Electron 产物
npm run test:full -- --full       # 显式类型检查 + 全部离线测试 + 组件全套
```

日常档由 `test/helpers/profiles.mjs` 管理：

- `test/helpers/impact.mjs` 从离线测试和它引用的 `test/helpers/` 本地夹具中提取源码入口，再沿源码相对导入追踪依赖。夹具只跟踪可静态解析的相对路径，共享引用和循环引用去重，缓存仅供本次分析使用。运行时拼接的路径仍需显式指定测试。
- 日常档先保留直接改动和关键回归。配置、测试基建或删除改动优先补冒烟，剩余名额优先给直接引用改动源码的测试，再考虑经夹具或其他模块命中的测试。无法定位入口的常规测试才参与最后一档抽样。静态审计另行合并。
- 看板到期规则必跑 `board-next.mjs`。交付回传必跑 `delivery-board.mjs` 和 `delivery-checks.mjs`，交付轮次必跑 `delivery-board.mjs`、`delivery-rounds.mjs` 和 `delivery-gui-binding.mjs`。重复命中只执行一次。跨端请求的入口、共享编码和对应主进程处理函数绑定 [Web 与桌面传输回归](../../test/unit/web-ipc-transport.spec.ts)。完整映射见 [profiles.mjs](../../test/helpers/profiles.mjs)。
- [fixture-compiler.mjs](../../test/helpers/fixture-compiler.mjs) 用 esbuild 按需转译交付与委派启动的 CommonJS 夹具。审批、能力目录、浏览器工具、事件订阅、调度交付、ACP 回放和翻译守卫的 ESM 夹具显式选择同一转译器，仍由 `shared-compile.mjs` 解析依赖、隔离目录和替换包。其他调用默认沿用 TypeScript。两种转译结果对模块导出和依赖替换的处理可能不同，`gui-host-lifecycle.mjs` 继续使用原 TypeScript 夹具。
- 委派慢启动用模拟时钟检查 8 秒边界。CI 分批自测保留真实子进程和 65 个模拟 spec，离线进程完成、首批记录落盘后分别推进夹具时间 2.7 秒、2.6 秒，用来检验各批次独立预算。产品等待、进程超时和清理测试仍使用真实时钟。
- 日常抽样基准为 **16 个离线文件 + 6 个 Vitest spec**（audit 守卫、直接改动与关键回归可超出）。直接修改的测试/spec **无论档位**始终保留——audit/integration/visual 专项档与新建未跟踪测试也一样（EXCLUDE 手动脚本除外），可超过数量上限，但仍受时间预算约束。额外相关离线测试打印延期数量，结果只代表日常范围加并入项。
- **audit 静态守卫按改动闭包并入默认档**（2026-10-25，修 D14 审计 P2「audit 档守卫永不在默认档可见」）：扫描型守卫（i18n-coverage、packaging-file-filters、test-hygiene 等 15 个）随任意 src 改动入选；闭包型守卫（sessions-slide-css、catalog-public-surface、surface-parity、updater-notify-wiring、impact-select）在其目标文件改动时入选；宽泛/删除改动全带。守卫均为秒级静态断言——实测整档 20 个约 8s（并发 2），并入默认档后墙钟增量约 +2~8s，55s 日常预算内可承受。
- i18n 日常守卫核对全仓 `t()` 字面量和重复键，按 TypeScript 语法树检查渲染层裸中文、JSX 文本/属性及已登记的数据驱动文案；只遮盖翻译调用、正则与已验证的数据键。主进程和共享层的原文字面量由显式 `node test/i18n-coverage.mjs --audit` 检查；该扫描同时包含模型协议和持久数据，需要结合实际展示路径判断。日常门禁不会证明所有主进程错误都已翻译，已知用户可见错误通过对应字典与 IPC/组件回归核对。共享模块渲染安全守卫区分类型与运行时导入，也检查 Node 内置模块和真实 `process` 引用。
- 真实 Git 进程测试与 Chromium 测试仍不进默认抽样（但被直接修改时会跑，见「无论档位」条）；长耗时集成专项可能吃满日常 55s 预算，预算耗尽按既有语义记 failed 而非静默跳过，完整验证用 `test:integration` / `test:visual` / `test:audit` 显式执行。专项数量和入口在输出中可见，`--list` 可查看每档实际清单与并入明细。
- 组件日常档优先保留直接修改和高风险路径对应的 spec，其余名额依次考虑确认框与 presence 冒烟、直接依赖和文件名匹配。改动主进程时，`impact.mjs` 用 TypeScript 扫描 `test/unit/node-main` 的直接相对导入，单改 `chatHistorySearch.ts` 也可选中分页和 IPC 用例。动态拼接及多层间接依赖仍需定向验证。它是抽样验证，不等同于 Vitest 模块图的完整相关集合。完整组件覆盖通过 `test:unit` 或强制全量执行。
- 改动 `docs/README.md` 或 `docs/features/*.md` 时，日常选测会运行 [docs-feature-index.mjs](../../test/docs-feature-index.mjs)，核对每篇功能文档在能力地图和功能表中各登记一次，并检查索引的本地链接目标。其他纯文档和手机、信令专属改动只执行渲染层 Effect 边界守卫。混合改动仍按桌面文件选取，手机单测可从 `apps/mobile` 显式运行。`node test/run.mjs --changed-files <清单>` 读取一行一个仓库相对路径，支持斜杠与反斜杠、LF 与 CRLF。追加 `--list` 可查看计划，去掉该参数才会执行。
- `test/helpers/runScope.mjs` 让 AI 的 `--all` 和未过滤的 Vitest 请求降级日常档。现已识别 `CODEX_THREAD_ID` / `CODEX_SESSION_ID`，以及 Cursor、Claude、MetaAgent、Gemini、OpenCode 标记。`--full` / `TEST_FULL=1` 能显式执行完整覆盖，并使用全量预算。
- `test/design-lint.mjs` 用 PostCSS 按完整值检查圆角；当前分屏短标记只允许指定的隐藏态和对应焦点态，工作区短竖线只允许在切区按钮持有 `aria-current="true"` 的行上显示。内置日报检查读取 `resources/extensions/daily-report/ui/panel.html` 发布源码，不读取工作区安装副本。

原生下拉禁用检查`capability-ui-controls.mjs`是小型 UI 契约例外：渲染代码改动时日常必跑，不会被 16 项抽样省略；`native-select-policy.mjs`验证该选择规则。

关键回归映射集中在 `test/helpers/profiles.mjs`，覆盖会话启动与隔离、严格保存、故障恢复、跨端参数及面板请求。直接修改的测试占满名额时仍保留对应回归。`--list` 和 Actions 日常任务显示选择计划，区分入选数、延期候选及其中的依赖命中，并列出变更的 E2E 路径数（含删除，最多展示 30 个常规路径）。计划不能作为执行结果。E2E 由单独入口验证。

### 性能工具定向回归

`node test/run.mjs perf-real-bench perf-process-tree perf-paired-bench perf-trace-analysis perf-heap-capture` 在离线夹具中验证前后测量等价性、诊断隔离、跨平台进程信息、配对统计、预算和 trace/堆分析。实际性能测量另按[性能测试方法](performance.md#5-性能测试方法)显式执行。脚本通过只说明判定逻辑通过，真机采集和被测功能验收需独立记录。

### 组件视觉专项

可将多个明确文件名传给 `node test/run.mjs` 一次执行，runner 会展开文件声明的所有分片。共享组件采集的准备、诊断和截图位置见 [UI 截图采集](ui-capture.md#局部组件验证与技能)。工具自身用 `node test/run.mjs ui-verification-plan ui-verification-infrastructure ui-verification-ttf ui-verification-visual`。覆盖入口匹配、产物隔离、启动重试与回环服务清理、生产字体复用、本地 TTF、空场景、预期隐藏、意外遮挡、缩放换算、动效跳变、图像差异与复核完整性。真实组件按影响点名运行，例如 `node test/run.mjs keyboard-focus-visual`。浏览器回归通过与实际看图分别报告。

活动指示器等到退场 DOM 卸载后检查完成态，同时验证退出中的图标已离开活动状态。看板预览使用行中心区分实际两行与被裁切的第三行字形度量，仍检查换行、水平边界和悬停/聚焦高度。扩展管理夹具在准备就绪后刷新清单，验证限时冲突提示和保留现场流程。中栏分屏按深浅主题在独立进程中各执行一遍完整布局、拖放、草稿和像素断言。

### 源码循环依赖

`node test/run.mjs source-cycles.mjs` 扫描 `src/` 的 JS、TS 和 JSX、TSX 实现文件。esbuild 用单个内存入口解析运行时导入图，不执行应用代码。检查覆盖静态导入、再导出以及可解析的 `require()` 与 `import()`，包含自引用。纯类型引用、资源文本和外部包不计入。动态计算且构建时无法解析的模块名不在检查范围内。`launch.ts` 和 `demo/boot.ts` 引用的编译入口按 `electron.vite.config.ts` 映射回源码。

检查归入 audit，在 `npm test` 检测到源码改动时自动入选。失败输出列出每个互相可达组的文件及组内导入方向。先将共同使用的定义下沉，或将需要回调上层的操作交给装配入口。修改后同时跑依赖检查和涉及的行为测试。

### 渲染层 Effect 边界

`test/renderer-use-effect-boundary.mjs` 检查 `src/renderer` 中 React `useEffect` 的直接调用、别名、成员访问、解构和再导出。资源持有者按完整路径登记在 `effectOwnerEntries`，每条注明已有调用数上限和具体资源。业务文件出现直接调用，或资源文件超出登记上限，守卫都会返回非零并报告位置或超出上限的文件。

`npm test` 即使在无改动或纯文档改动时也执行这条守卫，发布质量 CI 复用同一入口。可以用 `node test/run.mjs --audit renderer-use-effect-boundary` 单独检查。边界先启用，存量调用清理完后守卫转绿。优先用现有公共接口承接外部资源生命周期，针对业务状态在渲染时推导、按身份初始化或由明确的事件处理更新。 [既有调用审查](../audits/use-effect-review.md)

### 资源与时间预算

- `test/helpers/resources.mjs`：离线进程与 Vitest **默认 2**，`TEST_JOBS=1` 可串行，任何正整数覆盖最多取 4；异常值回落 2。类型检查最多 2，Playwright 仍为 1。
- 离线与 Vitest 分阶段执行；显式 Git 门禁中的类型检查与测试也分阶段执行，不叠加各自的进程池。
- `test/helpers/lease.mjs`：同一 checkout 只允许一条测试/类型检查命令；重复命令快速失败并提示占用 PID，不再额外起一组 Worker。子阶段通过令牌复用父锁；正常退出释放，死进程锁可回收。不同 checkout 各自独立。
- 本地日常内部预算 **55 秒**，GitHub Actions 日常离线与组件测试共用 **90 秒**。显式全量 **一小时**，离线专项、单独组件测试和 E2E 入口 **175 秒**。一次改动直接修改超过 6 个组件 spec 时，本地日常预算为 **90 秒**，CI 离线阶段为 **420 秒**，CI 组件批次各为 **175 秒**。`TEST_BUDGET_MS` 只能缩短对应预算。2026-10-28 全量包含 654 个离线文件、667 个进程及组件全套，三分钟只完成六个进程，经用户同意将全量预算调整为一小时。2026-11-30 的 Beta CI 在 `jobs=4` 下，Windows 和 macOS 离线阶段均耗时 199 秒，因此给这类 CI 离线批次分配 420 秒。
- `scripts/test-full.mjs` 让类型检查、完整离线测试和组件全套共用同一个截止时刻，并实时转发子阶段输出；`scripts/test-e2e.mjs` 让构建和 Electron E2E 共用截止时刻。Vitest/Playwright 配置内也设看门狗：全量内的 Vitest 继承全量截止时刻，单独调用仍受专项上限约束。`test/helpers/execute.mjs` 超时终止测试进程树（Windows `taskkill /T /F`），返回非零并明确输出“验证未完成”；未执行项不能算绿。
- 显式全量中单个离线测试另有五分钟上限；超时只终止该测试进程树并记失败，继续执行余下测试，不能消耗整个全量预算。`turn-changes` 夹具在删除临时目录前释放文件监听，`test-policy` 以子进程退出断言守住该回归。
- 离线测试按 `.tmp/test-timings.json` 中的上轮耗时从长到短调度。日常档中，若本批源码最长的测试还没有耗时记录，先启动它。估计耗时相同时也优先较长的文件，减少队尾等待。顺序不影响入选范围。文件分片仍用 `// @test-shards N`、`TEST_SHARD` 和 `helpers/shard.mjs`，共用并发与时间上限。

### 离线夹具清理

- 用 `test/helpers/temporary-fixture.mjs` 创建独占目录，以 `await using` 和 `fixture.defer` 按逆序清理。默认落系统临时目录；编译产物需要沿目录树解析真实依赖时，可传入当前检出的 `workspaceRoot`，落其 `.tmp`。先停止接收新任务并等在途写入、监听和进程退出，再关 SQLite，最后删除目录。
- 编译进夹具的 `src/main` 图谱必须留在仓内：用 `createSharedCompiler` 的测试走 `createFixtureDirectory(root, '<name>-')`（`test/helpers/shared-compile.mjs`，落 `<仓库>/.tmp/`）。裸包 import 只由 ESM 沿**父目录链**解析 `node_modules`，产物写到 `os.tmpdir()` 就脱离了仓库目录链，`main/browser` 图谱里的 `playwright-core` 之类会以 `Cannot find package … imported from /var/folders/…` 假红（2026-12 一次 14 个离线测试因此集体失败）。不要用 `NODE_PATH` 或把仅测试需要的包升为产品依赖；隔离 worktree 没有自己的 `node_modules`（在主仓根）时需自备依赖或软链，解析不会回溯到主仓。helper 在进程退出时兜底删除，覆盖断言失败与产品侧延迟写入重建目录的情况；所有夹具共用一个 exit handler。
- **按真实导出面生成桩**用 `test/helpers/ts-exports.mjs` 的 `collectExports(file)`（`test/ts-exports.mjs` 覆盖）。它按 TypeScript AST 读顶层声明与 export 语句，返回 `{ name, kind }`；`export * from './x'` 递归展开（当前展开分支上防环；菱形共享依赖每个分支都展开），`export type *` 跳过，解析不到的 specifier 直接抛错。为什么不用正则/手写清单：产品新增或改名导出时必须让夹具跟着响亮失败，而不是缺一个名字后到运行期才崩。限制：只处理顶层导出面；`export * as ns` 与 default 记为 binding/`default`，kind（function/class/value/binding/unknown）是启发式，`value`/`unknown` 需要调用方补语义或显式处理。
- **相对依赖改写/桩**用 `test/helpers/import-stubs.mjs` 的 `rewriteImports`：`realModules` 登记真实源码或已编译产物，`stubModules` 用 `values` 逐名提供 JS 表达式，只给 import 子句里**实际出现**的具名导入生成 `export const name = …`。用 AST 而非正则，是因为源码增删具名导入时正则会静默失配（桩不生效或加载真实重模块）。限制：不支持 namespace import 与 default import（两者显式抛错，要求改用具名导入或登记真实模块）；未登记的相对依赖直接报错；`values` 缺名即报错，没有隐式 no-op。
- **electron 桩**用 `test/helpers/electron-stub.mjs` 的 `writeElectronStub(packageDir, options)`：扫描 esbuild 产物里的 `from "electron"` 具名导入，生成临时 electron 包。导出名单来自产物而非手写，源码新增 electron 导入时桩自动跟上；语义按名字登记 `behaviours`，未登记的名字退化为宽松代理并在 stderr 提示，同时由返回值 `unknown` 暴露。限制：只识别 ESM 具名导入/再导出（`import * as`、default 不覆盖）；调用方必须接收返回值并断言 `unknown.length === 0`，新导出要么登记语义，要么显式给空对象表示当前路径不该调用它。
- 邮箱用 `test/helpers/mailbox-fixture.mjs` 显式接管 `attachMailboxWakes`，退出时取消订阅并等 `drain()`，之后才能调用同一测试模块的 `resetMessageStoreChainsForTest`。事件路由用 `shutdown()`，Git 文件监听用 `shutdown()` 等关闭；调度日志适配器要显式 `close()`。只测落盘的调度桩应按真实协议结束唤醒准入，而不是留下一个没有回执的 Promise。
- 临时目录删除前验证真实路径；异步有界重试允许 Windows 短暂占用恢复，耗尽重试仍报错，不把 `EPERM` 算成功。断言和清理同时失败时保留两者。`node test/run.mjs temporary-fixture.mjs` 覆盖真实 SQLite/WAL 与 watcher、Windows 持锁释放、持续错误以及目录被链接替换。
- 真实 PTY 用 `test/helpers/owned-pty-fixture.mjs` 接生产进程 owner，确认退出和输出线程关闭后才删夹具；子进程出口和 `AttachConsole failed` 一并检查。Git 身份验证用临时真实仓库和 linked worktree：夹具只写自己的 Git 配置，避免逐项启动 Git；钩子篡改 ref 的逆例仍执行真实钩子。CLI 参数测试固定测试二进制，分别检查 Windows `cmd.exe` 包装参数与原生 argv，不挑机器上碰巧安装的 CLI。
- `test/gui-host-lifecycle.mjs` 的模拟驱动在收到事件、中断或关闭时直接唤醒等待中的读取方，避免单独运行用例时 Node 在轮询定时器触发前退出。连接用例通过 `waitForDriverConnect(state, attempt)` 等到指定轮次，再读取输入或完成握手，避免慢启动时误用上一次的回调、占住后续用例的启动名额。设置 `MUSTER_GUI_LIFECYCLE_FILTER` 为 `GUI driver wakes` 或 `模型白名单` 后运行 `node test/gui-host-lifecycle.mjs`，可分别验证读取方唤醒和慢启动时的模型选择。
- 复用 `test/gui-host-lifecycle.mjs` 前置段的生成式 probe（`turn-changes-host-resilience.mjs`、`gui-desktop-retry-stop.mjs`）一律经 `test/helpers/lifecycle-probe.mjs` 的 `lifecyclePrelude(root)` 拼装：它把 `root` 钉到真实检出，并把前置段**全部** `./helpers/*` 相对导入改写成绝对 file URL。生成物落在 `.tmp/<name>/`，自己手写导入改写只会复刻一部分 helper，运行期报 `ERR_MODULE_NOT_FOUND`。
- `task-worktree-worker-guard.mjs` 的多仓深层快照单独分片；其余真实子模块、钩子和身份变更场景分布在另外三个分片。夹具禁用无关的自动维护，子模块先提交到源仓再创建 linked worktree，不重复拆建。该文件自 2026-11-29 起改为手动专项（见下文「发布前全量瘦身」）：guard 与 `worktreeTaskWorker` 源码变更时手动 `node test/task-worktree-worker-guard.mjs`，不进 `test:full`。

### 为什么移出默认档

现状盘点为 408 个离线文件，旧依赖分析有 68 个 alwaysRun，任意源码修改都会带上浏览器和真实 Git 集成测试；配置改动还会启动全套。旧耗时缓存中单个工作树集成测试超过 7 分钟。过去的“默认最多 16 进程 + Vitest 同时起跑”和空闲机器约 33 秒的记录不适合作为桌面低负载目标。

真实 Git 集成覆盖回滚、采纳、子模块和清理语义，保留为专项；浏览器视觉负责像素/原生键盘，保留为专项；宽泛静态扫描和源码文本守卫无需每次源码修改都执行，保留为审计。此次未删除这些用例。

依赖分析只在同一次分析内缓存重复入口闭包和已解析节点，不跨改动复用；纯 spec 改动不建源码图。已知依赖命中优先于不相关 alwaysRun 地板，宽泛改动优先冒烟与直接修改的测试。另修复两类无关扩大：`load('main/...ts')` 包装调用可解析为入口；测试读取单个源码文件、同时遍历临时夹具，不再被当成全仓扫描。`test/impact-select.mjs` 保守兜底和闭包守卫继续有效。

实测：混合脏工作区下，16 个离线文件 + 6 个组件 spec 通过，首轮包含选范围 **40.967 秒**；依赖分析减重后两轮分别 **16.581 秒**、**17.803 秒**，默认并发 2。提交前的独立索引快照包含本任务改动，日常档选中 9 个离线文件 + 2 个组件 spec，全部通过，含选范围 **8.379 秒**；加上三套冷类型检查共 **24.1 秒**。依赖分析与测试卫生专项另行通过。三分钟截止与进程树清理由缩短预算的真实子进程回归验证；本轮未执行完整套件，也未声称全套能在三分钟内全部通过。计时随电脑负载变化。

### 发布前全量瘦身（2026-11-29）

用户要求：`test:full -- --full` 是发布前门禁，把墙钟从约 50 分钟压到 ≤25 分钟（jobs=2），**不靠 skip、不靠放宽断言**，只删重复/低价值用例、合并场景、给保留的慢文件加分片。

基线取上一轮完整日志 `.tmp/full-test-20261129.log`：`43/1094 failed 3044214ms`（50.7 分钟）。runner 是单一队列 + jobs=2，墙钟 ≈ 队列总耗时/2 + 组件单测，所以删一个文件省的是它耗时的一半。按该日志分桶：视觉 1280s、真实 Git/工作树 1743s、daily（944 个文件）1989s、audit 35s、组件单测 504s。

**保留的视觉 smoke（少量、覆盖真实渲染技术或真实像素断言）**

| 文件 | 耗时 | 独特性 |
|------|------|--------|
| `thinking-live-visual.mjs` | 36s | 思考态在真实合成器上的在场动画 |
| `keyboard-focus-visual.mjs` | 16s | 真实键盘走查与计算后的焦点环、forced-colors 回退（jsdom 无计算样式） |
| `activity-indicators-visual.mjs` | 15s | 退场后完成态的 DOM 卸载与图标离场 |
| `terminal-escape-visual.mjs` | 15s | 真实 xterm 的 ANSI 转义渲染 |
| `window-material-visual.mjs` | 14s | 原生材质遮底的透明 alpha 像素（PNG） |
| `frame-gap-visual.mjs` | 11s | 外缘净间距与四边像素 |
| `select-badge-visual.mjs` | 9s | 描边/文字对比度阈值（≥1.25 / ≥4.5） |
| `turn-diff-preview-visual.mjs` | 9s | 异步 Diff 加载每个可见帧不覆盖触发行 |
| `git-history-graph-visual.mjs` | 9s | 分支图节点/跨行连线与穿过图层点击 |
| `left-selection-resize-visual.mjs` | 8s | 拖动快照与选中态 |
| `sidebar-alignment-visual.mjs` | 8s | 跨父层叠加后的左右/底部总留白 |
| `board-card-compact-visual.mjs` | 5s | 紧凑卡片换行度量与悬浮高度 |
| `ui-widget-three-visual.mjs`、`ui-widget-mermaid-visual.mjs` | 8s / 3s | 真实 WebGL / Mermaid 渲染 |
| 其余 ≤3.1s 的小捕捉（`service-source-layout`、`model-provider-scrollbar`、`light-readability`、`utility-narrow-layout`、`extension-appearance`、`board-workspace-heading`、`memory-profile-layout`、`worker-refresh-layout`、`browser-screenshot`、`settings-path-layout`、`workspace-modal-layout`、`board-column-scroll`、`ws-stack-session-layout`、`utility-header-alignment`、`workspace-material`、`workspace-utility-material`、`turn-snapshot-visibility`） | 约 30s | 单场景，启动即结束，保留成本低 |

**删除的捕捉与等价覆盖**

| 删除 | 原耗时 | 等价覆盖 |
|------|--------|----------|
| `chat-opening-visual.mjs` | 165s | `test/unit/chat-transcript-initial-layout.spec.tsx`（首批不足一屏、超大单行、隐藏重显、分帧贴底）、`chat-transcript-progressive.spec.tsx`（长跳只动画最后一屏、8px 停靠点）、`chat-transcript-window.spec.tsx` |
| `center-split-production-visual.mjs`、`session-pane-toolbar-visual.mjs`、`center-pane-fullscreen-visual.mjs` | 56s + 31s + 18s | `test/unit/center-split-panel.spec.tsx`、`center-split-model/store/selection/sources/subagent/prefs/keybinding` 等 10 个 spec、`panel-relay.spec.ts`、`split-pane-persist.spec.tsx`、`split-expand-trigger.spec.tsx` |
| `extensions-manager-visual.mjs`、`extensions-toolbar-visual.mjs`、`extension-ui-dialog-cancel-visual.mjs` | 52s + 19s + 19s | `test/unit/extensions-manager.spec.tsx`、`extensions-manager-container.spec.tsx`、`extensions-toolbar.spec.tsx`、`extension-ui-dialog-cancel.spec.tsx`、`test/ui-dialog-cancellation.mjs` |
| `reply-suggestions-height-visual.mjs`、`reply-suggestions-visual.mjs` | 57s + 22s | `test/unit/suggestion-capsules.spec.tsx`、`orchestrator-suggested-replies.spec.tsx`、`test/unit/node-main/suggested-replies-host.spec.ts`、`test/unit/cli-session-view.spec.tsx` |
| `workspace-reorder-visual.mjs`、`selection-controls-visual.mjs` | 49s + 22s | `test/unit/workspace-reorder.spec.tsx`、`ws-stack-collapse.spec.tsx`、`agent-ws-scheduler-entry.spec.tsx`、`list-keyboard-nav.spec.tsx` |
| `harness-model-groups-visual.mjs`、`session-harness-visual.mjs`、`agent-float-status-width-visual.mjs` | 40s + 26s + 16s | `test/unit/harness-model-presentation.spec.tsx`、`left-panel-harness-icon.spec.tsx`、`agent-float-chat-toggle.spec.tsx` |
| `session-reminders-composer-visual.mjs` | 38s | `test/unit/session-reminders-composer.spec.tsx`、`session-reminders.spec.tsx`、`test/unit/node-main/session-reminders.spec.ts`、`test/session-reminders-lifecycle.mjs` |
| `board-surfaces-visual.mjs`、`global-board-edge-visual.mjs`、`global-board-beam-color-visual.mjs` | 34s + 26s + 34s | `test/unit/board-card-layout/reply-preview/review/ws-accent.spec.tsx`、`global-board-beam-retention.spec.tsx`、`global-board-panel-glow.spec.tsx`、`global-board-peek-hover.spec.tsx`、`global-board-overlay-dismiss.spec.tsx` |
| local-storage 8 个捕捉（`feedback`/`height`/`batch`/`dependencies`/`scan`/`maintenance`/`status`/`section-frame`） | 188s | `test/unit/local-storage-pane.spec.tsx` + `test/e2e/local-storage-{ipc,manual-scan,batch,maintenance}.spec.ts`（E2E 属另一层门禁，不在 `test:full` 内） |
| `chat-reset-dialog-visual.mjs`、`chat-find-split-visual.mjs` | 31s + 14s | `test/unit/chat-reset-dialog.spec.tsx`、`chat-find-bar.idle/cross-session.spec.tsx` |
| `settings-redesign-visual.mjs`、`general-settings-visual.mjs`、`settings-section-frames.mjs` | 28s + 20s + 5s | `test/unit/settings-page.spec.tsx`、`settings-section-hierarchy.spec.tsx`、`settings-section-jump.spec.tsx`、`settings-form-changes.spec.ts`、`general-settings.spec.tsx` |
| `composer-toolbar-sizing-visual.mjs`、`composer-newlines-visual.mjs` | 27s + 6s | `test/unit/agent-composer-compact.spec.tsx`、`composer-solid-layout.spec.tsx`、`composer-newlines-markdown.spec.tsx` |
| `turn-changes-card-visual.mjs` | 17s | `test/unit/turn-changes.spec.tsx`、`test/turn-changes-review.mjs`、`turn-changes-cleanup.mjs`、`turn-changes-observed.mjs` |
| `workspace-chat-dock-visual.mjs`、`sidebar-header-visual.mjs` | 11s + 4s | `test/unit/agent-float-chat-toggle.spec.tsx`、`sidebar-preferences.spec.tsx`、`left-panel-harness-icon.spec.tsx` |

删除捕捉时一并删掉只被它引用的夹具（`test/fixtures/<name>-scenario.mjs` / `<name>.tsx` / `board-surfaces/` / `board-beam-color/` 等），避免死资产。

**真实 Git / 工作树**

| 变更 | 原耗时 | 理由与等价覆盖 |
|------|--------|----------------|
| `task-worktree-worker-guard.mjs` 移入 `test/run.mjs` 的 EXCLUDE，改为手动专项 | 172s（4 分片） | 只在 `workerTreeGuard` / `worktreeTaskWorker` 源码变更时手动跑；日常档的 guard 行为仍由 `worker-status-guard.mjs`、`worker-tree-retry.mjs`、`escalate-budget.mjs` 覆盖 |
| 删除 `mapped-worktree-lifecycle.mjs` | 66s | 聚合 cwd、别名、追加/回滚、脏树保留与最深层清理语义并入了 `task-worktree-create.mjs`（rooted preflight、第二组回滚、脏/已提交/冲突保留、三层嵌套、全部树后命令）与 `task-worktree-cleanup.mjs`（逆依赖、部分所有权、缺失目录、ref 竞态） |
| 删除 `worktree-management.mjs` | 67s | 旧树/外置树生命周期由 `task-worktree-create.mjs`＋`task-worktree-cleanup.mjs`＋`multi-repo-worktree.mjs`＋`test/e2e/worktree-storage.spec.ts` 收敛；`git-workspace-roots.mjs` 仍守非 Git 根/别名/Junction 拒绝 |
| 保留 `task-worktree-integrate.mjs`（1 个进程，完整真实集成） | 209s | 三组全局预检、钩子/部分持久化、重启重试、嵌套标签、目标回退、写入前竞态与租约是发布前唯一完整链路，不拆不删 |
| 保留 `task-worktree-integrate-submodule.mjs`、`task-worktree-create.mjs`（2 分片）、`task-worktree-cleanup.mjs`（3 分片）、`task-worktree-adopt.mjs`（2 分片）、`session-task-worktree-create.mjs`、`session-task-worktree-cleanup.mjs` | — | 子模块 gitlink 归因、创建/清理引擎、采纳回滚、会话入口释放顺序与级联清理各有独特断言，无等价覆盖 |

**真实交付**

`gui-pi-delivery.mjs` 保留并加 `// @test-shards 2`：分片 0 跑本机交付 19 个模式、分片 1 跑全局交付 17 个模式（两条路径不共享状态），每个分片约 75s。`scheduler-pi-delivery.mjs`（61s，调度 Pi 工具路径/投影/串行化/崩溃边界）、`gui-pi-capture-worker.mjs`（41s，Pi worker 图像/文本回退/撤销/历史）、`codex-driver-lifecycle.mjs`（37s，app-server 资源释放）与 `gui-pi-delivery` 断言互不重复，保留。

**本轮实测（2026-11-29/30，isolated worktree `ao/cb859a0c`，Windows）**

| 项 | 基线（`.tmp/full-test-20261129.log`，jobs=2） | 瘦身后（jobs=4） |
|----|------|------|
| 离线文件 / 进程 | 1080 / 1093 | 1043 / 1055 |
| `tsc` 四套 | 23.3s | 21.8s |
| 离线队列 | 4520s（墙钟分摊约 38min） | 见总墙钟 |
| 组件单测 | 672 文件 / 4447 用例 / 504s | 672 文件 / 4448 用例 / 268.6s |
| 总墙钟 | **50.7min**（3044214ms） | **21m02s**（1261571ms，`real` 21m13.6s） |
| 失败项 | 43 | **0**（1056 项全绿） |

最终实测在 **rebase 到 dev 818ed1b 之后**的树上做的（先 `npm run build`，再 `TEST_JOBS=4 npm run test:full -- --full`）：1056 项全绿、0 失败、1261571ms（`real` 21m13.6s），组件单测 268.6s。三次 jobs=4 分别是 25m00s / 21m06s / 21m02s——同一棵树前后差 4 分钟，本机负载波动明显。**jobs=2 对照未跑**：按队列耗时估算约 34~36 分钟，要满足「jobs=2 ≤25 分钟」仍需合并 daily 小文件或精简 daily 存量用例（用户暂缓）。

**发布前全量在干净检出上必须先 `npm run build`**：`desktop-inventory-electron`、`desktop-metadata-electron`、`codex-ask-question`、`board-workspace-heading-visual` 等 Electron/编译产物夹具会读 `out/`（或 `.tmp` 编译依赖），没有构建时直接报 "run npm run build"。本轮的 25 分钟是在**已构建**树上测得的。

前两次 jobs=4 运行出现的失败都与本轮删改无关（第一次 7 个、第二次 1 个），已逐项修掉；第三次（rebase 到 818ed1b 后）0 失败。明细：

- `desktop-inventory-electron`、`desktop-metadata-electron`、`codex-ask-question`、`board-workspace-heading-visual`：首次运行缺 `out/` 构建；`npm run build` 后单独重跑全部通过。其中 `board-workspace-heading-visual` 曾修宿主 `ELECTRON_RUN_AS_NODE=1` 让 Playwright 启动 Electron 报 "bad option: --remote-debugging-port" 的环境问题；该变量现由 `test/helpers/e2eEnvironment.mjs` 统一剔除，无需在各 spec 里单独处理（见下「Electron E2E」）。
- `extensions-domain-source-layout`：用例用 `path.join('C:', ...)` 拼期望值，属**驱动器相对路径**，在 C 盘检出上解析成 `<cwd>\Users\...` 与产品结果不符（E 盘检出碰巧通过）。改为固定根路径后通过。
- `gui-recall-delivery`：`host.send()` 后固定 `sleep(35)` 等正文，jobs=4 下不够（消息还没组装完就断言）。已改为 8s 有界轮询（断言不变，失守仍超时红），单独连跑 3 次通过；第二次全量仍是它单点红，其余全绿。
- `awareness-scheduler-identity`：第一次运行红在末尾 `fs.rmSync(tmp)` 的 Windows `EPERM`（基线日志同一文件同样红）。原因是 `metaAgent/messageStore` 的模块级邮箱连接缓存仍持有句柄；改为 teardown 前调用已有的 `resetMessageStoreChainsForTest()` 后通过。

**残余风险（本轮不再有自动门禁）**

- 分屏、看板、设置、本机存储、扩展管理、会话提醒、回复建议、输入条、侧栏的**真实布局与像素**只剩组件契约和少量 smoke；拖放、分隔线几何、Gaussian 像素对照、beam 彩色像素占比、材质 alpha、胶囊逐帧高度弹簧改由真机走查承担。
- 首开/重开的逐帧滚动位置（曾抓 165.50px 漂移）不再有 Chromium 断言，仅剩 jsdom 初始布局契约。
- `mapped-worktree-lifecycle` 的延迟借用释放、`worktree-management` 的锁后重试与嵌套 Worker 兜底提交不再有真实 Git 直接断言。

## Git 测试钩子默认关闭

`package.json` 不再含安装钩子的 `prepare`；`npm install` 不设置 `core.hooksPath`。`scripts/install-hooks.mjs` 也拒绝通过 prepare 自动启用。

```bash
npm run hooks:install             # 用户显式选用时启用 pre-commit / pre-merge-commit
npm run hooks:uninstall           # 仅卸载指向 scripts/githooks 的本地设置，保留其他自定义钩子
```

2026-10-05 已卸载本 checkout 原有 `core.hooksPath=scripts/githooks`。显式安装后的 `scripts/gate.mjs` 仍保留：

- `pre-commit`：类型检查 + 暂存清单的日常验证（含 audit 守卫闭包并入；直接改动的暂存测试文件无论档位都会跑——把守卫改红的提交必然被门禁拦下）；代码脏区和暂存区不同时导出**暂存快照**，避免测到工作区半成品。
- `pre-merge-commit`：显式全量；快进合并不产生合并提交，Git 不运行该钩子。
- 读取暂存区的 Git 命令保留索引环境，测试子进程经 `stripGitEnv` 清洗；删除类变更仍传入影响面分析。
- 失败阻断；`mergeIsolate` 仍识别 `gate-failed` 并 abort，已有 `test/merge-hook-gate.mjs` 专项保留。
- 纯文档/本地状态提交放行；可用 `SKIP_TESTS=1` 或 Git `--no-verify` 显式跳过。
- 钩子必须 LF，`test/test-hygiene.mjs` 继续检查 Git 环境、钩子行尾、长计时器、随机端口与分片配对。

不假定本机已配置每晚测试；周期验证仅由用户显式安排，本轮不新增定时任务。

## 类型检查（scripts/typecheck.mjs）

合入回归覆盖真实 Git 合入及候选和目标提交变化（`test/scheduler-integration.mjs`）、调度身份与维度门（`test/review-approval.mjs`）、逐仓冲突（`test/integrate-conflict-report.mjs`）、桌面结果通知（`test/integration-notifications.mjs`）。`test/e2e/workspace-icons.spec.ts` 在工作区设置中编辑、保存并读取隔离准备命令，同时检查旧的合入开关和 IPC 已移除。

`npm run typecheck` 用最多 2 个进程执行四套 `tsc --noEmit`，均开 `incremental`（buildinfo 在 `.tmp/tsbuildinfo/`）；与其他测试入口共用 checkout 互斥：

- `tsconfig.node.json`（主进程/preload/shared）、`tsconfig.web.json`（渲染层）；
- `tsconfig.test.json`（2026-09-28 新增）：`test/unit/**`（主进程用例除外）、`test/e2e/**`、`vitest.config.ts`、`playwright.config.ts`。Vitest/Playwright 执行时只剥类型不检查，接入前测试代码已积累 87 处类型错误（49 个文件）：20 个 spec 的 `import type` 路径多写一层 `../`（运行时被擦除不报错，但类型全塌成 `any`，fixture 形同无类型）、fixture 缺必填字段、mock 签名与真接口脱节、free-canvas 用例还在传已删除的字段。`store-sessions-reconcile.spec.tsx` 靠 `Required<SessionMeta>` 在编译期强制覆盖全字段——之前根本没人编译它，新加的 `escalateBudget` 字段就漏在覆盖外。`test/*.mjs` 是纯 JS，不在类型检查范围。
- `tsconfig.test-node.json`：`test/unit/node-main/**` 的主进程模块用例按 Node 类型检查，并包含主进程依赖的本地类型声明，避免与 DOM 计时器类型混用；Vitest 执行入口与环境不变。

## 覆盖率（npm run test:coverage）

`scripts/test-unit.mjs --coverage --pool=threads` 在三分钟预算与低并发下出 v8 覆盖率（范围 `src/renderer/src/**`、`src/shared/**`，产物 `.tmp/coverage/`，HTML 在 `index.html`），再由 `scripts/coverage-report.mjs [--top N]` 打印「未覆盖清单」：部分覆盖文件按未覆盖分支数排序 + 从未被任何 spec 加载的渲染层文件按行数排序。只量组件单测这一层——`src/shared` 的纯逻辑大多由 `test/*.mjs` 覆盖，那里的 0% 不代表没测。需要 devDependency `@vitest/coverage-v8`（版本与 vitest 对齐）。覆盖率不进门禁，是找测试盲区的工具。

新测试往哪放（写进了 CLAUDE.md 约定）：

- 纯 Node 逻辑（不碰 DOM/React）→ `test/<名>.mjs`，自动进 `npm test`；
- 需要 Vitest 模拟的主进程模块回归 → `test/unit/node-main/<名>.spec.ts`；
- 带 DOM/React/Hook → `test/unit/<名>.spec.tsx`；
- 跨真 app 的回归 → `test/e2e/<名>.spec.ts`；
- 需要活的应用但暂不收编的脚本 → 加进 `test/run.mjs` 的 EXCLUDE（手动跑）。

## 两条硬规则（用户设定，2026-09-14）

1. **修 bug 必须带回归测试**：修复任何 bug 的同一改动里必须补一个能拦截它的用例——复现其触发路径，自查标准是「把修复还原时该用例应转红」。落位按三层分工（见上）；确实无法自动化（依赖真实外部服务、纯视觉验收等）时，必须在对话/journal 里说明原因与人工验证方式，**不得静默豁免**。
2. **UI 交互改动必须带 UI 测试**：新增或修改 UI 的交互行为（状态流转、事件响应、进出场、键盘导航）必须同步新增/更新组件级测试（`test/unit/`；样板 `confirm-dialog.spec.tsx`，桥接用 `helpers/api-mock.ts`）；主进程联动的关键链路补 `test/e2e/`。纯文案与样式 token 替换可豁免。进出场类改动同时受动画规约约束：改 `--dur-*` 须同步 `MOTION` 常量并保住 `motion-presence.spec.tsx`。

> 现行强制力是文档约定（仓库的 AGENTS.md/CLAUDE.md）；将来上 CI 可加 diff 检查（bug 修复类提交必须触碰 test/ 目录）作为机器门禁。

## 组件单测（test/unit/）

- `vitest.config.ts`：jsdom 环境、`globals: true`、只扫 `test/unit/`；渲染层无路径别名（相对导入），无需 alias 配置。`pool: 'vmThreads'`：每个 spec 仍是独立 vm 上下文，但 jsdom 等模块跨文件复用，默认最多 2 个 Worker；保持每文件隔离，不用 `--no-isolate`。部件测试夹具从公共的 `jsdom.virtualConsole` 取得构造器，为每个窗口单独收集脚本错误。
- `test/unit/setup.ts` 每用例重装 `window.api` mock + 挂 renderer 的 i18n 实例 + RTL cleanup。
- **api-mock**（`test/unit/helpers/api-mock.ts`）：Proxy 生成任意 `api.a.b.c()` 的 `vi.fn`，默认 resolve `DEFAULTS` 里 store 启动即解构的形状（sessions.list / workspaces.list / config.get / runtimes.list / notify.list）；`api.on(channel, cb)` 返回真卸载函数，`currentApiMock().emit(channel, payload)` 模拟主进程推送（IPC_EVENT_CHANNELS）；`mockOf('sessions.list')` 断言调用；`override()` 覆盖默认返回。真实契约以 `src/preload/index.ts` 的 `WorkbenchApi` 为准（type-only import，不执行 preload）。 检查全局轻提示的组件用例通过 `helpers/app-tips.tsx` 挂载实际的 `AppTipHost`，历史错误先点击「查看详情」。每例卸载后清除轻提示和计时器。
- 现有样板：`panel-history.spec.tsx`（返回/前进双栈 + 回放抑制窗）、`motion-presence.spec.tsx`（usePresence 进出场契约，MOTION 与 base.css `--dur-*` 对齐的 JS 侧守卫）、`confirm-dialog.spec.tsx`（ui:confirm 事件 → 弹窗 → respondConfirm 回传 → 退场卸载，全链路样板）。
- 假定时器推进触发 setState 时要包 `act(() => { vi.advanceTimersByTime(...) })`（fireEvent 之外的定时器回调 React 不会自动 flush）。

## Electron E2E（test/e2e/）

Electron E2E 优先覆盖真实 preload/IPC 与应用生命周期、系统集成、跨进程或跨设备链路。同一入口、隔离环境和关键边界已有 E2E 时，把相关断言放进那条现有场景。组件状态、失败反馈、规则和存储分支优先在组件或主进程测试枚举，已有 Chromium 视觉专项的布局断言沿用该专项。

| 回归场景 | 当前覆盖 |
| --- | --- |
| 搜索后归档当前会话、确认与失败反馈 | `test/unit/session-archive-selection.spec.tsx`、`test/unit/session-archive-flow.spec.tsx`、`test/session-archive-selection.mjs`，真实归档 IPC 由 `task-worktree-lifecycle.spec.ts` 验证 |
| 空分屏内筛选工作区、创建终端并保持主会话 | `workbench-view-shortcuts.spec.ts` 与 `test/unit/split-content-picker.spec.tsx` |
| 轮次快照显示、持久化与清理 | `test/unit/turn-snapshot-visibility.spec.tsx`、`test/unit/node-main/turn-snapshot-retention-ipc.spec.ts`、`test/turn-changes-retention.mjs`、`test/turn-changes-cleanup.mjs`，真实 Electron 的轮末 Diff IPC 由 `turn-changes.spec.ts` 验证 |
| 全局扩展发布取消、草稿保留与项目作用域直接发布 | `extensions-build-package.spec.ts` 复用同一个隔离应用和 HTTP 工具入口，GUI Worker 审批由 `host-business-confirmations.spec.ts` 验证 |
| 个人符号、工作区图标和隔离准备命令 | `workspace-icons.spec.ts` 共用同一个配置档和一次应用重启 |

- `playwright.config.ts`：`workers: 1`（所有 spec 共享 `.dev-sandbox`）、`retries: 1`、trace `retain-on-failure`。每次命令把产物写到独立的 `test-results/run-<UUID>/`（Git 忽略）。`test/helpers/e2e-artifacts.ts` 根据命令退出状态清理本次默认目录。整轮通过即清理，失败、中断或超时则保留产物。自动清理遇到占用或权限问题会打印路径和错误。
- **启动环境**：子进程 env 一律由 `test/helpers/e2eEnvironment.mjs` 产生（`scripts/test-e2e.mjs` 使用），它注入 `TEST_DEADLINE` / `NODE_ENV_ELECTRON_VITE` 并**剔除宿主泄漏的 `ELECTRON_RUN_AS_NODE`**——带该变量的 shell 里启动 Electron 会退化成 Node，拒绝 Playwright 的 `--inspect=0 --remote-debugging-port=0`（退出码 9，报 `Process failed to launch!`）。`playwright.config.ts` 顶部同样 `delete process.env.ELECTRON_RUN_AS_NODE`，覆盖直跑 `npx playwright test`。回归用例 `test/e2e-environment.mjs`（契约 + 调用点 grep 守卫）。
- 验收截图用 `npm run test:e2e -- test/e2e/<文件>.spec.ts --output .tmp/ui-captures/<验收名>`。显式指定的目录会保留，直跑 `npx playwright test` 也支持该参数。为每次验收指定独立路径，Playwright 会在下次使用同一输出路径时清空它。Playwright 交互 UI 会保留结果供浏览。
- 启动夹具 `test/e2e/fixtures/electron.ts`（worker 级、auto）：
  1. 先跑 `scripts/reset-dev-sandbox.mjs` 还原沙箱基准；
  2. `electron.launch(out/ 构建产物)`：`MUSTER_SANDBOX=1` + `MUSTER_INSTANCE_ID=e2e-<pid>`（Windows AUMID 加实例后缀），并删 `ELECTRON_RENDERER_URL` / `MUSTER_DEVTOOLS_PORT` / `MUSTER_WEB_PORT`（避免外部 dev 实例干扰；网关 7950 占用时动态端口）；
  3. 等 `.app-shell` 出现（渲染层水合以 `app:boot:wait` 放行为前提）；
  4. 收集渲染层 console error/warning 与 pageerror（过滤未打包态 Electron 自带的 CSP 安全告警）；
  5. 结束 `app.close()` 优雅退出，超时兜底 `taskkill /T /F` 杀进程树（该 app 关闭=最小化到托盘，且 pty shell 是子进程）。
- `mockLlm` 夹具（懒加载，只有用到的 spec 才拉起）：spawn `test/mock-llm.mjs`（18034）；端口已被占用时复用外部实例不负责停。
- 演示旋钮（给人看的时候用）：`PW_CONFIRM_PAUSE_MS=2500`（确认框点击前驻留，chat-guard）、`PW_LINGER_MS=3000`（关 app 前驻留）。注意 `electron.launch` 不支持 slowMo（playwright 1.63 静默忽略，勿再试）。
- 现有 spec：`smoke.spec.ts`（骨架渲染 + preload 桥 + console 零错误）、`demo-replay.spec.ts`（普通启动保留开发沙箱和三个演示工作区）、`sandbox-fixture.spec.ts`（实际切换工作区、Git 分支、媒体、会话状态和 IPC 重置）、`chat-guard.spec.ts`（Agent 管线 + 危险操作确认门，收编 e2e.mjs）、`mobile-approval.spec.ts`（T5.6 GUI 审批卡 → respondApproval，与手机 L3 同卡）、`notify-bus.spec.ts`（通知总线）、`github-pr.spec.ts`（真实应用、Git 和 IPC，模拟 GitHub App 登录及确认发布评审）。原 `file-trigger.spec.ts`（file 事件触发 e2e）已随定时任务简化、file/webhook/phase 事件触发退役（2026-11-02）一并移除，定时任务现行验收见 `test/prompt-tasks-*.mjs`。
- 断言经 `page.evaluate(() => window.api.xxx())` 走真 preload 桥；弹窗交互用 locator（`.confirm-modal`——注意 ConfirmDialog 与 AppConfirmDialog 共用该类名）。
- **契约时效**：收编时发现 e2e.mjs 三处过时契约——`.columns` 布局类已不存在；toolCall 取消语义从 `status:'cancelled'` 改为结果载荷 `{ok:false,cancelled:true}`；toolCall.result 是 `{content:[{type:'text',text:'<内层JSON>'}]}` 两层信封。收编旧脚本时先对照现行为再断言。

### 已知边界

- E2E 依赖本机装有 Worker CLI（claude-code 等）——chat-guard 的终端会话用例在无 CLI 的机器上会失败；上 CI 时需预装或打标跳过。
- `chat-guard` 的确认路径会真实创建主进程内部调度任务（不再写 schtasks），afterAll 按名字兜底清理。
- Windows 上杀软/索引器可能短暂锁住沙箱新写文件：`sandbox:reset` 已改为先停 fs watcher + `fs.promises.rm({maxRetries})` 预清理（见下「升级时顺手修掉的真 bug」）。

## GitHub Actions 发布矩阵

`.github/workflows/release-quality.yml` 在 Windows、Ubuntu 和 macOS hosted runners 上执行日常测试、类型检查和构建。打包阶段按目标准备并校验固定版本 Cua 驱动。Windows 打包使用搭载 Visual Studio 2022 的 `windows-2022`，供固定版本的 node-gyp 重建 node-pty。macOS x64 使用 `macos-15-intel`，arm64 使用 `macos-15`。打包生成 Windows NSIS、macOS 双架构 DMG 和更新 ZIP、Linux AppImage/deb。CI 将安装器和解包应用一起封装为 tar artifact，保留可执行位和符号链接。Linux smoke 分别通过 Xvfb 覆盖 X11，通过 headless Weston 覆盖 Wayland。`npm run test:packaged-smoke` 使用 Playwright Electron 启动实际产物，检查窗口、IPC、boot failure 和优雅关闭，并验证解包后的扩展 Worker 能完成启动握手。

PR 和 `main` 推送自动运行质量检查。工作分支通过 PR 触发质量检查，也可以在 Actions → `release-quality` → Run workflow 选中目标分支并勾选 `Run quality checks only`。公开仓的安装包通过手动运行验证。私有维护仓的 `main` 推送在质量检查通过后也会继续打包和冒烟。

手动运行默认打包、验证 macOS 双架构和 Linux 升级、冒烟并生成 `packaged-verification-*` 和 `verification-manifest`。完成安装包分发范围及许可证验收后，可在 `main` 上勾选 `Build release artifacts (main only)` 并关闭 `Run quality checks only`，进入正式发布验证。Windows 默认使用 `signed` 并检查签名凭据。选择 `unsigned` 时校验 NSIS 安装包为未签名，且应用内更新配置省略 `publisherName`。macOS 默认使用 `self-signed`，核对证书指纹和应用指定要求。选择 `developer-id` 时检查签名、公证凭据及公证票据。macOS 升级夹具在验证档使用临时自签名，在正式发布档使用对应的发布证书。[发布签名配置](auto-update.md#发布到-github)

发布清单阶段独立解包各目标，校验更新资产并生成合并后的 `latest-mac.yml`、Windows 和 Linux 更新元数据，以及 `release-manifest.json`。构建步骤使用 `--publish never` 并通过 Actions artifacts 交付。显式开启 `publish_release` 时，额外的发布任务从同一次运行取得校验后的资产，上传到 Release 草稿，核对大小、摘要和标签后再公开。普通质量和打包运行保留工件供检查。 [发版手册](release-process.md) · [GitHub 工件访问规则](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)

升级测试使用本地 GitHub Releases 夹具和实际打包的两个 Electron 版本，检查下载、安装和重新启动的版本。Linux deb 在一次性 runner 内通过真实包管理器安装。系统授权窗口及 Wayland 桌面升级另在发布测试机验证。[自动更新验收](auto-update.md#升级验证)

Actions 结果用于确认对应 runner 已执行，GPU、真实用户桌面、硬件驱动和系统输入法仍需在发布记录中单独标记。

[dev-feedback](../../.github/workflows/dev-feedback.yml) 在推送 dev 并触及桌面源码、共享协议、测试或相关配置时提供 Linux 快速反馈。同分支的新推送会取消旧任务。按推送前的 SHA 预览影响范围并写入 Actions 摘要，再独立执行源码循环依赖、选测规则、Web 参数、冷会话、会话保存和面板控制的固定回归。这个任务不打包，不发布，不用于替代三平台质量检查。

PR 和 `main` 推送先由 `scripts/ci-test-scope.mjs` 比对 PR 合并基线或推送前的提交与检出的 HEAD，再按下表启动检查。删除会计入原路径，改名会计入两条路径。只有说明文档改动时，工作流只运行轻量的范围判断。

| 变更 | 触发的检查 |
| --- | --- |
| 桌面源码、根依赖、桌面构建或测试 | Windows、macOS、Linux 的有界测试、类型检查和构建 |
| `apps/mobile/` 的代码、依赖、测试或资产 | 手机 Jest、类型检查和 Android 工具回归。Jest 使用 React Native 测试环境的 `fetch` |
| `apps/mobile-signaling/` 的代码、依赖或测试 | 信令单测和类型检查 |
| 共享 Markdown 代码、工作区图标或 `build/icon.png` | 桌面和手机 |
| `packages/mobile-protocol/` 或共用 CI 范围配置 | 桌面、手机和信令 |

首推或基线不可用时，CI 启动三组检查，桌面使用有界冒烟。手动运行的 `Run quality checks only` 会检查三组，手动桌面打包和发布沿用桌面质量门禁。手机 CI 只安装 `apps/mobile` 的依赖。Jest 在转换共享协议时也从这个目录解析 Babel 运行时。Android 工具回归使用 JDK 17，覆盖更新、启动图标和真机验收脚本夹具。系统手势、安装和连接体验仍由真机验收覆盖。

选中桌面后，日常测试继续用同一基线按依赖取样，离线阶段和组件测试共用 90 秒。超过 6 个组件 spec 直接改动时，GitHub Actions 为离线阶段分配 420 秒，再按每批最多 64 个 spec 的顺序运行已选中的组件测试，每批 175 秒。任一批失败或超时会使检查失败。直接改动的视觉测试会并入日常测试，所以质量检查在 `npm ci` 之后、`npm test` 之前安装当前 Playwright 版本对应的 Chromium Headless Shell。Linux 安装浏览器所需的系统依赖，并在 Xvfb 下运行测试以提供 Electron 夹具所需的显示服务。

质量检查、打包、冒烟、清单和 PR 审查草稿均通过 `setup-node` 配置 Node.js 24。工作流引用的 checkout、setup-node 和工件 Actions 也声明 Node.js 24 运行时。打包应用启动时使用 Electron 自带的运行时。`test/packaging-file-filters.mjs` 检查 CI 的 Node.js 版本、Actions 兼容版本，以及浏览器安装步骤的顺序和平台条件。

CI 类型检查步骤用 `NODE_OPTIONS=--max-old-space-size=4096` 为冷缓存编译提供足够的 Node 堆空间，仍沿用类型检查的时间预算和并发限制。各 packaged smoke 步骤通过步骤级 `env` 将 `runner.temp` 下的隔离 profile 交给冒烟脚本，失败时保留 profile 供诊断 artifact 收集。Linux 两种桌面会话分别设置 `XDG_SESSION_TYPE=x11` 和 `XDG_SESSION_TYPE=wayland`，让 Electron 选择 Xvfb 或 Weston 对应的 Ozone 后端。Wayland 步骤为 Weston 创建独立的 `XDG_RUNTIME_DIR`，失败诊断包括 Weston 日志。`test/packaging-file-filters.mjs` 检查堆设置、冒烟入口的作用域和 Linux 后端选择。

## 手动脚本收编 backlog

`test/run.mjs` EXCLUDE 里的脚本按价值逐步收编进 `test/e2e/`：

| 脚本 | 内容 | 状态 |
|------|------|------|
| ui-sandbox.mjs | `npm run test:ui` 重置开发沙箱，离线验证实际种子、媒体格式和模板内容 | 真实应用路径见 `demo-replay` 和 `sandbox-fixture` |
| e2e2.mjs | 手工 CDP 自测：多终端存活隔离、restartConversation 代理、邮箱存信、不自动输入正文、状态胶囊 | 待收编；需要单独启动 CDP9222/mock18034，本轮仅语法校验；当前自动化邮箱主链见 subagent-role-avatar.spec.ts |
| theme-ui-verify.mjs | 主题切换流程 | 待收编 |
| gui-chat-cdp.mjs / preview-cdp.mjs / browser-cdp-smoke.mjs | dev 实例 + 指定 devtools 端口（9333/9334） | 待收编（改走构建产物启动即可去掉端口约定） |
| web-access.mjs / web-mobile.mjs | 网关 + 手机表面（自带 build+launch，自包含） | 待收编（可平移为 playwright spec，浏览器侧用系统 Chrome） |
| terminal-raster-smoke.mjs | 离屏 Electron 终端栅格化 PNG 冒烟 | 待评估 |

## 升级时顺手修掉的真 bug（E2E 首跑即拦下）

1. **「一键沙箱重置」在 Windows 运行态静默失败**：`sandbox:reset` 只杀 pty 不停 fs watcher，recursive `fs.watch` 句柄锁住工作区目录 → 还原 `rmSync` EPERM 被 catch 吞掉、照样返回 `{ok:true}`，且半删除残留工作区。修复（ipc/workspaces.ts + devSandbox.ts）：reset 前停 watcher + `fs.promises.rm({maxRetries:10})` 预清理；模板还原失败显式返回 `ok:false`；预清理前先关记忆库 SQLite（WAL 句柄同样锁工作区文件），预清理挂 30s 看门狗——卡死显式报错 `{ok:false}`，不再静默挂死。
2. **automations.create 缺 schedule 参数时裸 TypeError**（capabilities/hosts/services.ts）：补显式校验与可读错误（词条已进 en.ts）。
3. e2e.mjs 旧断言编码的过时契约（见上「契约时效」）——收编版按现行契约重写。

## 并行化时顺手修掉的真 bug（2026-09-16）

**`extensions-tool-registry.mjs` 空转 60 秒**：用例 8 用 `setTimeout(() => r(1), 60_000)` 造一个「比超时更慢的底层任务」，断言 1ms 就通过了，但这个定时器句柄把 Node 事件循环吊住，进程打印完 `ok` 还要干等 60 秒才退出——一个文件吃掉全套 221s 里的 60s。修复：给它 `.unref()`；又因 `withTimeout` 内部的超时定时器本身也是 unref 的（`dynamicTools.ts:358`），两个都 unref 后事件循环会空掉、进程在 race 落定前就退出，故补一个 ref 住的 `keepAlive` 定时器并在断言后 `clearTimeout`。60.4s → 1.4s。

回归守卫 `test/test-hygiene.mjs`（测试的测试，两条不变量）：

1. 默认套件里 `setTimeout(..., ≥10s)` 必须 `.unref()` 或被 `clearTimeout`——直接拦上面这个 bug（还原修复即转红）；
2. 默认套件里不得 `listen(<固定端口>)`——守住并行化依赖的端口隔离前提。

实现上用括号配对扫描定位 `setTimeout` 实参，而不是惰性正则：回调里出现 `setTimeout(r, ms)` 这种非字面量 delay 时，`[\s\S]*?` 会跨行吃到文件后面某个数字上，报出根本不存在的违规。注释在扫描前剥掉（换成等量换行保住行号），否则文档里的示例代码会自触发。

## 不在本期范围

- CI（GitHub Actions windows-latest 可跑 `npm run test:full -- --full` + E2E 冒烟子集，chat-guard 需预装 Worker CLI）；
- 存量 119 个 `.mjs` 迁移 Vitest（双轨制，零迁移）。

设计文档：plans/implemented/testing-upgrade-plan.md

## 设计初衷（2026-10-26 与用户定稿）

> 依据 campaign-intent-drafts/D10-D14.md 草案定稿（用户 2026-10-26「不抽查直接定稿」）；歧义点处置：22 项卡片决策＋长尾按草案推荐，明细见专项账本「意图定稿决策」节。

- 为谁/什么场景：三层测试地图（离线 run.mjs/Vitest 组件/Playwright E2E）+ 日常有界验证（55s 预算、并发 2、同 checkout 互斥、AI 请求自动降级日常档）。
- 为什么这样设计：真实 Git/浏览器视觉/静态审计移出默认档（单文件 7 分钟教训）；依赖分析选范围+冒烟兜底、超时非零退出不报完整覆盖；Git 测试钩子默认关闭显式选用；两条硬规则（修 bug 带回归测试/UI 交互改动带 UI 测试，不得静默豁免）为用户设定；test-hygiene 守测试卫生（长定时器 unref/禁固定端口）。
- 明确不做：不上 CI（本期范围外）；存量 .mjs 不迁移 Vitest（双轨零迁移）；不假定每晚定时兜底。
- 2026-10-25 更新：audit 静态守卫按改动闭包有限并回默认档，直接修改的测试文件无论档位必跑（`npm test` 与提交门禁走同一 `--changed-files` 通道）；真实 Git/浏览器视觉仍为专项，不上 CI 与「一分钟日常」目标不变。
- 歧义点：CI——A=长期不上（单人+AI 工作流下本地互斥+可选钩子+硬规则已够；windows-latest E2E 需预装 Worker CLI，维护成本高）／B=试点 windows-latest 冒烟子集（smoke+纯逻辑，不含 chat-guard）。推荐 A，团队化/多机协作时再升 B。
