# 发版流程与 Actions 审查

2026-12-06 核对了发版手册、线上桌面发布提交 `cbe7e24`、最近五轮桌面 Beta 的 Actions 记录，以及联合发布草稿提交 `7c51371`。发布耗时取 Actions 首次创建到最终完成的时间，包含等待和重跑。联合发布草稿的 PR 已跑通质量检查，打包和发布 jobs 跳过，因此桌面 Beta 的耗时可作基线，联合发版的总耗时仍待测。 [发版手册](../features/release-process.md) · [联合发布 PR #14](https://github.com/zhanghexie/muster-console/pull/14) · [PR 检查](https://github.com/zhanghexie/muster-console/actions/runs/47589736233)

## 已发布桌面 Beta 的基线

| 版本 | 从启动到完成 | 尝试次数 | 首轮未完成的环节 |
| --- | ---: | ---: | --- |
| beta.6 | 33 分 06 秒 | 1 | 首轮通过。 [运行记录](https://github.com/zhanghexie/muster-console/actions/runs/47507990764) |
| beta.5 | 45 分 03 秒 | 2 | macOS ARM 冒烟取消。 [运行记录](https://github.com/zhanghexie/muster-console/actions/runs/47013462294) |
| beta.4 | 52 分 31 秒 | 2 | macOS 质量检查取消。 [运行记录](https://github.com/zhanghexie/muster-console/actions/runs/46473275394) |
| beta.3 | 36 分 18 秒 | 2 | Intel Mac 安装依赖时无法解析 SheetJS CDN。 [失败 job](https://github.com/zhanghexie/muster-console/actions/runs/46347236101/job/141613487066) |
| beta.2 | 38 分 47 秒 | 2 | Intel Mac 制作 DMG 时卷忙，无法卸载。 [失败 job](https://github.com/zhanghexie/muster-console/actions/runs/46205165297/job/141166984333) |

Beta 6 的关键路径依次经过 macOS 质量检查 4 分 16 秒、Intel Mac 打包 20 分 58 秒、Intel Mac 冒烟 2 分 47 秒、汇总产物 2 分 26 秒、公开发布 2 分 10 秒。打包 job 中，正式安装包构建用时 7 分 28 秒，独立的两版本升级夹具用时 7 分钟，上传用时 1 分 40 秒。各平台的冒烟共同等待打包矩阵。Windows 和 Linux 打完后各等待约 15 分钟才开始冒烟。 [Beta 6 job 时间线](https://github.com/zhanghexie/muster-console/actions/runs/47507990764)

四份打包工件合计 2.69 GiB，含安装包和展开后的应用。五个冒烟 job 分别下载对应工件，Linux 工件下载两次。清单 job 再下载四份工件并上传 1.67 GiB 的发布 bundle，发布 job 下载这份 bundle 后上传到 Release。 [Beta 6 工件](https://github.com/zhanghexie/muster-console/actions/runs/47507990764#artifacts) · [工作流的冒烟与清单交接](https://github.com/zhanghexie/muster-console/blob/7c51371656387979cd165da8c0311928337be996/.github/workflows/release-quality.yml#L339-L417)

## 优先改进

### 让发布核对同一个提交的质量结果

PR、合并后的 `main` 推送和手动发布都能触发桌面质量矩阵。手动发布缺少 `MUSTER_CI_TEST_BASE`，测试入口会用 `package.json` 变动对应的有界冒烟。Beta 6 的同一 SHA 同时跑了推送检查与发布检查。推送检查首轮在 Codex 生命周期测试失败，重跑通过，手动发布的质量任务未选择该用例。发布 job 自己的矩阵通过即可继续，两次运行之间目前没有依赖关系。 [同提交推送检查](https://github.com/zhanghexie/muster-console/actions/runs/47507796630) · [手动发布检查](https://github.com/zhanghexie/muster-console/actions/runs/47507990764) · [比较基线逻辑](../../test/run.mjs)

在签名和长任务启动前，由一个预检固定标签、`main` SHA、渠道、签名模式、平台和预期资产。发布复用同一 SHA 上符合本次影响范围的成功检查，缺少的检查补齐后再放行。保留现有三平台的分支必需状态检查名称，并把移动端覆盖列进联合发布的核对范围。预检结果写入 job 摘要，最终发布仍核对标签、版本、资产和签名。验收时覆盖不同 SHA 的绿灯和同 SHA 缺少应跑检查两种情况。 [main 分支规则](https://api.github.com/repos/zhanghexie/muster-console/rules/branches/main) · [发布请求校验](../../scripts/publish-github-release.mjs)

### 并行跑升级夹具，按平台启动冒烟

macOS 升级脚本从当前提交的更新代码生成独立的 1.0.0 和 1.0.1 夹具，可以与真正的安装包构建并行。Intel Mac 样本有 7 分钟的夹具耗时可尝试移出串行路径，实际收益取决于 runner 排队。让各平台产物就绪后启动该平台冒烟，最后统一等待所有必需的打包、冒烟和升级结果。保留两种 macOS 架构和 Linux X11、Wayland 的验证。签名材料留在需要签名的步骤。 [升级夹具](../../scripts/test-packaged-upgrade.mjs) · [Beta 6 Intel Mac job](https://github.com/zhanghexie/muster-console/actions/runs/47507990764)

### 分开传输冒烟应用和公开安装包

冒烟 job 只取展开的应用，清单和发布只取安装包、更新元数据及校验文件。保留 macOS 应用的权限位和符号链接，发布 job 继续对落地的成品字节复核 SHA-256，并使用原 run 的已验证工件恢复上传。先记录调整前后的上传、下载字节和耗时，再评估是否需要保留一份重复的全量发布 bundle。 [冒烟入口](../../scripts/test-packaged-smoke.mjs) · [发布清单与上传](https://github.com/zhanghexie/muster-console/blob/7c51371656387979cd165da8c0311928337be996/.github/workflows/release-quality.yml#L545-L636)

### 把可恢复失败留在发生的阶段

对历史遇到的临时 DNS、下载失败和 DMG 卸载忙分别做有界恢复。给固定摘要的构建依赖做缓存，DMG 只处理本次任务创建的临时卷。发布阶段沿用相同 run 的草稿归属、已上传资产摘要核对和占位资产恢复，在 job 摘要显示失败阶段、可复用产物和恢复入口。签名、测试及摘要校验失败继续明确报错。 [依赖锁定](../../package-lock.json) · [草稿恢复实现](../../scripts/publish-github-release.mjs) · [发版恢复手册](../features/release-process.md#5-失败和重试)

## 联合发布的验收边界

- 单独发布过的 Android Beta 从启动到完成用时 10 分 29 秒。联合版升级到另一条构建链，当前缺少完整的 Actions 耗时样本。联合版 Android 可以在移动端检查和发版预检通过后启动，与桌面质量矩阵并行。此后根据无公开发布的联合构建测量 SDK 和 Gradle 的冷、热耗时，再决定缓存范围。 [独立 Android Beta Actions](https://github.com/zhanghexie/muster-console/actions/runs/47520062469) · [联合 Android 打包 job](https://github.com/zhanghexie/muster-console/blob/7c51371656387979cd165da8c0311928337be996/.github/workflows/release-quality.yml#L419-L491)
- 草稿用 `GITHUB_RUN_NUMBER + 1` 生成 Android 版本码。后续拆分 workflow 时保留现有计数入口，或先验证独立于 workflow 的版本码分配。重跑应沿用原码，新发布应大于已公开的码，桌面单发不应改变手机可见的更新版本。 [Android 版本码预检](https://github.com/zhanghexie/muster-console/blob/7c51371656387979cd165da8c0311928337be996/scripts/publish-github-release.mjs#L67-L109) · [GitHub 运行号定义](https://docs.github.com/en/actions/reference/workflows-and-actions/variables#default-environment-variables)
- 当前 Windows 冒烟启动的是解包的应用。节省出的时间可优先投入 NSIS 上一版到候选版的真实覆盖和重启验收。联合版首次公开前用受控构建验证同签名迁移，公开后再核对手机从 GitHub 发现、下载、确认安装并保留数据。 [桌面升级边界](../features/auto-update.md#已知边界) · [联合发布 PR #14](https://github.com/zhanghexie/muster-console/pull/14)

以首次完成耗时、各平台开始冒烟的时间、工件上传和下载字节数、失败后重跑的 job 数量比较改造前后。此次为只读 Actions 审查，未触发构建或发布。
