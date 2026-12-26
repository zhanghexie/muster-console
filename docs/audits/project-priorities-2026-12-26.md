# Muster Console 最值得优先改进的环节

2026-12-26 · 审计基线 `3ce82439` · 范围为桌面主仓、原生手机会话快照与相关测试。优先级按「用户把工作交给多个 Agent 后可以放心离开，回来能判断结果」这一目标排序。没有真实使用频次、流失率或营收数据，以下是工程与产品判断。

**下一次迭代优先解决「改过要求后，谁能看到最新结果，谁负责下一步」。** 先修同一轮更正后复用旧回执的问题，再让看板、调度目录和手机区分「Worker 报完成」「检查未过」「已核验」。两处缺口叠加时，后台已经发现交付有问题，调度可能收不到新的邮箱提醒，用户却看到绿色对勾。

[项目介绍](../../README.zh-CN.md)把多 Agent 分工、全局看板和离开电脑后的跟进放在同一条使用路径上。[多轮交付](../plans/scheduler-delivery-and-recovery.md)和[要求更正](../plans/scheduler-requirements-and-deltas.md)已实现，仍待验收。现成的检查、版本校验和打回机制可以复用，这让改进有明确边界。

| 顺序 | 用户得到什么 | 支持判断的证据 | 投入与风险 |
| --- | --- | --- | --- |
| 1. 修复更正后的交付通知，配套一条跨模块回归 | 用户改了要求，原调度能发现重新执行后的结果 | 真实会话服务、消息账本、唤醒入口复现，已做新一轮对照 | 中等。需兼容旧回执和中断重试 |
| 2. 统一进度与核验的显示，补齐处理入口 | 几十个任务里一眼找到需要处理的，知道该找谁 | 实际看板组件、手机接口、调度目录与详情分别复现 | 中等。已有状态和裁决入口，需守住权限与版本 |
| 3. 派发前指出无法取得的必需证据 | 避免花一轮执行成本才得知验收条件无法兑现 | 8 个刻意选择的条件组合，另经真实创建入口核对 1 例 | 较小。先覆盖确定不支持的组合 |
| 4. 降低长工作区的注册表写入成本 | 历史增多时，多 Worker 同时交付更平稳 | 两轮隔离计时及一轮分段归因，尚无现场延迟分布 | 改存储风险较高。先量实际规模和阻塞 |
| 5. 验证新人能否尽快拿到第一份有用结果 | 用户学会操作后能立即试用已配置的工具 | 流程与组件测试，尚无用户行为样本 | 可小规模验证。若当前目标是新增用户激活，提前做 |

## 一次更正怎样从用户视野里消失

模拟用户先要一份兼容性报告，随后明确要求补上 Wayland。第一次提交后调度读过自动通知。更正沿用第一轮，Worker 重新执行，仍只交了 X11。最后由人明确打回，下一轮才补齐内容。

| 时间点 | 宿主保存的结果 | 看板分列 | 调度邮箱的累计自动通知数 / 发送给调度的次数 |
| --- | --- | --- | --- |
| 首次执行结束 | 首版回合检查通过，待核验 | 已完成 | 1 / 1，随后读信 |
| 同轮更正后再次结束 | 新版必需项失败，`literal-missing` | 已完成 | 1 / 1，当前通知 ID 仍指向首版已读信 |
| 再执行一次宿主对账 | 新版仍然可查 | 已完成 | 1 / 1 |
| 显式打回，第二轮补齐报告 | 检查通过，新回执匹配当前回复，可核验 | 已完成 | 2 / 2 |

用 [GUI 绑定测试](../../test/delivery-gui-binding.mjs)的隔离环境，经过 `sessions.create`、真实会话服务、GUI 事件处理、`sessions.setStatus`、SQLite 邮箱、调度读信、`sessions.message` 更正、Worker 唤醒和 `sessions.review`。模型驱动模拟，调度发送入口记录接受次数。该计数仅表示这条邮箱路径。另做了新版检查通过的对照，旧通知同样被复用。

