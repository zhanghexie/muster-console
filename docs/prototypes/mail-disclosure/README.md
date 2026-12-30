# 子代理信件交互对照

同一段示例会话里有一封发信、两封来信。切换展示方式后，比较能否一眼找到主回复，以及读完其中一封后能否回到原处。原型使用虚构数据，不连接邮箱或改动实际聊天。

| 方式 | 默认看到 | 点击后 |
| --- | --- | --- |
| 逐封展开（已采用） | 每封一行，保留收发方向、对方身份和顺序 | 直接显示这一封的主题与正文，允许同时打开多封对照 |
| 合并往来 | 同一段连续通信只显示参与者和封数 | 直接显示最新一封，按箭头前后翻阅。收起再打开时回到上次看的信 |
| 当前信纸 | 逐封显示抬头和完整正文 | 按改造前的布局滚动阅读，作为对照 |

点击抬头或用 Enter、空格开合。点正文可以选字。长信在信纸内滚动，边缘渐隐指示还有内容。按 Esc 收起当前信件，焦点回到抬头。

## 产品接入

桌面聊天采用逐封展开。每封信保留原来的位置，用户可以定位某条回复前后的信，打开多封对照。合并往来和旧信纸仅供比较。

[会话邮箱](../../features/session-mailbox.md#前台收发信展示)沿用原有锚点、分页去重和只读回执规则。打开信件后再取缺失的正文，使用只读 Markdown。收发动画只展示信封和「发件人 → 收件人」。原型只演示聊天记录，不模拟投递、动画或加载失败。

## 本地查看

在仓库根目录运行以下命令，打开 Vite 输出的本地地址。可在链接中加 `?theme=light` 或 `?theme=dark`。本地页面切换方案会重新加载示例。

```sh
npx vite build docs/prototypes/mail-disclosure --base ./ --outDir ../../../.tmp/mail-disclosure-preview
npx vite preview docs/prototypes/mail-disclosure --host 127.0.0.1 --outDir ../../../.tmp/mail-disclosure-preview
```

[MailStudy.tsx](MailStudy.tsx) 复用 `AnimatedDetails`、`useScrollEdges` 和实际角色资源。[组件测试](../../../test/unit/mail-disclosure-study.spec.tsx) 可用 `npm run test:unit -- mail-disclosure-study` 执行。
