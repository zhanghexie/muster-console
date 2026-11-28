# 渲染层 useEffect 审查

2026-11-28 对 `src/renderer/src` 的 565 个源码文件进行 TypeScript 语法树扫描，确认 261 个文件共有 764 处对 React `useEffect` 的直接调用。静态扫描筛出状态回填、按身份重置和持久化等候选点，下列发现结合具体调用路径确认。复现实验使用 React、jsdom 和合成数据。

## 快捷短语挂载时覆盖已保存数据

第一个 Effect 读取短语，把已加载标记设为真，再排队更新 React 状态。同一次提交里，写入 Effect 已看见标记，读到的 `phrases` 仍是初始空数组，于是先把存储写成 `[]`。在预存一条短语的场景里，一个实例挂载的存储条数从 0 恢复到 1。两个实例同时挂载时，写入顺序是 0、0、1、0，第二个实例和存储最后都是空列表。StrictMode 下单实例也能复现空列表。GUI 与 CLI 输入区使用这个 Hook。 [短语读写](../../src/renderer/src/components/agentComposer/useQuickInputPhrases.ts#L68) · [GUI 输入区](../../src/renderer/src/components/AgentComposer.tsx#L200) · [CLI 输入区](../../src/renderer/src/components/CliSessionView.tsx#L108)

将短语作为一份共享状态管理，加载时只读，在新增、编辑、删除时保存。渲染层已有通过 `useSyncExternalStore` 订阅本地共享状态的模式可复用。 [共享状态示例](../../src/renderer/src/waitingTips.ts#L64)

## 大 Diff 切换时先按旧预算高亮

`FileDiffView` 把展开后的行数上限设为无限，再用 Effect 在 `diffText` 改变后重置默认预算。组件在收到新差异的那次渲染中已经按旧预算执行切片和语法高亮。两份各含 2,200 行的合成差异中，展开第一份后切换到第二份，高亮函数依次处理 2,200 行和 1,500 行。右侧独立 Diff 刷新会向同一实例提供新的差异内容。 [渲染预算](../../src/renderer/src/panels/FileDiffView.tsx#L94) · [右侧独立 Diff](../../src/renderer/src/panels/IndependentDiff.tsx#L17)

让展开状态关联当前差异版本，在渲染新版本时直接采用默认预算。按现有约定，预算以 hunk 为最小截断单位。

## 扩展弹窗切换请求时沿用旧表单

相邻的同类请求复用 `PromptBody` 或 `PickListBody`，输入值和选中项通过 Effect 重置。在提示表单的组件复现中，第二个请求首次提交时，标题已更新为第二个请求，输入框仍是第一个请求的值。Effect 执行后才更新为第二个请求的默认值。多选表单采用同样的重置方式，并在初始化 Effect 中额外创建一次集合。 [对话框请求切换](../../src/renderer/src/components/ExtensionUiDialog.tsx#L44) · [输入表单](../../src/renderer/src/components/ExtensionUiDialog.tsx#L65) · [选择表单](../../src/renderer/src/components/ExtensionUiDialog.tsx#L185)

给表单子组件设置 `key={requestId}`，让默认值在新请求的第一次渲染时初始化。弹窗外层保留 `usePresenceValue` 处理退场。

## 聊天附件已由调用方重置失败状态

当前生产入口用 `sourcePath` 作为附件卡的 key。视频地址随源路径切换时，附件卡已经重新挂载，`failed` 从 `false` 初始化。组件内部按 `src` 再清一次失败标记可以删除，保留 `onError`、提示和文件名入口。 [附件卡挂载](../../src/renderer/src/components/ChatMessageView.tsx#L1613) · [失败状态](../../src/renderer/src/components/ChatAttachmentCard.tsx#L13)

## Effect 使用约定建议

渲染所需的派生值直接计算，用户操作触发的写入放在对应操作里，按资源或请求切换的局部状态随身份初始化。订阅 Electron IPC、管理 xterm 实例、监听 DOM 或浏览器状态时继续使用 Effect，并审查依赖项、清理和旧回包作废。 [IPC 订阅](../../src/renderer/src/store.tsx#L538) · [终端初始化](../../src/renderer/src/components/TerminalView.tsx#L498) · [React Effect 用法](https://react.dev/learn/you-might-not-need-an-effect)

对新增和修改的代码优先检查 `exhaustive-deps`。`set-state-in-effect` 适合先作为审查提示，测量 DOM 等需要更新状态的场景按各自生命周期判断。 [依赖检查](https://react.dev/reference/eslint-plugin-react-hooks/lints/exhaustive-deps) · [同步更新状态检查](https://react.dev/reference/eslint-plugin-react-hooks/lints/set-state-in-effect)
