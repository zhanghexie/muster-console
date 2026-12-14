# 同步与验收

以下路径均相对仓库。运行 `P=.agents/skills/muster-promo/scripts/promo.mjs` 并设定已初始化的 `JOB`。使用 Node 24、sharp、@napi-rs/canvas（原制作机 1.0.11）、含 libx264 的 FFmpeg 和 ffprobe。缺少 canvas 时可在项目根目录单独执行 `npm install --no-save --package-lock=false @napi-rs/canvas@1.0.11`。全片重建还需要 Python 3 和 NumPy，解释器可由 `PYTHON` 指定。三段 CC0 音效随技能提供，[署名](../../../../docs/media/readme/audio-credits.md) 与官网共用。原片使用 Hiragino Sans GB、Avenir Next，换字体需重新检查中英断行和字宽。

## 把一项能力落到三个位置

以「AI 操作网页」为例。官网描述可操作的网页和接手方式。README 说明如何使用以及标签页归属。片中标题为「浏览器，AI 也能用。」，实例字幕让观众看懂两场演出为何同时被收藏、冲突提示如何验证。标题包含功能，字幕指向正在发生的事。逐条对照中英界面与叙述，功能承诺不能超出验证范围。

| 改动点 | 文件和检查 |
| --- | --- |
| 真实原帧 | 按 [拍摄手册](recording.md) 操作。`web` 是一组拍摄动作，产出 `browser` 和 `agent-browser` 两段时间戳 PNG 及对应静帧。 |
| 素材与成片 | [assets.mjs](../../../../apps/website/film/assets.mjs) 的 `clips` 指明短片使用的原帧名和时长（毫秒）。`stills` 从输出名映射到原图名，`photos` 指定 JPEG。片中编号默认等于原帧名，例外写到 `takeNames`，例如 `result` 读取 `agent-browser`。普通 GIF 与页内 MP4 共用文件名，特殊合成和格式在 `export.mjs`、技能的 `scripts/media.mjs` 一起维护。 |
| 主片标题、字幕、章节点与音效 | 编辑 [timeline.mjs](../../../../apps/website/film/timeline.mjs)。时长单位为秒，尽量跟半秒拍，保证整帧。照现有行写两种标题与实例字幕，`|` 控制换行。音效沿用 click、double、slide，时间相对镜头起点。检查 `render.mjs` 的布局、转场和特例，必要时调整。生成的 VTT、章节链接和时长均从时间线推导。新增章节同步调整官网章节封面。 |
| 官网 | [features.mjs](../../../../apps/website/features.mjs) 同时写中英文，保留老锚点，新场景 ID 唯一。在 `apps/website/build.mjs` 的复制清单里加入 MP4、封面与原图，检查导航。静态文件在 `apps/website/media/{zh,en}/`，构建目录 `dist` 由脚本生成。复用 `movie`、滚动播放、减少动态效果及无脚本回退。涉及新 UI 行为先读项目动画和测试规约。 |
| README | 同步 [README.zh-CN.md](../../../../README.zh-CN.md) 和 [README.md](../../../../README.md)。引用 `docs/media/readme/zh/`、`docs/media/readme/en/` 中的相对路径。更新目录、说明与图片替代文字。检查两个版本对应的动图、原图和文档链接。 |
| 覆盖与核对 | 给新镜头登记 `apps/website/capture-check.mjs` 的稳定采样位置、实际窗口尺寸和布局。新增素材同步核对 `build.mjs`、`check.mjs`、`check-browser.mjs` 和 `test/website-capture.mjs` 的取样或清单。时间点、素材表和实录边界写进 [制作计划](../../../../docs/plans/product-launch-media.md)。 |

## 暂存、预览、写回

```sh
node "$P" list
node "$P" stills "$JOB"
node "$P" build "$JOB" film browser-home agent-browser
node "$P" sync "$JOB"
```

- `stills` 只用于提前核对全片每一镜，原帧不全时跳过。每次拍摄、重建或预览分镜使旧的同步清单失效。`build` 用 `film` 重做两版主片、配乐、字幕及分镜，用目标名导出对应短片和图，`all` 包含全部。只更新页面短片可省略 film。脚本不生成卖点文案，维护者或 Agent 负责同步上一节的产品文字。
- 预览 `.tmp/muster-promo/$JOB/source/output/{zh,en}` 和 `source/readme/{zh,en}`。双语对照动态操作、时序、字幕停留和最终状态，留意英文界面残留中文、异常提示、错误的产品承诺与个人信息。未通过的素材先重拍或复剪。检查清单是否只有预期改动。如果本地文件在构建之后被其他人修改，先保留并核对差异。
- 通过后执行 `node "$P" sync "$JOB" --apply`。脚本先对两种语言整批复核哈希，再按清单写入固定目录。已存在的文件另存到任务的 `previous-*`。不会自动删除旧名文件。移除功能或修正名称时单独核实引用与删除范围。

## 本地验收和复剪归档

```sh
node --test test/muster-promo.mjs
node "$P" check
node node_modules/vitest/vitest.mjs run test/unit/website.spec.tsx --maxWorkers 1
```

`check` 顺序构建站点、检查动图和录屏、核对四个页面的本地链接与两版成片，并用 Playwright Chromium 校验不同宽度、滚动、章节、语言切换与播放。缺少浏览器时按项目环境安装 Chromium。额外核对本次改动的 Markdown 链接、两种语言首屏和章节跳转。上面各命令逐条运行，遵守仓库对测试并发的约定。

需要留存新原帧时，确保工作副本包含完整的双语原帧。用 `node "$P" archive "$JOB" "$NEW_BACKUP"` 导出到**仓库之外的新目录**，只保存选定原帧、静帧、手机原图、时间线、剪辑与技能脚本。成片、演示实例和依赖不随原帧重复存储。另用不同任务名执行 `init` 从归档恢复并核对 `stills`。跨电脑复剪时需要相应版本的项目、技能和原帧归档。不要在旧备份里直接运行录制。

## 公开版本

- 主片变化后，在获得发布授权时将两种语言分别上传为新的 GitHub 视频附件。免费仓库使用低于 10 MB 的播放副本，保留 1080p 原片和 VTT。把两个 README 顶部各自独占一行的附件地址换掉。用 GitHub 实际渲染的播放器核对文件名、语言和时长。不要提交占位 Issue。
- 工作区首图或品牌变化时运行 `node apps/website/share.mjs`，核对双语分享卡和仓库 Social preview。
- 按[官网部署说明](../../../../apps/website/README.md#海外部署)准备 Cloudflare 版本。构建产物与原片分开验收，核对两个公开地址、两种语言各自的影片和字幕。合入 main 后检查 Website 工作流实际是否执行发布。