**边界很重要。** 旧引用被 `stale_delivery` 拒绝，新版缺项时核验和人工预览均拦截。调度下一次已有的授权回合还能从[交付差量](../../src/main/agent/orchestrator/deliveryDigest.ts#L66)看到失败。这次复现没有发生错验、误合入或数据丢失。风险在于等待调度主动接续时，原本应承接新结果的通知已经被读过。

复现要求首版已有结构化要求、启用自动通知、未先发正式交付信，并由 Worker 报 `done`。现有[阶段指引](../../src/shared/workerGuidance.ts#L5)已要求交付并核验后再报完成，但模型可能误判，宿主的独立检查也可能在它上报后才收口。这里验证系统收到这种输入后的表现，未估算模型误报概率。工作流节点、手工会话和只复核原产物的更正没有套用这个结论。

### 通知为何复用

- [现有约定](../features/worker-delivery.md)把自动通知限定到一次派活的一轮。[更正](../../src/main/tasks/deliveryReturn.ts#L37)清空旧通知引用和检查，但保留轮次。新版有新的要求和回复。
- [回执键](../../src/main/tasks/deliveryRounds.ts#L33)只含派活身份和轮次。[查重](../../src/main/tasks/deliveryRounds.ts#L189)核对来源、接收方、轮次、作用域与正文开头，未区分新旧要求。[补通知](../../src/main/tasks/deliveryRounds.ts#L273)因此把旧信重新绑定到新版。
- 另测首版自动通知或正式交付信，分别接同轮自动通知、同轮正式信、打回后新一轮，共 6 种组合。首版自动通知后，新版即使发正式交付信也会走[折叠逻辑](../../src/main/messages/deliver.ts#L165)，正文存下但只进摘要。[邮箱](../../src/main/messages/wake.ts#L202)跳过已读信，只有摘要信时也不独立唤醒。首版已有正式信且没有自动通知的对照，以及进入第二轮的对照均能得到新通知依据。

**第一笔改动建议。** 对通知开启、确有新执行的更正，用派活、轮次和当前要求版本或稳定的更正输入 ID 共同识别一次应通知的交付。查重、正式信折叠和恢复使用相同口径。旧格式回执要验证归属后才能复用。避免用每次登记证据都会变化的 `deliveryRef` 做去重键。保留同版迟到信折叠、关闭自动通知、仅复核原产物、授权撤销与停止语义。恢复只修复宿主记录，不新增模型巡检。

**验收条件。** 在启用通知、既有权限有效、接收方空闲的基准场景，新要求执行后有且只有一个当前版本的有效提醒依据。重复对账、重启、晚到的首版回信都不能制造新提醒或覆盖新版。`recheckEvidenceId` 仅复核和 `notifyOnCompletion:false` 不生成自动通知。文末可独立复现旧回执问题。

## 用户能否看出哪一份值得信任

把宿主在隔离目录生成的三份会话和验收预览，通过模拟 IPC 送入真实 [BoardPanel](../../src/renderer/src/panels/BoardPanel.tsx#L294) 和样式。另把同一批会话送入原生手机的 [snapshot 接口](../../src/main/mobileRemote/operations.ts#L69)。

| 兼容性报告 | 宿主已经知道的事实 | 桌面状态看板 | 手机快照 | 建议显示和操作 |
| --- | --- | --- | --- | --- |
| A | Worker 报完成，必需的 Wayland 内容缺失 | 已完成，绿色对勾。右键无核验或打回 | `done` | 「必需检查未过 1 项 · 待调度处理」，可查看原因 |
| B | Worker 报完成，检查通过，调度已核验 | 已完成，绿色对勾 | `done` | 「调度已核验」，可查依据 |
| C | Worker 请求人工验收，缺项同 A | 需要你。验收弹窗明确失败并禁用通过，无直接打回按钮 | `needs_you` | 「报告缺 Wayland」，有权限者可以附原因打回 |

[看板状态](../../src/shared/boardStatus.ts#L89)按进程、活动与会话阶段分列，[人工关注](../../src/shared/boardReview.ts#L41)也有独立定义。当前[卡片](../../src/renderer/src/panels/BoardCard.tsx#L114)没有把这些报告的检查结论表达出来。[菜单](../../src/renderer/src/panels/BoardPanel.tsx#L879)给维度门红灯提供了打回，但普通必需项失败走[验收预览](../../src/renderer/src/components/boardAcceptance.tsx#L162)，两者有不同限制。[手机协议](../../packages/mobile-protocol/index.ts#L46)与[原生看板](../../apps/mobile/src/ui/Home.tsx#L348)也没有独立核验摘要。聊天预览有时能提示进度，无法稳定替代判定结果。

**另一方向也会错。** 对必须人工判断的条件，以有效证据 ID 和理由完成 `verified`，调度目录给出 `review=verified, needsVerification=false, blocked=true`。同一时刻详情有 1 条判断，`canPass=true`，差量显示已核验，实际 `passed` 并归档成功。原因是[目录](../../src/main/sessions/observe.ts#L136)把所有未通过的必需项视为阻塞。[人工项](../../src/main/tasks/deliveryChecks.ts#L169)的机检状态始终是 `unchecked`，[裁决](../../src/main/tasks/deliveryPolicy.ts#L109)依据独立的 `judgments`。

### 最小可用的交互

1. 保留原有会话分列与人工关注规则。仅对有版本化交付且读者有权查看的任务，利用[已有字段](../../src/shared/workerDelivery.ts#L76)派生一行摘要。区分必需机检失败、证据暂缺、待人工判断、待调度核验、调度已核验、已验收和合入结果待确认。已处理或已归档都不能代替验收。无逐项要求时不要显示「全部检查通过」。
2. 调度目录、桌面卡片和手机采用相同含义。共享函数只读已保存的事实，考虑当前版本有效的人工判断。目录不逐卡读 Git 或文件。手机加向后兼容的可选只读字段，不扩大读取范围，不广播要求正文、私有路径或新增合入权限。
3. 点卡片可查看最近一次检查及下一步。只有需要用户决定时才进入「需要你」。允许对确属产物缺陷且具备权限的交付调用现有[打回入口](../../src/main/tasks/deliveryDecisions.ts#L128)，附具体缺口并显式确认。遇到缺少可信回执就解释缺什么能力，遇到未知合入结果先对账。执行前仍校验 `deliveryRef`，隔离合入另校验 `previewRef`，过期就刷新。

**验收条件。** 同一批任务在两个端都能区分 A、B。C 能看到失败原因，不能强行通过，可以在授权范围内一次打回。有效判断不会被目录误标阻塞。补上旧版客户端、普通手工会话、无授权、失效证据、维度门和合入结果未知的对照。不同入口允许给出不同操作权限，交付事实应一致。

## 哪些情况值得在派发前拦住

在共享目录中为 GUI 和 CLI 各选 4 个必需条件，都保存要求并提交绑定的正式交付信。下表是有意取样的兼容性检查，不能当作线上失败率。

| 必需条件 | GUI（Pi 会话夹具） | CLI（模拟空闲与正式信） | 解释 |
| --- | --- | --- | --- |
| `handoff.stored` | 通过 | 通过 | 有可核对的存信记录 |
| `turn.completed` | 通过 | 未核验 | CLI 空闲没有该 GUI 回合回执 |
| `candidate` | 未核验 | 未核验 | 共享目录没有隔离分支候选 |
| `test.passed` | 未核验 | 未核验 | 当前检查器没有可信测试回执 |

上述 5 个未核验组合均被正确拒绝。再通过真实 `sessions.create` 入口指定 `test.passed` 为必需项，模拟 GUI 驱动收到一次发送，完成后核验才报 `trusted-receipt-unavailable`。即使 Worker 声称测试通过也不能代替可信回执。[条件定义](../../src/main/capabilities/catalog/delivery.ts#L22)、[创建入口](../../src/main/capabilities/hosts/creation.ts#L91)、[要求校验](../../src/main/tasks/deliveryRequirements.ts#L135)和[证据检查器](../../src/main/tasks/deliveryChecks.ts#L166)分别负责不同阶段。

**建议在选定执行环境后、第一次发送前检查确定无法满足的必需条件。** 给出条件 ID、当前能力和可行处理方式。更换候选、领取排队任务和更正时同样核对。允许有权限的发起者调整环境或明确修改要求。不得静默改成可选项、执行任意脚本或用自然语言自证。对暂时缺失但执行后有可能产生的证据，仍允许正常派发。

## 长工作区的性能成本

在同一版本上，只改变同一个注册表内已归档会话数量。每批 4 个模拟 GUI Worker，分别开始并完成一轮，产生自动通知。每批严格保存 16 次。单位为毫秒，斜线两侧是独立进程各 8 批的中位数，最后一列来自另一个加计时探针的进程。

| 归档会话数 | 最终注册表大小 | 4 个 Worker 一批的耗时 | 预先排入的 `setImmediate` 等待 | 16 次同步序列化和原子写入合计 |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 7.7 KB | 20.13 / 17.70 | 18.86 / 16.28 | 2.91 |
| 100 | 237 KB | 25.37 / 25.02 | 22.47 / 21.71 | 8.50 |
| 500 | 1.15 MB | 48.11 / 47.10 | 39.91 / 38.98 | 30.20 |
| 1,000 | 2.30 MB | 77.56 / 75.31 | 62.75 / 60.15 | 57.11 |

两次正式计时中，0 条归档的单批范围为 14.93–21.50 毫秒，1,000 条为 71.57–84.66 毫秒。单独分段计时的 1,000 条场景总耗时中位数为 76.10 毫秒，快照校验和生成仅 0.57 毫秒。主要增量来自快照准备好之后、提交回调之前的同步操作。

[交付提交](../../src/main/sessions.ts#L1865)需要先持久化后发布。[会话持久化](../../src/main/sessions/persister.ts#L30)排除了隐藏项和纯 Shell，保留归档。[严格保存](../../src/main/store.ts#L77)把整份注册表交给[写入队列](../../src/main/persistQueue.ts#L99)，执行[同步 JSON 序列化与文件替换](../../src/main/atomicJson.ts#L68)。这个成本属于会话注册表，调度聊天历史另有[独立存储](../features/scheduler-session-storage.md)。

**为什么放在交付语义之后。** 这里用的是合成归档，测量未包括 Electron 广播、渲染和模型耗时，也没有真实工作区的规模分布。无法凭此断言用户界面卡顿或版本间性能回退。先按注册表大小和并发量测实际主进程等待与交互延迟。若重度用户经常遇到同类阻塞，再对照按会话增量提交与整表写入。保留提交前复核、失败补写、归档与子会话原子更新和重启一致性，避免用简单防抖破坏严格提交。

**测量方法。** macOS、Apple M2、Node 24.14.0。每进程预热一次，各档轮换顺序、后半程反向。用[隔离夹具](../../test/helpers/delivery-fixture.mjs)复制已验收归档样本并分配独立 ID，活动任务无结构化条件和正式交付信。并发 `begin` 后并发 `finish(done)`。每批计时后回读核对归档 ID、顺序、验收状态和四份新交付的完成、待核验及通知 ID。分段轮在 `saveSessionsStrict` 的快照与发布回调计时，保留实际写入。

## 工程投入和首次使用怎样取舍

**工程质量。** 从初次开源 `81378d2e` 到本次基线，371 个非合并提交里有 217 个涉及 `src/` 下的 TS/TSX，其中 213 个同时改了 `test/`，207 个同时改了 `docs/features/`。这是按文件路径统计的共同变更，不能推算测试覆盖率。`src/main/sessions.ts` 在这段区间改过 27 次。最新一次调度提交同时触及 203 个文件。优先把跨模块场景纳入选测，比按文件长度发起大范围拆分更直接。

用 `node test/run.mjs --changed-files <清单文件> --list` 分别模拟只修改一个文件。只改 `deliveryRounds.ts` 选中 34 个离线文件，包含 GUI 绑定，未选中 `delivery-rounds.mjs`。只改 `BoardPanel.tsx` 选中 6 个单测文件，未选中 `board-review.spec.tsx`。这只是选测预览。建议在[日常选测](../../test/helpers/profiles.mjs#L50)中固定一条「读信 → 同轮更正 → 再交付 → 对账」回归，加一条 A/B/C 卡片交互回归，沿用[有界验证](../features/testing.md)。涉及主进程联动时再补定向 Electron 用例。

**首次使用。** [引导状态](../../src/renderer/src/onboarding/setupProgress.ts#L4)列了 10 个步骤，其中有必做和可跳过的部分。[模型设置](../../src/renderer/src/onboarding/FirstRun.tsx#L108)允许仅用本机工具，[首个会话](../../src/renderer/src/onboarding/WorkbenchSetupGuide.tsx#L84)也可稍后创建。用户能走完引导却没取得任何结果。建议在结束页提供用户主动发起的只读小任务，例如「读项目说明，给出运行和测试入口及出处」，明确使用哪个引擎及是否会产生模型费用。保留现有必做步骤和跳过选项。观察首次有效回复用时与放弃位置，再决定改哪一步。仅凭步骤数无法判断流失。

## 怎样验证优先级

- **正确性先设硬条件。** 用固定案例验证旧信误绑定数为零、每次符合条件的新交付有一个有效提醒依据、必需项失败时卡片不能只显示绿色对勾、有效人工判断不再误报阻塞。重启、重复提交、静默任务、过期授权和旧客户端都做对照。
- **效果看用户是否还要追问。** 在同意参与的试用中，记录改过要求的任务总数、其中需手工追问进度的数量、从重新交付到第一次有效处理（核验、打回或明确请求人工判断）的时长及尚未处理的数量。区分等人、等调度和宿主故障，保留未完成样本。优先复用[本地按需诊断](../../src/main/tasks/deliveryDiagnostics.ts#L18)做匿名计数，不采集正文、路径或身份，不为测量消耗模型回合。
- **改变排序的信号。** 若多数新用户根本没拿到第一份结果，提前做首用验证。若活跃用户常有大注册表且实测交互阻塞与同步写入重合，提前做存储优化。若几乎没有同轮更正，仍修正回执归属，产品投入先覆盖所有已委派任务的状态辨识。

## 验证记录与复现

基线的现有定向回归 9 个离线测试文件通过，6 个单测文件中 53 项通过。以下两条命令在仓库根目录依次运行。既有用例通过与额外探针复现问题可以同时成立。

```sh
node test/run.mjs board-status.mjs board-review.mjs delivery-rounds.mjs delivery-checks.mjs delivery-recovery.mjs delivery-diagnostics.mjs delivery-gui-binding.mjs scheduler-delivery-delta.mjs mobile-remote-operations.mjs
npm run test:unit -- board-review.spec.tsx board-dimension-gate.spec.tsx first-run.spec.tsx workspace-onboarding.spec.tsx session-persister.spec.ts delivery-authority.spec.ts
```

看板使用 macOS 上的 Chrome for Testing 159，浅色中文界面，1210 × 615 和 1540 × 615 两档视口，回放相同的宿主快照。每档 9 条断言并复核看板、菜单、验收弹窗共 6 张截图。窄档有看板内部横向滚动，两档的卡片和菜单结论相同。断言验证的是现状可复现。手机仅覆盖生产快照函数与协议读取。

未做全量、真实 Electron 整机、Windows、Linux X11/Wayland、手机真机、远端服务或真实模型验证。报告里的 X11 与 Wayland 是检查文本。所有会话实验均使用合成数据，未读取用户的 Muster 私有存储。原始诊断和截图仅保存在忽略的临时目录。

### 最小复现

安装好项目依赖后，在仓库根目录用 `node --input-type=module` 从标准输入运行下列代码。也可以在仓库根目录保存为临时 `.mjs` 文件后用 Node 执行。验证环境为 Node 24。脚本使用临时目录和真实存储，显式绑定唤醒，便于单独检查回执归属。上文的发送次数另由带邮箱唤醒的会话服务实验得到。

```js
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryFixture } from './test/helpers/delivery-fixture.mjs';
await using f = deliveryFixture();
const { readMailbox } = f.load('main/messages/read.ts');
const { sessionBoardColumn } = f.load('shared/boardStatus.ts');
const r = f.create('report');
const { saveRequirements } = f.load('main/tasks/deliveryRequirements.ts');
const q1 = await f.scheduler(() => saveRequirements(f.ctx, f.ws, r.id, {
  criteria: [{ id: 'turn', kind: 'receipt', receipt: 'turn.completed', description: 'Reply' }]
}));
r.workerDelivery.requirementsRef = q1.ref;
writeFileSync(join(f.source, 'report.md'), 'X11');
await f.begin(r);
await f.finish(r, 'done');
const first = r.workerDelivery;
await f.scheduler(() => readMailbox(f.ctx, { messageId: first.noticeId },
  { id: 'host', hostView: true, workspaceId: f.ws }));
f.messages.set('update', { id: 'update', role: 'user', content: 'Include Wayland.' });
const change = await f.scheduler(() => f.sessionsHost['sessions.message'](f.ctx, {
  to: r.id, text: 'Include Wayland.', deliveryRef: first.deliveryRef,
  amendment: { requirementsRef: first.requirementsRef, requirements: {
    sources: ['current'], artifacts: [{ id: 'file', path: 'report.md' }],
    criteria: [{ id: 'linux', kind: 'contains', literal: 'Wayland',
      artifact: 'file', description: 'Cover Wayland' }]
  } }
}), 'update');
await f.service.rounds.bindWake(r.id, 'wake-update', [change.messageId]);
await f.begin(r);
await f.finish(r, 'done');
await f.service.rounds.reconcile(r);
const d = r.workerDelivery;
const mail = f.ledger().find(m => m.id === d.noticeId);
console.log({ round: d.round, check: d.checks[0].status, board: sessionBoardColumn(r),
  reused: first.noticeId === d.noticeId, read: mail?.read,
  current: mail?.meta.deliveryRequirementsRef === d.requirementsRef });
await f.review(r, 'verified').catch(error => console.log(error.message));
```

本次基线输出 `round=1, check=fail, board=done, reused=true, read=true, current=false`，核验返回 `evidence_missing: literal-missing`。修复后新通知应匹配当前要求，不再复用旧信，核验仍须拒绝缺项报告。卡片是否展示失败原因要通过组件测试另行验证。
