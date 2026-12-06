# 扩展创作接口

宿主协议指向安装的 `~/.muster/skills/muster-extensions/SKILL.md`。新工作区只创建扩展目录，已有工作区初始化时会清理仍与已知生成模板一致的旧说明。

使用 host.extensions.run({ action, params }) 管理扩展草稿与本机发布。宿主绑定当前工作区、项目、源码根和草稿所有者，扩展不能伪造这些身份。

## 清单

扩展清单是包根目录的 `extension.json`。必填 `id`、`name`、`scope`、`surface`、`permissions`。`id` 与草稿 ID 对应的包名一致。项目包用创作接口返回的 `project` 绑定。全局包位于应用 profile 的 `extensions/global/<id>`，项目包位于当前项目的 `.muster/extensions/<id>`。清单示例和完整创作步骤见 [muster-extensions 技能](../../resources/skills/muster-extensions/SKILL.md#package-manifest)。

`icon` 和 `surface.icon` 可以使用 `builtin-extension:<id>` 选择宿主内置的 128 个系统风格图标，例如 `builtin-extension:calendar`、`builtin-extension:terminal`。完整目录见 [扩展内置图标](extension-icons.md)。旧版 emoji 或不超过 4 个字符的短字仍可读取，新增扩展应优先使用内置 ID。

sidebar 扩展必须声明 `domain`。需要宿主助手协作时，可声明 `agent`，并申请 `agent.state`、`agent.commands` 和 `agent.mcp` 中对应的权限。自带 LLM 交互的面板按需声明 `models` 权限。toolbar 扩展声明 `commands` 与 `commandEntry`，每条命令由 `{ id, title, handler }` 定义。`domain` 和 `agent` 只适用于 sidebar。

扩展面板通过 ../__sdk__/sdk.js 和 ../__sdk__/theme.css 接入宿主。

## 人和 AI 共用领域

domain.mjs 导出 createDomainRuntime()，提供 getSnapshot、query、execute、subscribe 和可选的 close。声明 agent 时，主界面与 Pi Agent 使用同一个实例，人的点击不会自动转成模型消息。Agent 在需要时通过 state.snapshot、query 工具读取当前状态，再通过声明的 command 改变状态。

DomainRuntime 和 toolbar command 在宿主管理的独立进程中执行。代码应使用可取消的异步操作，避免同步大 IO 和无限计算。宿主负责进程回收和请求取消，并为 DomainRuntime 提供版本检查、实例级串行化和危险命令确认。

## 顶栏命令

`commandEntry` 模块导出 `createCommandRuntime({ broker })`，也可使用默认导出。工厂返回带 `execute({ command, args, context })` 的对象。`command` 是清单中的 `handler`，`context` 提供 `workspaceId`、`extensionId`、`scope`、绑定时的 `sourceRootId`、`requestId` 和 `signal`。宿主从当前工作区绑定注入项目绝对路径 `sourceRoot`，并在有源根版本时提供 `rootsRevision`。

命令 worker 的 cwd 是扩展包目录，包内相对路径可以继续按原方式使用。读取项目文件时用 `context.sourceRoot` 拼出绝对路径，例如 `path.join(context.sourceRoot, 'package.json')`。

「一键打包」是绑定仓库根目录的项目扩展。它通过 `surface.command` 声明单个顶栏按钮，使用 `host.ask` 收集版本、目标平台和执行确认，再向绑定项目的可见终端提交命令。通过 `host.extensions.run` 创建项目草稿并校验发布，安装副本位于项目的 `.muster/extensions/build-package`。[一键打包使用说明](../../resources/extensions/build-package/README.md)

## 草稿、发布和运行

创作技能要求先确认权限、数据来源和外发去向。提交前检查包内文件和资源入口，并用测试数据验证安装后的主流程及一个相关的拒绝场景。

依次调用 `inspect`、`create`、多次 `write`、`submit`。更新已有包时，将 `list` 返回的指纹作为 `expectedFingerprint`。`list` 返回全局、项目和问题的有界摘要，支持按 `id`、`scope` 筛选，以及按 `nextOffset` 续读。管理页面仍读取完整清单。

`submit` 校验清单、声明入口和代码语法。全局包首次发布及更新都要在桌面确认整包指纹，Worker 自动权限模式同样适用。确认后复核草稿指纹、项目绑定和安装基线。宿主原子发布目标目录并保留 `data/`、`cache/`、`.git/`，再由 package catalog 扫描登记。工作区从扩展管理启用所需版本。用户从顶栏运行 toolbar 命令，领域命令经 DomainRuntime 执行。

回执包含 `status`、`scope`、`fingerprint` 和 `confirmation`。全局包取得确认时标记 `user-confirmed`，带对应的 `approvalId`。拒绝或确认不可用时返回 `cancelled` 与 `not-obtained`，草稿可以继续编辑。确认前发现草稿已失效时，回执为 `stale` 与 `not-requested`。项目包的确认状态为 `not-required`。`test/e2e/host-business-confirmations.spec.ts` 核对 GUI Worker 自动权限和手动「标准」模式下的桌面确认、回执与实际文件。

`discardDraft` 清理调用者拥有的草稿，安装包独立管理。`uninstall` 接受全局本地包的 `id` 和 `expectedFingerprint`，在桌面确认后复核当前包和所有工作区的运行状态，将停用的包移到系统回收站。先通过扩展管理停用活跃包。中心版本通过扩展中心卸载。

## 扩展中心与本地开发的分工

扩展中心通过 Cloudflare 分发官方 GitHub 索引与固定到提交的版本包，GitHub Raw 提供联网回退。客户端校验摘要、包指纹、清单身份和宿主兼容性。官方分发和运行授权见 [扩展中心与工作区激活](extension-center.md)。开发态源码变化通过指纹重新验证和 reload 生效。

创作接口管理草稿与本机发布。安装管理负责中心安装、本地安装、更新、卸载和工作区激活。配置发布服务的桌面端可从全局本地扩展选择「提交到扩展中心」，走 GitHub 授权、上传和候选登记。发布身份、试装和审批由 [扩展中心发布服务](extension-center.md#投稿审核和试装) 管理。

声明 agent 的面板底栏提供 AI 开关。隐藏侧栏后同一会话可在后台继续运行。Skill、system prompt 和 MCP descriptor 由 manifest 声明并按扩展实例挂载。省略 agent 的面板仍可调用 ma.agent.domain 和权限允许的模型及数据接口。

## 宿主工具、可见终端和平台

在清单 `permissions` 声明 `hostTools` 后，面板用 `ma.tool(name, args)`，DomainRuntime 和顶栏命令用 `await broker('tool', [name, args], context)`。顶栏命令传入当前 `execute` 收到的 `context`。缺少 `hostTools` 时，调用返回 `Extension did not declare hostTools permission`。能力管理的「扩展」筛选可查询公开工具名，参数与 Worker 工具面共用，域动作用法见相应宿主技能。

`host.ui.notify`、邮箱读取、当前会话状态、后台任务和 REPL 等依赖调用者身份的工具要求扩展拥有自己的侧栏 Agent。当前回合和审批要求由宿主按实际动作判定。

`host.terminal.create` 创建绑定当前工作区和源根的普通 Shell。`host.terminal.write` 要求同一工作区的 `sessionId`，写入成功表示终端已收到输入。完整绑定和工具范围见 [扩展宿主工具](extensions.md#扩展宿主工具与终端边界)。

DomainRuntime、toolbar command 和 native 入口具有本机权限，worker 进程隔离不是操作系统沙箱。Windows、macOS、Linux 使用同一套扩展合同，进程与 Shell 差异由宿主适配层处理。平台能力缺失时必须明确报错。

制作作品库时按 `~/.muster/skills/muster-extensions/SKILL.md` 的 “Building a project artifact workflow” 接入草稿、技能资源、作品引用和浏览器预览。
