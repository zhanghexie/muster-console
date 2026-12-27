---
doc_type: plan
status: partially_implemented
---

# 可维护性改进与验收

目标是让下一位维护者能找到一条规则，只改负责它的模块，改错时从日常检查里得到明确提示，并能独立撤回这次改动。先做选测和 Web 文件审阅，再拆交付决策。其余大文件等对应需求出现时逐项处理。

[工程质量复审](../audits/engineering-quality-2026-12-26.md)记录了早期基线。同轮更正复用旧回执的问题已在 `425a5906` 修复。第 1、2 项已在 `7717ef3d` 基础上实施并定向验证。第 3、4 项仍在计划中，未改动交付服务或设置页。

## 10 分怎样验收

这是建议的内部评分表。每格 1 分，同一行两项可以分别验收。首次复查用看板到期、同轮更正、Web 文件审阅、交付保存失败、设置草稿这五个场景。每个格子都要在适用场景中有证据才计分。缺少证据标记为待验证，报告同时列出抽查范围。

| 维度 | 第 1 分 | 第 2 分 |
| --- | --- | --- |
| 交接 | 从功能索引能定位规则、调用方和测试 | 非原作者能按文档独立复现边界条件，指出需要改的代码与验证命令 |
| 修改范围 | 同一判断只有一个实现，调用方只负责各自的输入和展示 | 改一条已有规则能用最小输入独立测试，无需启动 Electron、连接模型或构造整个服务 |
| 跨端契约 | 共享接口的通道和参数由同一处定义，明确哪些端可用 | 两端实际发送的数据经过接收函数，对成功、过期和拒绝场景都有断言 |
| 回归保护 | 只改业务源码也会选中对应回归，多文件改动时保留关键用例 | 在副本中故意改错一条规则，日常检查因预期断言失败，恢复后通过 |
| 恢复与回退 | 保存失败、取消或重启后，状态和通知符合约定 | 结构调整可单独撤回，重放原用例仍通过，持久化数据和接口保持兼容 |

每次复查加入近期真实改动，轮换抽查模块，保留已发生过的故障用例。记录提交、场景、实际改动的业务模块、选测结果和失败断言。连续两批都能拿满分，才称这些路径稳定达标。抽样成绩只对列明的范围有效。

## 1. 让源码改动自动触发已有测试（已实施）

[依赖分析](../../test/helpers/impact.mjs)追踪测试与本地夹具中的静态引用，处理循环和共享依赖。直接引用改动源码的测试优先于间接命中。[关键回归表](../../test/helpers/profiles.mjs)在抽样前保留下表用例，重叠的测试只执行一次。详见[测试体系](../features/testing.md)与[选测自测](../../test/impact-select.mjs)。

| 改动路径 | 必跑的离线测试 |
| --- | --- |
| `src/shared/boardNext.ts` | `board-next.mjs` |
| `src/main/tasks/deliveryReturn.ts` | `delivery-board.mjs`、`delivery-checks.mjs` |
| `src/main/tasks/deliveryRounds.ts` | `delivery-board.mjs`、`delivery-rounds.mjs`、`delivery-gui-binding.mjs` |

复核时只在清单里写生产路径，每行一个仓库相对路径。用 `node test/run.mjs --changed-files <清单> --list` 查看选择计划，去掉 `--list` 才会执行。把改动测试自身也写进清单会掩盖漏选。

