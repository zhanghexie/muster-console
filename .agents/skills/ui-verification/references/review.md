# 对比与复核

## 逐张观察

每次采集输出独立目录。用 index.html 定位，逐张用本地看图工具打开 PNG，核对背景与浮层、裁切与换行、字形、焦点、层级、重影、选区和相邻状态。用用户要求和产品规范判定。输出目录中的 `manifest.json` 保存原始记录且 visualReview 固定为 pending。复核结论单独存放。

看过后填写该目录已有的 `review.json`。保留每项的 file 和 sha256，verdict 从 pending 改为 passed 或 failed，note 写对应观察与依据。未看保留 pending。禁止批量预填通过。失败截图和警告要单看，修好后新建采集。运行下列命令汇总复核状态。

```sh
node "$S/review-ui.mjs" .tmp/ui-captures/after
```

脚本校验原图指纹、逐图覆盖、通过项的说明和采集结果。缺项、未看、图被替换、失败均非零。它不能认证人是否看过或判断说明质量。纯截图的 behavior 一直是 not-run。交付时说明动作、范围、测试、截图绝对路径、证据边界与待查项，不把 Chromium 结果外推三个平台。

## 修改前后

在修改前、修改后各跑一次同一条命令，换输出目录。使用相同字体、数据、机器、工具和场景。避免时间戳、随机内容和运动中的截图。可先做同版对照发现抖动。若需要修改测试动作或夹具，先明确场景再重采两侧。不要在并发工作区切换代码来取旧图。

```sh
node "$S/capture-component.mjs" --preset composer --themes light --widths 390 --out .tmp/ui-captures/before
node "$S/capture-component.mjs" --preset composer --themes light --widths 390 --out .tmp/ui-captures/after
node "$S/compare-ui.mjs" .tmp/ui-captures/before .tmp/ui-captures/after .tmp/ui-captures/diff
```

传实际输出目录。末尾可附两个数字，依次为 RGBA 单通道容差（默认 0，范围 0–254）与单张允许变化的百分比（默认不设，0–100）。任一通道差超过容差才计入，百分比分母为全图像素。小按钮的变化可能占比很低，另看局部与功能断言。

- 要求 v2、完整采集、相同平台架构、浏览器版本、场景与夹具入口指纹、样式清单、参数、状态和像素尺寸。允许生产 bundle 不同。拒绝允许回退字体的报告、损坏图片或缺失状态。校验不覆盖所有传递依赖、外部数据和机器差异，仍需核实输入一致。
- `comparison.json` 记录差异区域（物理像素）、目标位移与尺寸变化（CSS px）、字体与样式变化。打开 index.html 并排查看原图与红色差异图。identical、within-tolerance、changed 描述变化，不自动作视觉裁决。over-budget 或 incomparable 非零退出，后者不能用来报告收益。不要用大容差掩盖差异。
