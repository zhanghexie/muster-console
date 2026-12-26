# Muster Console 工程质量复审

2026-12-26 · 本地 `dev` 的 `3ce82439`，对照[上次审查](engineering-quality-2026-12-12.md)基线 `efab7774`。桌面端为主，抽查 Web 适配、原生手机端和信令服务。日常测试包含当时工作区里的自托管信令改动。提交统计、隔离构建和选测实验均以 Git 中的版本为准。

**总体判断为中上。** 严格类型检查、分层测试和运行时依赖治理已有实效。最影响交付信心的地方是跨模块行为。宿主可以正确拒绝一次不合格交付，却把新结果关联到旧通知。组件可以正确调用接口，到了 Web 传输层仍会失去参数。还有一类问题已经有能报错的测试，日常检查却不会运行它。

| 优先级 | 影响 | 建议先交付的改动 | 验收依据 |
| --- | --- | --- | --- |
| 高 | 更正后重新交付，调度可能等不到新提醒 | 补同轮更正回归，让通知去重和正式信折叠区分要求版本 | 新旧回执归属正确，重试和重启不重复通知，不合格产物仍被拒绝 |
| 高 | Web 用户打开文件审阅会报错，部分方法的通道名也与桌面不同 | 先修轮次 Diff，补真实适配器到接收函数的对照测试 | 同一份快照两端读到同一文件的 Diff，过期快照两端都拒绝 |
| 高 | 交付代码回归能通过日常检查 | 将已有交付专测绑定到关键源码，再补夹具依赖追踪 | 只改一个生产文件，故意破坏同轮更正规则时日常检查能报错 |
| 中 | CI 列出变更的 Electron 用例，但桌面质量任务没有执行它们 | 分别列出实际运行的用例和未验证项 | 每个候选版本能定位到具体用例结果 |
| 中 | 会话服务同时承担工作树、删除、交付和中断恢复等职责 | 先提取可单独验证的交付条件 | 严格提交与恢复语义保持一致 |

## 1. 更正后，已读通知仍被用来代表新结果

