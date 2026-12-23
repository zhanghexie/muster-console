# 桌面端、手机端与信令服务依赖升级

2026-12-19，以 Pi 已升级到 1.10.0 的工作树为基线。桌面端升级 50 项直接依赖，另将构建脚本直接导入的 `esbuild` 声明为开发依赖。手机端升级 2 项，信令服务升级 4 项。各项目分别计数，完整版本见对应的 `package-lock.json`。

## 选择与兼容性

| 范围 | 锁定版本变化 | 验证重点 |
| --- | --- | --- |
| 桌面运行时 | [Electron](https://releases.electronjs.org/release/v43.10.1) 43.7.0 → 43.10.1，Playwright 与 playwright-core 1.63.0 → 1.66.1 | 真实 webview、下载、录制与回放。固定测试截图的 sRGB 配置，修复缩放屏录制回执带小数的问题 |
| 智能体 | [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk-typescript/releases/tag/v0.3.353) 0.3.272 → 0.3.353，Anthropic SDK 0.123.0 → 0.129.0，MCP SDK 1.32.2 → 1.32.3 | Claude 的权限回执使用实际模式，旧宿主仍可通过状态事件确认。两项 Pi 直接依赖固定 1.10.0，已验证插话、工具回传和上下文恢复 |
| 消息和网络 | 飞书 Node SDK 1.73.0 → 1.78.0，ws 8.21.3 → 8.23.4，undici 7.30.2 → 7.30.5 | 保留飞书 SDK 的错误监听，补充握手超时回收和并发连接保护。同步更新邮件、钉钉和 QQ 依赖 |
| 构建与测试 | [electron-vite](https://electron-vite.org/guide/migration) 2 → 5，Vite 5.4.21 → 7.3.8，[Vitest](https://v4.vitest.dev/guide/migration.html) 3.2.7 → 4.1.12 | 沿用 Rollup。主进程内联 yaml，外置原生 canvas，preload 使用默认外置。保留 CommonJS 入口与 Pi 的动态导入 |
| 打包与原生模块 | electron-builder 26.15.3 → 26.18.0，electron-updater 6.8.9 → 6.8.11，@electron/rebuild 3.7.2 → 4.2.1 | 移除 node-gyp 的 Git SSH 安装依赖。核对 node-pty 预编译和源码重建，以及 sharp、koffi 加载 |
| 手机与信令 | @noble/hashes 2.4.0 → 2.5.1，pele 1.9.0 → 1.13.0，Wrangler 4.170.0 → 4.176.0，Miniflare 转稳定版，ws 8.21.1 → 8.23.4 | 手机沿用 Expo 56 和 React Native 0.85。Wrangler 和 Miniflare 需要 Node.js 22.19.0 或更高版本 |

## npm 审计

使用 npm 官方 registry 对三个锁文件分别运行 `npm audit --package-lock-only` 和 `--omit=dev`。下表为当日 npm 报告的受影响包计数，同一漏洞可能通过多个上游包重复计入。生产依赖口径也不能直接推断安装包中的可达路径。

| 项目 | 含开发依赖，升级前 → 后 | 严重 / 高危，升级前 → 后 | 升级后排除开发依赖 |
| --- | --- | --- | --- |
| 桌面 | 43 → 16 | 4 / 8 → 0 / 1 | 4 低危，均来自 KaTeX 依赖链 |
| 手机 | 37 → 37 | 0 / 3 → 0 / 3 | 3 高危、15 中危、3 低危 |
| 信令 | 3 → 0 | 0 / 3 → 0 / 0 | 0 |

- Pi 的 minimatch 和 semver、构建与更新组件的 semver 7，以及 refractor 的 PrismJS 使用限定范围的覆盖。上游支持修复版后移除对应覆盖，再检查 `npm ls semver prismjs minimatch --all`。参见 [semver 公告](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) 和 [PrismJS 公告](https://github.com/advisories/GHSA-x7hr-w5r2-h6wg)。
- 桌面剩余高危来自 node-gyp 和 app-builder-lib 引用的 tar 7.5.24。两者都声明 7.x，node-gyp 下载头文件时依赖 Node 流。[tar 8 迁移说明](https://github.com/isaacs/node-tar/blob/main/CHANGELOG.md)列出了流接口变更。跟进打包链的兼容版本，暂不跨主版本覆盖。
- 手机的三个高危条目为 expo、@expo/cli 和 zod，根源是 [Zod 集合验证内存耗尽](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)。Expo 56 的 CLI 依赖 Zod 3，修复版属于 4.x。下一步按 [Expo 升级流程](https://docs.expo.dev/workflow/upgrading-expo-sdk-walkthrough/)逐代迁移并验证相机、WebRTC、配对和升级安装，随后复审。
- 另行安排 React 19、TypeScript 7、Electron 跨主版本和 Baileys 会话迁移。当前 xterm beta 比 npm 的稳定标签新，避免批量降级。

## 验证范围

macOS arm64 通过四组 TypeScript 检查、日常选测、定向离线测试、23 组组件测试（202 项）、Pi 与 Pi GUI 的本地 MCP 往返、Electron SQLite Worker 和六条 Electron 端到端测试。端到端覆盖调度发送队列、Core 上下文、模型推理配置、内置浏览器、Channel 权限和飞书旧消息迁移。飞书连接测试使用本地未完成握手的 TCP 服务，模型回放和本地服务不消耗外部模型调用。

开发机默认 Node.js 24.14.0 低于 jsdom 30 的要求，安装提示 `EBADENGINE`。另用已校验的临时 Node.js 24.24.0 验证严格引擎检查下的安装模拟、四组类型检查、组件测试、定向回归和渠道端到端测试。未切换系统默认版本。

手机端通过类型检查与 245 项连接、缓存等测试。信令服务通过类型检查、8 项本地测试和 Wrangler 试构建。三个项目均在临时目录执行 Windows、macOS、Linux 的 x64 和 arm64 锁文件安装模拟，使用 `npm ci --dry-run --ignore-scripts`。未做 Windows、Linux、iOS、Android 真机验收，未使用外部账号联调，未运行全量测试、生成发行安装包或部署服务。
