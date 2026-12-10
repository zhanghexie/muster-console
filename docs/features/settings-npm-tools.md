# 设置页 npm 工具安装与更新

## 入口和职责

进入「设置 → Harness 接入 → 全部支持」，选择引擎并打开「通用 → npm 安装与更新」。有 npm 分发声明的条目显示本机安装状态、已安装版本、npm registry 的 `latest` 版本及安装位置。聊天与原生终端在同一产品下共用这组操作。首次打开详情读取版本，「检查版本」重新探测。安装和更新由用户点击触发，成功后重新读取本机 Harness 可用性。

`src/shared/harnessCatalog.ts` 登记 Claude Code、Codex、OpenCode、Gemini CLI、Kimi Code、Grok Build、DeepSeek、Command Code、Cline、Kilo Code、GitHub Copilot CLI、外部 Pi、Oh My Pi、MiniMax Code 和 Qwen Code 的 npm 包。内置 CodeBuddy Code 与获批的自定义 Runtime Manifest 可通过可选 `npmPackage` 声明同一能力。内置 Muster Core 随工作台分发。条目没有 npm 声明时沿用原来的发现和安装指引。

## 路径与版本

- 主进程复用已有登录 PATH 和具体引擎的本机程序发现。用户的 npm 提供全局 prefix 与离线配置；工作台的开发依赖目录不参与 PATH 探测。用全局布局、软件包元数据和启动程序归属核对正在使用的安装。已有 npm 安装沿用其原 prefix；新安装沿用 npm 当前配置的 prefix。多个候选无法确定归属时，界面显示冲突及处理方式。
- macOS 和 Linux 的包目录是 `<prefix>/lib/node_modules`，入口在 `<prefix>/bin`。Windows 的包目录是 `<prefix>\\node_modules`，入口在 prefix 根目录。Windows 的 npm.exe 直接执行，npm.cmd 和 npm.bat 通过既有 cmd.exe 参数包装运行，支持路径空格。批处理无法安全接收的路径字符在界面提示原安装方式。Linux 的 X11 和 Wayland 共用同一进程与文件系统适配。
- 用户通过独立安装器、其他包管理器、链接或桌面应用资源安装的程序，显示实际程序位置。版本只能从已验证的 npm 软件包元数据读取，无法读取时显示降级状态。工作台没有另设可写 npm 安装目录。Oh My Pi 的 npm 分发仍需本机可用的 Bun。各引擎的 Node.js、身份验证与协议要求以原生安装指南和独立预检为准。
- 最新版本通过用户 npm 的 registry 配置读取。每次查询使用临时空缓存，避免断网时把旧缓存当作在线版本。npm 未安装或配置离线时保留已知的本机安装证据。已安装版本与 `latest` 按 SemVer 比较，包括预发布版本；相同或更高时动作禁用。

## 调用与状态

| 文件 | 职责 |
| --- | --- |
| `src/renderer/src/components/settings/WorkerPane.tsx`、`RuntimeNpmTool.tsx` | 选择条目，展示版本与路径，响应安装、更新、检查和日志 |
| `src/main/ipc/runtimeNpmTools.ts`、`src/preload/index.ts` | 桌面设置 IPC `runtimes:npmStatus`、`runtimes:npmApply` 和 `runtimes:npmProgress` |
| `src/main/runtime/npmTools.ts`、`npmPlatform.ts` | 解析受信声明，校验版本及安装归属，执行用户 npm 并验证结果 |
| `src/shared/runtimeManifest.ts`、`runtimeNpmTools.ts` | 声明和 IPC 数据类型 |

渲染层传入登记身份、动作和界面所见的版本及 prefix。主进程根据受信目录得出包名，对注册、当前安装和 registry 再检查。核对通过后，仅向原 prefix 执行指定版本的 `npm install --global --prefix`。每次只执行一个写操作。切换详情不会打断已启动的操作，阶段、输出和结果可在原详情中读取。

npm 进程以桌面用户权限执行并保留用户的 registry 及生命周期脚本配置。权限与网络提示优先采用 npm 的最终错误，清理阶段的警告保留在执行日志。进程退出后重新读取版本和 npm 启动程序，验证通过才显示成功。用户配置的全局 prefix 下，缺少 `package.json` 的普通软件包目录可由 npm 在原处重试安装。检测仍会阻止接管外部启动程序、链接、无效元数据或归属不明的其他 prefix。批处理进程或子进程是否退出无法确认时，界面提示先结束进程并重启。操作日志只在进程内保存有限尾部，凭据会脱敏。

`npmPackage` 接受 npm 包名或作用域包名。自定义条目先按现有注册合同解析已安装的命令并通过桌面确认，再获得设置页安装或更新能力。旧声明可继续读取。安装和更新属于桌面 IPC，`host.runtimes.run` 继续用于声明和只读预检。

## 验证

- `test/runtime-npm-tools.mjs` 模拟三平台的目录、命令、权限及 registry 错误，覆盖不同 prefix、并发、进程结果和降级保护。
- `test/runtime-manifest.mjs` 核对字段校验、审批内容和持久化。`test/unit/runtime-npm-tool.spec.tsx` 覆盖键盘、前台进度、安装、更新、最新、权限、失败与离线状态。
- `test/e2e/settings-npm-tools.spec.ts` 启动真实 Electron，从设置点击到主进程启动临时 PATH 上的 npm 夹具，验证失败残留可在原 prefix 重试、安装与更新回显，以及主题截图。夹具只向临时目录写入。