用[隔离交付夹具](../../test/helpers/delivery-fixture.mjs)建立 Worker 和临时 SQLite 邮箱，完成初版、读通知、通过 `sessions.message` 更正要求，绑定新输入并完成同一轮的第二次执行，随后执行恢复对账。复核了[项目优先级审查中的案例](project-priorities-2026-12-26.md#最小复现)，另加正式交付信和静默模式对照。

| 同轮更正后的路径 | 实测结果 |
| --- | --- |
| 自动通知，文件缺少新增要求的文字 | 检查失败，回执 ID 与初版相同，已读，且仍指向旧要求。看板分列函数返回 `done`，交付状态为 `pending`。尝试核验返回 `evidence_missing: literal-missing` |
| 自动通知，文件已满足新要求 | 检查通过，仍复用已读的旧回执 |
| 初版有自动通知，更正后先发正式交付信 | 新信已存，要求版本正确，但带 `digest: true`。初版通知未读时也会折叠 |
| 初版关闭自动通知，其余步骤相同 | 更正后的正式交付信未被折叠 |

[更正流程](../../src/main/tasks/deliveryReturn.ts#L120)保留轮次，切换要求并清空旧通知引用。[通知键](../../src/main/tasks/deliveryRounds.ts#L33)只取派活标识和轮次。[查重](../../src/main/tasks/deliveryRounds.ts#L189)没有核对信上的要求版本，[补通知](../../src/main/tasks/deliveryRounds.ts#L273)就会重新关联旧信。[正式信](../../src/main/messages/deliver.ts#L164)也用同一结果决定是否折叠。按[唤醒逻辑](../../src/main/messages/wake.ts#L263)，一批邮件全是摘要时不会单独唤醒调度。

这组实验确认了回执错配和折叠标志，未启动真实模型或统计实际唤醒次数。仍可主动读取结果，未发现误验收或正文丢失。建议只对产生新执行的更正使用稳定的输入或要求版本标识，查重、恢复和折叠共用同一判断，保留原样重试的幂等性以及只复核原产物时的静默语义。

## 2. Web 适配层能通过类型检查，仍会发出不同的请求

[手机网页审阅](../features/mobile-surface.md#L154)与桌面共用 [TurnDiffView](../../src/renderer/src/chatSurface/TurnDiffView.tsx#L14)。在内存中转译真实 preload 与 Web 代理，分别截取 `ipcRenderer.invoke` 和 `GatewaySocket.invoke` 送往队列的帧。Web 参数经 JSON 往返，再按[主进程的调用方式](../../src/main/ipc/handle.ts#L197)传给真实注册的处理函数。快照读取和扩展安装服务用桩替代，没有操作真实文件或安装扩展。

| 同一输入 | 桌面发出的参数 | Web 发出的参数 | 接收函数的结果 |
| --- | --- | --- | --- |
| [轮次 Diff](../../src/main/turnChanges/ipc.ts#L74) | `[{target, file}]` | `[target, file]` | 桌面取得指定快照的测试内容，Web 返回「无效的会话」 |
| [扩展安装、卸载](../../src/main/ipc/extensions.ts#L196) | `[{packageKey: "P"}]` | `["P"]` | 桌面进入模拟服务，Web 两项均报 `Invalid extension request` |
| 保留队列中断、召回、修订计划 | 两端相同 | 两端相同 | 复核了上次审查的三条发送载荷，差异已消除 |

[桌面编码](../../src/preload/index.ts#L435)把两个参数封装成对象，[Web 映射](../../src/renderer/src/webApiShim.ts#L515)按方法名找通道，[打包表](../../src/shared/webApiPacking.ts#L42)没有对应条目就原样发送。[手机网页组件测试](../../test/unit/mobile-turn-review.spec.tsx#L30)直接模拟成功的 API 返回，因此按钮、抽屉、切文件都可以通过。该问题涉及浏览器访问，不能据此外推原生 App。

另以合成参数对照两端都产生 invoke 的 489 个方法，排除任一侧通道受 [Web 规则](../../src/main/ipc/accessPolicy.ts)限制的样本，余下 433 个中有 **13 个通道名称不同**。包含 [uiWidgets 的 7 个方法](../../src/preload/index.ts#L213)、[调度历史 4 个方法](../../src/preload/index.ts#L636)、`agentSession.claudeStatus` 和 `workspaceFile.getForWorkspace`。例如 Web 发出 `chat:sessionOpen`，宿主注册的是 [`chat:session:open`](../../src/main/ipc/fs.ts#L205)。这 13 项是接口核对清单，未逐项验证界面可达性。名称一致的方法也可能有参数差异。

建议沿用已验证的 [GUI 会话共享编码](../../src/shared/agentSessionIpc.ts)。对声明支持 Web 的方法，同时断言通道名、序列化后的实参和处理结果。需桌面窗口身份的能力单独注明支持边界，保留主进程校验。

## 3. 同一个错误，日常检查通过，已有专测能拦住

在 `3ce82439` 的一次性副本中做了单点变异实验。只把[生成更正草稿的轮次计算](../../src/main/tasks/deliveryReturn.ts#L120)从 `d.round + (input.amendment ? 0 : 1)` 临时换成 `d.round + 1`，使更正也增加轮次。[恢复时的独立校验](../../src/main/tasks/deliveryReturn.ts#L188)能发现这两个决定冲突。传给选测器的清单只有 `src/main/tasks/deliveryReturn.ts` 一行。

| 副本中的代码 | 验证入口 | 结果 |
| --- | --- | --- |
| 原代码 | `node test/run.mjs delivery-checks.mjs` | 通过 |
| 故意改错 | `node test/run.mjs --changed-files <清单>` | 33 个文件全部通过，含选测 15.96 秒 |
| 同一错误 | 单独运行 [delivery-checks.mjs](../../test/delivery-checks.mjs#L84) | 更正请求报 `stale_delivery`，退出码 1 |
| 原代码，临时加入一条必跑映射 | 同一份清单 | 33 个文件全部通过，含选测 17.86 秒 |
| 同一错误，保留临时映射 | 同一份清单 | 33 个中 1 个失败，正是交付专测 |

**漏选发生在截断之前。** [依赖分析](../../test/helpers/impact.mjs#L94)读取测试文件中的源码入口，再沿源码相对导入向下找。测试通过 [delivery-fixture.mjs](../../test/helpers/delivery-fixture.mjs#L27)载入交付服务，入口藏在测试辅助文件里。直接导入这个夹具的 8 个顶层测试文件中，只有 1 个的静态依赖集合包含 `deliveryReturn.ts`，而单独分析夹具时可以找到它。其余文件覆盖不同业务，不能据此要求每次跑满 8 个。

**短期措施可以保持现有预算。** 本次只在临时副本的 [offlineChecks](../../test/helpers/profiles.mjs#L48) 中添加 `'delivery-checks.mjs': ['src/main/tasks/deliveryReturn.ts']`，它占用已有名额。两次计时是单次样本，无法估算长期成本。建议同一批补选测规则测试，再追踪本地夹具的静态导入、缓存并去重。对多种场景都命中的文件按行为风险分配名额。单纯增加 16 个日常名额的上限解决不了缺失的依赖关系。

### CI 实际运行了哪些检查

[dev 推送工作流](../../.github/workflows/dev-feedback.yml#L37)预览变更范围，随后运行固定的 3 个离线文件和 4 个 Vitest 文件。[PR 和 main 的桌面任务](../../.github/workflows/release-quality.yml#L137)按范围构建、运行日常测试和类型检查。[打包冒烟](../../.github/workflows/release-desktop-target.yml#L245)另有 X11 和 Wayland 路径。这些工作流没有直接运行这次修改的两条 Electron 业务用例。

用 `git diff --name-only --no-renames <基线> 3ce82439` 生成清单，再执行 `node test/run.mjs --changed-files <清单> --list`。下表只记录本地选测预览，没有查验远端作业或人工执行记录。

| 基线 | 变更文件 | 离线入选 / 其中直接修改 | 延后候选中的依赖命中 | Vitest 入选 / 其中直接修改 | 变更的 E2E 文件 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 本地 origin/dev `2de3f925` | 290 | 76 / 50 | 547 | 16 / 13 | 6 |
| 上一个提交 `f2cd7d94` | 203 | 67 / 41 | 552 | 8 / 6 | 2 |

依赖命中含间接引用，无法从 547 或 552 推算漏掉多少有效场景。建议让受影响的关键 E2E 在候选版本上有明确结果，保留已运行、已失败、未验证的区别。此次两条改过的用例已在本地 macOS 通过。

## 4. 结构与维护趋势

用相同的 TypeScript 语法树统计两个提交的 `src` 目录，包含声明、注释和空行。长函数按有函数体的声明起止行计算，方法数按类中的方法声明计算。生成资源、其他语言和独立 App 不在这张表内。

| 指标 | 12 月 12 日基线 | 本次 |
| --- | ---: | ---: |
| TS / TSX 文件 | 2,206 | 2,240 |
| 物理行数 | 351,493 | 358,193 |
| 至少千行的文件 / 占总行数 | 37 / 16.0% | 39 / 16.3% |
| 超过 300 行的函数声明 | 75 | 77 |
| 显式 `any` 节点 / 其中 `as any` | 56 / 9 | 56 / 9 |
| [SessionsService](../../src/main/sessions.ts#L229) 方法数 / 所在文件行数 | 171 / 3,820 | 180 / 3,977 |

- **已有改进可以验证。** 上次提到的会话宿主循环依赖已治理。本次 [运行时依赖守卫](../../test/source-cycles.mjs)扫描 2,652 个实现文件，没有发现可解析的运行时导入环。渲染层 Effect 守卫扫描 752 个文件，违规为零。单改 `chatHistorySearch.ts` 时已能选中历史查询和 IPC 专测。动态模块名、事件间的时序依赖和资源清理正确性仍需行为验证。
- **维护习惯值得保留。** 两次基线之间共 42 个非合并提交，26 个涉及桌面 TS/TSX，其中 25 个同时修改测试，25 个同时修改功能文档。唯一未改测试的提交移除了重复翻译词条。文件同改只能衡量维护习惯，不能推算覆盖率。
- **维护成本集中在少数入口。** [App](../../src/renderer/src/App.tsx#L333) 和 [ChatTranscriptInner](../../src/renderer/src/chatSurface/ChatTranscript.tsx#L214) 分别跨 2,092 和 1,830 行。会话服务同时负责[工作树对账](../../src/main/sessions.ts#L480)、[删除](../../src/main/sessions.ts#L707)、[交付提交](../../src/main/sessions.ts#L1865)和中断恢复。优先把交付版本、归属及可提交条件整理成独立可测的判断，写入前仍重新校验，保留[严格保存成功后才更新内存](../../src/main/sessions/persister.ts#L40)的顺序。避免只按行数拆文件。

## 验证范围

本机为 macOS arm64，Node 24.14.0、npm 11.9.0。复用现有依赖，Node 补丁版本低于 [jsdom 30 在 Node 24 上要求的 24.15.0](../features/testing.md#L8)。隔离构建使用提交中的源码、资源与锁文件，未从空缓存重装依赖。

| 验证 | 本次结果 |
| --- | --- |
| 桌面 `npm run typecheck` 与 `npm run build` | 主进程、Web、测试、主进程测试 4 套检查通过，隔离构建通过 |
| 工作区 `npm test` | 31 个离线文件和 2 个 Vitest 文件通过，含选测 19.30 秒。runner 将 Vitest 合为 1 项，显示 32 passed |
| 桌面定向回归 | 7 个离线文件通过。两批 Vitest 共 11 个文件、88 个用例通过 |
| macOS 真 Electron | [看板状态与验收](../../test/e2e/global-board-status.spec.ts#L8)和[调度停止、重试、重建](../../test/e2e/scheduler-session-replacement.spec.ts#L49)均首次通过，禁用重试，执行 19.5 秒。应用数据和用户目录隔离，模型使用本地 HTTP 夹具 |
| 原生手机应用 | 类型检查与连接、控制器、多语言 3 个 Jest 测试文件通过，共 194 项 |
| 信令服务 | 类型检查和本地模拟运行时 8 项测试通过。自托管 Node 信令回归在桌面日常档通过 |

本次没有运行全量、安装包升级、Windows 或 Linux X11 / Wayland 真机、Android 或 iOS 真机、远端服务和真实模型验证。没有端到端实测浏览器网络传输，Web 结论来自真实编码和处理函数的隔离对照。未修改产品、测试或工作流。

### 定向复核命令

下列命令按顺序执行。Electron 用例会构建应用，本次在一次性源码副本中运行。

```sh
node test/run.mjs web-api-packing.mjs delivery-gui-binding.mjs delivery-rounds.mjs delivery-recovery.mjs delivery-sources.mjs scheduler-delivery-delta.mjs delegate-recovery.mjs
npm run test:unit -- agent-session-transport.spec.ts gui-cold-browse.spec.ts session-persister.spec.ts agent-right-panel-control.spec.tsx chat-history-search.spec.ts delivery-authority.spec.ts board-review.spec.tsx
npm run test:unit -- mobile-turn-review.spec.tsx turn-review.spec.tsx web-gateway-socket.spec.ts turn-diff-query.spec.tsx
npm run test:e2e -- test/e2e/global-board-status.spec.ts test/e2e/scheduler-session-replacement.spec.ts --retries=0
npm --prefix apps/mobile run typecheck
npm --prefix apps/mobile test -- --runTestsByPath src/__tests__/connection.test.ts src/__tests__/controller.test.ts src/__tests__/i18n.test.ts
npm --prefix apps/mobile-signaling run check
npm --prefix apps/mobile-signaling test
```
