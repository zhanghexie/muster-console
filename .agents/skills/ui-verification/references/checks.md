# 场景断言

默认导出 async 函数，接收 `{page,theme,width,locale,capture,assert,check,motion}`。assert 是脚本传入的 Node 严格断言。每个主题和宽度都需要业务断言。自定义断言库调用后仍须用传入的 assert 或 check 核验结果。不要吞错。下面为写法示例，按实际界面替换选择器。

```js
export default async function ({page, capture, assert, check, motion}) {
  await check('.open-menu', {clickable:true, inside:true, fitX:true});
  await motion('open', '.toolbar', () => page.locator('.open-menu').click(),
    {continuous:true, maxJump:1});
  await page.getByRole('menu').waitFor();
  await check('.item-label', {align:{selector:'.icon',edge:'top',tolerance:2},
    gap:{selector:'.icon',side:'left',px:8}, styles:{color:'var(--fg-primary)'}});
  await capture('opened', {target:'.menu', expect:{inside:true, avoid:'.footer'}});
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({state:'hidden'});
  await capture('closed', {target:'.menu', expect:{visible:false}});
  assert.ok(await page.locator('.open-menu').evaluate(el=>el===document.activeElement));
}
```

## 检查项

`check(selector, rules, index?)` 和 `capture(label,{target,expect:rules,index})` 返回测量结果，异常记入当前 case，便于保留多张证据。label 用唯一的小写短横线名。默认选首个有布局且可见的匹配项，多匹配会警告。index 按全部 DOM 匹配项从 0 计。显式 index 或窄化选择器可消歧。

- 目标意外隐藏、零尺寸、完全移出可见区直接失败。允许预期隐藏或卸载用 `visible:false`，不与其他规则混用。默认目标在场景开始前需要挂载，初始不存在的弹层用稳定父节点作 --target，在步骤中覆盖。
- `inside` 检查视口及 overflow 祖先裁切。`clickable` 检查中心命中、disabled 和 inert。`fitX` 检查元素与页面横向溢出。三项显式 true 时不满足就失败，默认意外裁切、九点全被挡或横向溢出给警告，--strict 提升为失败。预期局部裁切、滚动或背景不可点击时仅在该步给对应 false 并说明依据。`fitY:true` 检查纵向溢出。`focused` 检查焦点是否正好在元素上。
- `avoid` 禁止和指定可见元素的边框矩形相交超过 1px。`align` 与另一元素的同一边对齐。`gap` 测目标与指定方向相邻元素之间的距离，side/edge 取 left、right、top、bottom，默认容差 1 CSS px。矩形估算不能代替对旋转、遮罩、顶层 picker、透明材质和非矩形的实际看图、命中与点击。
- `styles` 使用驼峰属性，值为期望的计算值（如 `borderRadius:'8px'`）或目标上下文里的 CSS 变量（如 `paddingLeft:'var(--frame-gap)'`）。复杂相对单位和透明色要结合父级计算和最终像素。选中态对比度可参考 test/fixtures/select-badge-scenario.mjs 的图层合成。
- 每张检查 --font 首选字体和 FontFace 400/500，记录实际字号、字重、颜色、间距和 Chromium 字形来源。platformFonts 采集目标和前 100 个文本节点里最多 8 个嵌套宿主，可能重复或为空，不能当作全页统计。指定具体正文元素，用 `font:'OPPO Sans'` 要求该实际家族至少绘制一个字形。逐字回退、图标、代码字体和纯系统字体单独核对。

## 动画和延迟

`await motion(label,selector,action,options)` 在真实操作前采集空闲 rAF 间隔，随后逐帧记录唯一目标的几何、透明度、活动动画和输入到下一 rAF 的延迟。动作可包含连续触发、反向、等待目标状态和恢复。默认动作结束再采 12 帧，tailFrames 取 2–180，总计达到 1200 帧判为不完整。只有显式设置的预算才参与相应检查。

- continuous 检查常驻元素是否短暂消失，maxJump 限制相邻可见帧的最大单边位置或尺寸变化（px），intermediate 要求出现中间透明度，reduced 检查目标无运行中动画，maxGapMs 限制帧间隔。只给确有这些预期的动作设置。快速反转还需验证最终状态和焦点。
- 稳定图通常禁动画，检查中间态要传 `{animations:'allow',caret:'initial'}`。两帧等待、截图和协议通信都有延迟。中间态以操作期间的采样和断言为准。rAF 不能证明最终屏幕呈现，性能比较请在独立的无诊断轮中使用 [perf-trace](../../perf-trace/SKILL.md)。
