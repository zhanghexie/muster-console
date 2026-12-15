# Muster Console 发版手册

适用仓库是 `zhanghexie/muster-console`。公开安装包和更新元数据由 [GitHub Releases](https://github.com/zhanghexie/muster-console/releases) 提供。`release-quality` 在 Actions 内完成构建、校验、上传和公开发布。安装包在 GitHub runner 和 GitHub 服务之间流转。常规发布把 Windows、macOS、Linux 和 Android 安装包放在同一个 Release。桌面端紧急修复可显式启用 `desktop_only`。

## Agent 如何执行用户指令

| 用户指令 | 要执行的动作 |
|---|---|
| 「发一个版」「发个新版」「发版」 | 计算下一个 Beta 版本号，准备并验证 `dev`，合入 `main`，编写发布说明，公开发布为 GitHub Pre-release。 |
| 「发正式版」「把最新 Beta 转成正式版」 | 选择最新已公开的 Beta，使用同一候选代码，更新版本号并从 `main` 重新构建，公开发布为正式 Release。 |
| 「发 X.Y.Z 的 Beta」 | 以指定的 `X.Y.Z` 为目标，找该轮下一个可用的 Beta 序号。 |
| 「把 vX.Y.Z-beta.N 发成正式版」 | 晋升指定的已公开 Beta。验收从更晚的同轮 Beta 升级到该正式版的路径。 |
| 「只打包」「先验证」「先做发布说明」 | 完成对应的验证构建或说明草稿。Actions 的 `publish_release` 保持缺省 `false`。 |

「怎么发版」一类询问用本手册回答。对真实发版指令，Agent 负责从选定代码到确认公开 Release 的全过程，包括查看 CI、处理可恢复的失败以及验证发布结果。遇到分支保护、权限、凭据或发布内容冲突时，指出具体阻塞。合并范围以本次要求发出的代码为准，用户正在编辑的其它内容留在原工作区。

## 版本号和标签

应用版本号使用 `X.Y.Z` 和 `X.Y.Z-beta.N`，Git 标签加前缀 `v`。`package.json`、`package-lock.json` 顶层和根包的版本号一致。GitHub Beta 标签启用 Pre-release，正式标签使用正式 Release。按 [SemVer](https://semver.org/#spec-item-11) 数值排序，`0.1.36-beta.10` 高于 `0.1.36-beta.9`，`0.1.36` 高于同轮全部 Beta。

- 有一轮仍在预览时沿用其 `X.Y.Z`，递增 `N`。远端同轮标签和 Release 草稿都会占用序号。例如只有 `v0.1.36-beta.1` 公开且没有更高序号时，默认发 `v0.1.36-beta.2`。
- 当一轮有了正式版，未指定目标的下一轮增加补丁号。比如 `v0.1.36` 之后从 `v0.1.37-beta.1` 开始。用户明确指定功能版本或大版本时使用指定的 `X.Y.Z`，版本应高于已公开的版本。
- 第一次发布时使用仓库包版本的 `X.Y.Z` 作为目标，或采用用户给出的目标。Beta 序号从 1 开始，跳过已占用序号。
- 正式版默认取按 SemVer 最高的已公开 Beta。候选 `v0.1.36-beta.3` 晋升成新的 `v0.1.36`，包内移除 `-beta.3` 后缀并重新构建。两个版本有各自的标签和安装包。候选验收通过即可晋升。
- 如果最新 Beta 对应的正式版已经公开，返回现有正式 Release。对于要覆盖的已安装版本，预先核对候选版本在其渠道中的优先级。已安装 `0.1.36` 的用户要看到正式更新，需要高于 `0.1.36` 的正式版本。

## 0. 发版前预检

推送任何发布候选或创建发布 PR 之前，先只读计算候选号、完成并审阅发布说明、准备 workflow JSON，再从干净的 `dev` 运行预检。**全部检查通过后才允许 push 或建 PR**。正式版从 Beta 准备发布分支时，也先在 `dev` 检查；本节示例不推送、不创建 PR 或 Release。准备版本提交、说明和 PR 内容的次序可按需调整，但开始对外写入前必须重新通过预检。

预检检查 GitHub CLI 可执行文件、github.com 活动账号登录和经典令牌 `repo`、`workflow` scope；工作目录所在卷的可用空间；仓库写入权限、远端候选标签及可见 Release 草稿；说明文件的 SHA-256；实际提交给 `gh --json` 的 payload；以及干净的 `dev` 和对最新 `origin/dev` 的 ahead/behind。若只在 Homebrew 等常见目录找到 `gh`，先按输出把目录加入当前 shell 的 `PATH`，再重跑，确保后续命令也能找到它。令牌不返回 OAuth scope（例如部分细粒度令牌）时，预检无法证明这两个 scope，会明确失败；请改用具备这两个 scope 的令牌。无仓库写入权限时 GitHub 可能不返回草稿，因此预检不会把权限不足当作候选未占用。只读检查的结果是当时的快照，不锁定候选号；有并发发布或说明变更时重新执行。

先按下一节计算候选号，按第 2 节写好说明，将审阅后的文件放在仓库外或忽略目录，并记录其独立核对的 SHA-256。下面的 `release_commit` 在 PR 之前暂填已提交的候选 `dev` SHA，用于检查 payload 格式；合入后必须替换为实际的 `origin/main` SHA 并重新预检。示例使用 Git Bash、macOS 或 Linux shell；Windows PowerShell 可设置同名环境变量并用 Node 执行同一脚本。

```sh
git fetch origin dev --tags
export GITHUB_REPOSITORY=zhanghexie/muster-console
export RELEASE_TAG=v0.1.36-beta.2
export RELEASE_CHANNEL=beta
export RELEASE_COMMIT="$(git rev-parse dev)"
export RELEASE_NOTES_FILE=/absolute/path/to/release-notes.md
export RELEASE_NOTES_SHA256="<审阅后记录的 64 位 SHA-256>"
export RELEASE_PAYLOAD_FILE=/absolute/path/to/release-payload.json
export RELEASE_SOURCE_BETA=

node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const env = process.env;
  console.log(JSON.stringify({
    quality_only: "false",
    signed_release: "true",
    windows_signing: "unsigned",
    mac_signing: "self-signed",
    publish_release: "true",
    desktop_only: "false",
    release_channel: env.RELEASE_CHANNEL,
    release_tag: env.RELEASE_TAG,
    release_commit: env.RELEASE_COMMIT,
    release_notes: readFileSync(env.RELEASE_NOTES_FILE, "utf8"),
    promote_beta_tag: env.RELEASE_SOURCE_BETA || ""
  }));
' > "$RELEASE_PAYLOAD_FILE"

node scripts/release-preflight.mjs --tag "$RELEASE_TAG" \
  --notes "$RELEASE_NOTES_FILE" --notes-sha256 "$RELEASE_NOTES_SHA256" \
  --payload "$RELEASE_PAYLOAD_FILE"
```

预检默认要求 2 GiB 可用空间，可用 `--min-free-bytes <字节数>` 或 `RELEASE_PREFLIGHT_MIN_FREE_BYTES` 调整，参数优先。`--repo owner/repo` 可覆盖 `GITHUB_REPOSITORY`，必须与 Git `origin` 指向同一 github.com 仓库。若跟踪引用过期，先 `git fetch origin dev` 再重跑；若 `dev` 落后，先处理分支差异。脚本不自动 fetch、push 或修改远端。记录校验后的文件和 hash；发布说明更改后须重新审阅并更新期望 hash。

## 1. 计算本次版本

先检查工作区、远端分支和已认证的 GitHub 帐号。全流程示例使用 GitHub CLI，已授权的 GitHub API 也可完成等价操作。

```sh
git status --short --branch
git fetch origin --tags
gh auth status
export GITHUB_REPOSITORY=zhanghexie/muster-console
GH_TOKEN="$(gh auth token)" node scripts/publish-github-release.mjs plan
```

上面的 `plan` 默认计算 Beta。正式版用 `plan stable`，指定新目标用 `plan beta 0.2.0`，明确指定候选用 `plan stable v0.1.36-beta.2`。它只读远端标签、已发布 Release 和可见草稿，返回 `channel`、`tag`、`version`，正式版还给出 `sourceBeta`。正式版遇到 `alreadyPublished: true` 时查看并返回已公开版本，遇到 `alreadyReserved: true` 时先检查旧标签或草稿和原 workflow。开始前也要查看同一标签是否已有尚在运行的发布任务。 [版本计算](../../scripts/release-version.mjs)

## 2. 准备源码和发布说明

### Beta

1. 以本次用户要发出的 `dev` 内容为候选，核对 `git diff origin/main...dev`、工作区状态及现有 PR。把计划中的版本号提交到 `dev`。如果包文件需要更改，运行 `npm version "$release_version" --no-git-tag-version --ignore-scripts`，检查两个 JSON 文件后再提交。
2. 根据改动跑相关的本地回归和类型检查，准备发布说明并完成第 0 节预检。预检全过后推送本次候选，创建或复用 `dev` 到 `main` 的 PR，等待必要检查通过后合入。若 `dev` 还有本次发布之外的提交，先整理本次要合入的范围。
3. 合并完成后执行 `git fetch origin main --tags`，记录 `git rev-parse origin/main` 的完整 SHA。核对该提交实际的包版本和本次发布计划。

GitHub CLI 的合并路径如下。根据 `gh pr list` 的结果创建或复用 PR，`release_pr` 使用该 PR 的编号或 URL。

```sh
git push origin dev
gh pr list --repo "$GITHUB_REPOSITORY" --base main --head dev --state open
gh pr create --repo "$GITHUB_REPOSITORY" --base main --head dev \
  --title "Release $release_tag" --body-file "$release_pr_body_file"
gh pr checks "$release_pr" --repo "$GITHUB_REPOSITORY" --watch
gh pr merge "$release_pr" --repo "$GITHUB_REPOSITORY" --merge
```

### 正式版

1. 核对候选 Beta 的 GitHub Release 已公开，并解析 `git rev-parse "$source_beta^{commit}"`。从该提交确定产品代码，用 `git diff --name-status "$source_beta" origin/main` 检查发布线。
2. 在保留该 Beta 产品内容的发布提交中修改两个包文件的版本号并完成检查，准备发布说明并完成第 0 节预检，然后推送、建 PR 并合入 `main`。发布基础设施、测试及文档变更可以随该提交存在，应用代码、构建输入、依赖和包配置要与候选一致。Workflow 会自动校验这一点。Beta 已经从 `main` 发布时，可以直接为它提一个版本号 PR。仍待验证的 `dev` 产品改动留给下一轮 Beta。
3. 如果 `main` 已合入与候选不同的产品内容，先解决发布线上的代码差异。保留这些产品变动时，它们要先经历一次公开 Beta。若用户点名晋升更早的候选，准备保留该候选内容的发布提交，并核对更晚 Beta 已写入的配置或数据能否升级。再读取远端 `main` 的准确 SHA。

### 写用户能读懂的发布说明

Beta 以之前已公开、离本轮最近的版本为对比基线。正式版以之前正式版为基线，首次正式版可以汇总本轮 Beta 的用户可见变化。读提交记录、实际差异和验证结果。用 `## 新功能`、`## 修复`、`## 安装和升级` 等与本次内容相符的 Markdown 小节。若存在需要首次手动更换签名包等实际影响，写清受影响的安装人群和操作。把 CI 验证和真机实测分清，凭据与私有数据留在公开说明之外。将说明存到临时 Markdown 文件，通过 JSON 传给 Actions。

## 3. 启动同一次构建和公开发布

前置条件是下面的工作流已合入远端 `main` 且当前帐号能触发它。现行发布配置用 Windows `unsigned`、macOS `self-signed`。获得并配置 Windows 证书后才按实际发布请求改用 `signed`。两种 Mac 架构继续使用现有发布证书。Linux 同时构建 AppImage 和 deb。Android APK 和更新清单使用已公开 Android Beta 的 RSA 证书。Actions 可配置同一身份的 `ANDROID_CSC_LINK` 和 `ANDROID_CSC_KEY_PASSWORD`，分别保存 Base64 PKCS#12 与密码。两项均未设置时沿用现有 macOS 签名凭据。Android 使用仓库中的公钥证书核验实际签名。 [签名配置与迁移](auto-update.md#macos-发布签名)

把示例里的版本、渠道和说明文件替换成本次实际值。默认 Beta 用 `beta`，正式版用 `stable`。`RELEASE_SOURCE_BETA` 仅在用户明确给了 Beta 标签时填写。默认晋升使用 workflow 检查时最新公开的 Beta。

`gh workflow run --json` 的客户端校验要求每个输入值都是字符串；即使 workflow 将字段定义为 `boolean`，也要传 JSON 字符串 `"true"` 或 `"false"`。`workflow_dispatch` 接收的输入值以字符串传递，取值不变，语义保持一致。第 0 节使用修正后的字符串布尔示例（提交 `691da172`）；不要把它们改成 JSON 裸布尔。

```sh
git fetch origin main --tags
export RELEASE_COMMIT="$(git rev-parse origin/main)"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.env.RELEASE_PAYLOAD_FILE;
  const payload = JSON.parse(readFileSync(file, "utf8"));
  payload.release_commit = process.env.RELEASE_COMMIT;
  writeFileSync(file, JSON.stringify(payload));
'
node scripts/release-preflight.mjs --tag "$RELEASE_TAG" \
  --notes "$RELEASE_NOTES_FILE" --notes-sha256 "$RELEASE_NOTES_SHA256" \
  --payload "$RELEASE_PAYLOAD_FILE" && \
  gh workflow run release-quality.yml --repo "$GITHUB_REPOSITORY" --ref main --json < "$RELEASE_PAYLOAD_FILE"
```

也可以在 GitHub Actions 页面选择 `main`，填写相同的字段。读取触发返回的运行链接，或按 `headSha`、触发时间和 `Publish <tag>` 的运行标题锁定本次任务。

```sh
gh run list --repo "$GITHUB_REPOSITORY" --workflow release-quality.yml \
  --event workflow_dispatch --commit "$RELEASE_COMMIT" \
  --json databaseId,displayTitle,headSha,status,conclusion,url

gh run watch "$release_run_id" --repo "$GITHUB_REPOSITORY" --exit-status
```

## 4. Actions 发布链路和验收

1. 质量范围任务先验证发布请求中的 `main` SHA、包版本、发布说明、版本顺序和正式版的 Beta 来源。它查找该 SHA 的 `main` 推送检查，以该次检查记录的比较基线选测试。仍在运行的相关检查最多等待四分钟，随后复用已成功的 job 并补跑缺项。缺少基线记录时，从最近一个已公开且在本次提交历史中的桌面版本比较，首次发布可从上一提交比较。验证分支使用与 `dev` 或 `main` 的共同祖先。Actions 摘要列出基线、已有检查的运行和本次计划执行的检查。PR 上的三平台必需检查先构建应用，再运行会读取 `out/` 的 Electron 回归和其他质量测试。
2. 桌面质量检查通过后，Windows NSIS、macOS Intel 和 Apple Silicon、Linux x64 AppImage 和 deb 各走一条打包路径。每条路径单独上传包含展开应用的 `smoke-app-*` 归档和包含安装包、blockmap、更新元数据的 `release-input-*`。冒烟只取对应架构的应用归档，Linux 分别跑 X11 和 Wayland。macOS 双架构和 Linux 两种包型的升级夹具与打包并行，Windows 冒烟启动已打包的应用。
3. 联合发布的 `package-android` 在移动端检查通过后从同一提交构建 APK，与桌面检查和打包并行。它执行原生更新测试，核对签名、应用 ID、版本码、GitHub 仓库配置、四种 ABI 和 16 KiB 对齐。签名清单包含从最终 APK 计算的[增量下载块摘要](muster-mobile-app.md#增量下载与续传)，汇总和发布时会重新计算并核对，无需下载旧版或新增发布资产。Android 版本码为此工作流的运行序号加一，已发布的手动安装版占用版本码 1。Release 记录 Android 版本码，发布校验拒绝旧运行覆盖新版本。系统授权和网络等真机验证按实际结果记录。
4. `release-artifact` 等待桌面打包、冒烟、升级检查和选中的移动端结果。它下载各平台的 `release-input-*` 和已选 Android 更新资产，分别核对安装包和更新元数据，生成 SHA-256 的 `release-manifest.json`。发布任务接收清单内的安装包、blockmap、三个 `latest*.yml` 和 `android-update.jws`。桌面紧急发布选择 `desktop_only` 后，发布清单只列桌面文件。
5. `publish-release` 以本次运行的发布清单验收成功为门禁，兼容上游已复用的质量检查。在 GitHub 上创建草稿并上传文件，逐个核对 GitHub 回报的大小与 SHA-256。资产齐全后，创建或核对指向构建 SHA 的标签，再公开草稿。Beta 作为预发布，正式版设为 GitHub 的 Latest Release。公开写权限只在这个 job 使用。 [工作流](../../.github/workflows/release-quality.yml) · [桌面平台任务](../../.github/workflows/release-desktop-target.yml) · [上传脚本](../../scripts/publish-github-release.mjs)

确认整个 run 成功后核对 GitHub。确认 Release 公开、发布类型正确、标签指向这次 `main` SHA，发布说明与资产齐全。联合发布有 16 个公开文件，桌面单独发布有 14 个。正式版查询仓库的 `releases/latest`，应返回新正式标签。Beta 发布后核对稳定渠道，已有正式版时应返回原正式标签，首次 Beta 时该接口应返回无正式版。回报版本、发布链接、运行链接、验收范围和仍待真机验证的项目。首个支持 GitHub 更新的 Android 包需要从 GitHub 手动覆盖安装一次，之后从 App 的「应用更新」检查新版。

```sh
gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" \
  --json tagName,isDraft,isPrerelease,url,assets
git ls-remote origin "refs/tags/$RELEASE_TAG" "refs/tags/$RELEASE_TAG^{}"
gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name
```

## 5. 失败和重试

### Worker 被 provider 安全旗标误拦或 blocked

先检查任务、服务商返回和会话历史，确认是安全旗标误判，并核对已有工作树与外部操作，避免重复副作用。若 `host.sessions.recover({sessionId})` 提示没有中断快照，先调用 `host.sessions.interrupt({sessionId})` 生成快照，再调用 `host.sessions.recover({sessionId})` 带上下文续作。确有安全风险或无法判断时停止并上报，不通过续作绕过服务商限制。

续作会话、工作树归属、原简报和补发键在同一注册表事务中保存。若简报邮件未存好，返回 `awaiting-brief`、`messageStored: false`、续作会话 ID、完整简报及 `idempotencyKey`；回执丢失时通过 `host.sessions.observe` 的详情 `recoveryBrief` 或再次对源会话调用 `recover` 取回。沿用原发件身份和返回的幂等键补发简报，不新建另一份工作树。详见 [中断快照与续作](session-model.md#7-中断快照与带上下文续作r12)。

### 发布链路失败

- **本地检查、合并或 CI 质量检查失败**时先诊断，定向修改并复跑。本次发布预期的 SHA 改变时，重新计算或核对标签和说明，触发带新 SHA 的运行。
- **下载遇到临时网络故障**时，发布 Action 的 `npm ci` 和固定驱动下载会按错误码暂停 4 秒和 12 秒，最多再尝试两次。固定驱动每次用独立临时文件，最终文件仍须通过长度、SHA-256 和来源校验。包缺失、校验失败或安装脚本错误直接报错。
- **DMG 卸载卷忙**时，Action 再校验本次已构建应用的代码签名，暂停 5 秒，然后用 `--prepackaged` 再尝试一次生成安装包及更新 ZIP。构建、签名和其它 DMG 错误直接报错。
- **某个平台打包或冒烟失败**时重跑失败的 job，由同一运行继续使用成功任务保留的产物。Android 和桌面各自有独立构建任务。`publish_release=false` 可跑验证构建。若同时关闭 `signed_release`，Android 会使用临时测试签名验证整条打包链路。
- **仅发布 job 失败**时，先用 `gh run view "$release_run_id" --log-failed` 和相同标签的 Release 确认状态。如果资产的原 Actions bundle 仍可用，执行 `gh run rerun "$release_run_id" --failed`，继续等待同一个运行。它识别由该运行创建的草稿，跳过已校验一致的上传文件，并重传 GitHub 的失败占位资产。
- **标签指向别的提交、草稿属于其它运行、已上传文件校验不一致**时，核对实际归属和发布状态。原运行可重跑就从原运行恢复。原运行的产物已过期或新构建字节不一致时，用新的 Beta 序号重新出包。正式版的重建需要先解决旧草稿或标签的占用。公开版本作为不可变记录，用更高版本交付修复。
- **发布请求返回失败但 Release 已经公开**时，先核对标签、资产和渠道。满足全部验收项即可报告已发布。任何需要清理或修正 GitHub 已公开记录的操作都按明确的用户指令处理。

本地验证运行 `node --test scripts/ci-test-scope.test.mjs` 和 `node test/run.mjs release-preflight release-publication release-artifacts release-signing-env release-build-retry desktop-driver-preparation packaging-file-filters`。测试使用隔离 Git 仓库和 GitHub API 模拟。验证 Actions 打包时在目标分支手动运行 `release-quality`，同时关闭 `signed_release` 与 `publish_release`。保留 `quality_only=false` 可执行安装包、升级夹具和冒烟，保留 `desktop_only=false` 可验证 Android 合发。平台安装路径、升级验证及签名边界见 [自动更新](auto-update.md)。