- 与 `7717ef3d` 相比，三条源码路径合并时的离线清单仍为 38 个文件，表中五项从全部落选变为全部保留。另有委派启动、交付恢复和审批测试入选。这次被推迟的八个文件是 `agent-thinking`、`app-log-directory`、`approval-admin`、`assignment-mail`、`automation-time-only`、`awareness-scheduler-identity`、`background-kill-contract`、`bg-kill-settles-waiter`，仍可用文件名定向执行。
- 另加 `package.json` 和按文件名排序的前 24 个 `test/agent-*.mjs` 后，离线清单由 46 增至 51 个。所有直接修改的测试和上述五项都实际执行。
- 在隔离副本中将[看板到期条件](../../src/shared/boardNext.ts#L26)从 `>` 改成 `>=`，日常检查在 `board-next.mjs` 失败。把[同轮更正](../../src/main/tasks/deliveryReturn.ts#L127)改成无条件增加轮次，`delivery-board.mjs` 和 `delivery-checks.mjs` 均报 `stale_delivery`。两处分别恢复后合并复跑通过。
- 单独检查交付轮次时，发现 [GUI 工具入口](../../src/main/agentSession/tools/catalogHostTools.ts)在没有执行回合、也没有调用方 ID 时会读取空对象。原提交同样能复现。现仅在非空会话 ID 匹配时转交授权。选测能识别 `read('main/…')` 入口，修改该注册文件必跑[身份回归](../../test/browser-run-tool.mjs)，覆盖无身份、同会话与跨会话。
- 部分夹具按需用 esbuild 转译。委派启动和 CI 分批检查通过模拟时钟验证时限。把 CI 的组件预算临时改为与离线阶段共用，自检在第 2 批失败。真实进程超时和清理测试仍保留。

**日常耗时抽查**

在同一个新建的 macOS 隔离副本中按下表顺序运行，每行独立调用一次 `node test/run.mjs --changed-files <清单>`。默认并发 2，从首次无耗时记录开始，后续沿用前一轮记录。计时包含选测。常见改动争取 30 秒内完成，保留 55 秒的常规超时上限。其他构建争用 CPU 时，调优过程中也观察到超过 30 秒的运行。

| 改动清单 | 离线文件 | Vitest 文件 | 耗时 |
| --- | ---: | ---: | ---: |
| 看板到期、交付回传、交付轮次 | 38 | 2 | 23.4 秒 |
| Web 打包表、preload、Web 代理、轮次和扩展 IPC | 34 | 6 | 22.6 秒 |
| 首行三项、构建配置、24 个测试 | 51 | 2 | 21.3 秒 |

单文件复核另用隔离副本。仅改 GUI 工具注册入口时，首次抽查耗时 43.8 秒。调整三个 ESM 测试的转译方式后，同一清单 34 个文件全部通过，用时 27.9 秒。单改交付轮次的 35 个文件用时 16.9 秒。较大的 GUI 生命周期测试仍沿用 TypeScript。单次数据受系统负载影响。

最终复查时，实际工作区的 `npm test` 读取了 89 条改动路径，含同期移动端工作，从启动到退出耗时 23.5 秒。另在隔离副本中只传入本次的 36 条源码和测试路径，命令耗时 22.9 秒。两次均通过 38 个离线文件和 6 个 Vitest 文件。与原提交相比，上述样本中被推迟的 12 个离线文件，以及动画和确认框的 23 个冒烟用例，另行定向执行通过。

## 2. 统一桌面与 Web 的请求编码（首批已实施）

[桌面 preload](../../src/preload/index.ts)、[Web 代理](../../src/renderer/src/webApiShim.ts)和主进程按 [ipcRequests.ts](../../src/shared/ipcRequests.ts) 中的通道名通信。桌面和 [Web 打包表](../../src/shared/webApiPacking.ts)共用以下编码。

| 方法 | 发往主进程的参数 |
| --- | --- |
| `turnChanges.diff(target, file)` | 单个 `{ target, file }`，快照身份和内容仍由宿主解析 |
| `extensionCenter.install(packageKey)`、`uninstall(packageKey)` | 单个 `{ packageKey }`，主进程继续校验对象与包标识 |
| `extensionCenter.list(force?)` | 布尔值，省略时为 `false` |
| `runtimes.preflight(id?)` | 指定运行时传 `{ id }`，全量预检传 `{}` |

另对齐聊天历史、工作区文件、Claude 状态与交互卡片的 13 个通道别名。[调用者权限](../../src/main/ipc/accessPolicy.ts)仍在主进程检查。网页卡片只允许继续提问动作。写宿主剪贴板、打开宿主浏览器、提交窗口回执和 guest 调用受限。其他 IPC 域没有整体迁移。

[传输回归](../../test/unit/web-ipc-transport.spec.ts)调用真实 preload 和 Web 代理，解析 Web 序列化帧，将轮次与扩展请求交给主进程注册的处理函数。快照存储和扩展安装服务用夹具替代，覆盖成功、过期、消息移除、旧调度会话、非法包和桌面专属操作。上表的接口组合保留原有会话传输、扩展入口、快照保留及错误翻译测试。新增传输测试占用一个通用冒烟名额，这一组合不包含 `motion-presence.spec.tsx`。

[端到端回归](../../test/e2e/turn-changes.spec.ts)在隔离的 Electron 窗口中建立真实快照。第二个窗口无 preload，通过本机 WebSocket 网关读取同一文件，核对 Diff 与失效消息返回值。临时移除 Web 的 Diff 编码后，桌面仍返回文件差异，Web 返回「无效的会话」，对照断言转红。恢复后通过。扩展安装进度用临时目录和本机下载服务验证。

```sh
npm run test:unit -- web-ipc-transport.spec.ts agent-session-transport.spec.ts extensions-ipc.spec.ts turn-snapshot-retention-ipc.spec.ts turn-changes-ipc-i18n.spec.ts
npm run test:e2e -- test/e2e/turn-changes.spec.ts test/e2e/extensions-center-install-progress.spec.ts --workers=1
```

## 3. 先从会话服务拆一条可以单测的规则

最近 100 个触及 `src/` 的非合并提交中，`preload/index.ts` 改了 22 次，`sessions.ts` 改了 12 次，`App.tsx` 改了 7 次。统计可用 `git log --no-merges -100 --format=%h --name-only 455d1186 -- src` 复核。频率用来安排复查顺序，不能推断缺陷率。

[SessionsService](../../src/main/sessions.ts#L232) 有 181 个方法。第一步只动 [commitDelivery](../../src/main/sessions.ts#L1888) 中的字段计算，保持公开入口和存储格式。

| 拟定职责 | 具体边界 |
| --- | --- |
| `sessions/deliveryTransition.ts` 中的纯函数 | 输入阶段、验收记录、前后交付的必要字段、操作选项和当前时间。返回等待起点、是否请求人工复核及待写字段。无文件、通知或服务依赖 |
| `SessionsService.commitDelivery` | 在原 `next` 对象上应用等待时间，保留[后续引用校验](../../src/main/tasks/deliveryReturn.ts#L218)。在串行写入时再验证版本、归属和阶段，归档与决定同次提交 |
| [SessionPersister](../../src/main/sessions/persister.ts#L40) | 严格保存成功后再更新在线记录并通知。写入失败时不发布新决定 |

临时试拆时固定时间，对比了 6,480 组组合输入下的待写字段、人工复核标记和对象引用。结果一致。部分组合在真实流程中不会出现，这项比较只验证字段计算。另有 6 个定向离线文件、2 个单测文件中的 9 个用例和主进程类型检查通过。

正式实施时，把同轮同要求保留等待起点、要求变化重新计时、退出待审清除时间、人工复核、重置与归档写成可读的表驱动测试。新文件也要绑定日常选测。另跑以下回归，确认过期写入被拒、严格保存失败不发布、重启对账不重复发信。行为调整另行提交，便于独立撤回拆分。

```sh
node test/run.mjs delivery-board.mjs delivery-rounds.mjs delivery-checks.mjs delivery-recovery.mjs delivery-gui-binding.mjs source-cycles.mjs
npm run test:unit -- session-persister.spec.ts delivery-authority.spec.ts
node node_modules/typescript/bin/tsc -p tsconfig.node.json --noEmit
```

## 4. 后续按需求拆 UI

现成样板是 [nextBoardItem](../../src/shared/boardNext.ts#L53)。桌面看板、左栏、手机网页和原生手机所用的宿主快照共用判断，界面各自呈现。主进程继续决定操作是否允许。

下一次改[设置显示逻辑](../../src/renderer/src/App.tsx#L375)时，把后台准备、显示、切换呈现方式、关闭与取消作为一组状态处理。沿用已有可见性管理和 `usePresence`。用[设置页测试](../../test/unit/settings-page.spec.tsx#L64)保护跨工作面保留草稿、后台不夺焦、明确放弃后清除草稿，再覆盖工作区变化时旧请求不得报告成功。同步[设置文档](../features/settings.md#L48)。无需同时拆聊天记录或给所有大文件设置统一行数上限。

验证环境为 macOS，含代码检查、模拟用例、隔离 Electron 窗口和本机 WebSocket 链路。Windows 路径清单通过模拟验证。未运行全量套件，未在 Windows、Linux X11 或 Wayland 真机验收。
