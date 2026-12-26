# 多 Agent 看板怎样告诉用户下一步该做什么

2026-12-26 · 阅读七款产品的公开一手资料，另查一个手机端案例。覆盖桌面、CLI、云端任务看板和交付流程。本文比较产品明确写出的机制，未登录竞品做同场实测，没有使用量或完成率数据。下文的取舍是针对 Muster 的建议。

[分列与交互建议](../plans/implemented/board-status-redesign.md) · [两种分法的离线原型](../prototypes/board-status/index.html) · [Muster 当前行为复现](../audits/project-priorities-2026-12-26.md)

## 最有用的三个发现

1. **需要人做什么和任务走到哪一步是两个问题。** Agent 控制台把具体问题、审批或恢复入口排到前面。项目看板适合看一批任务在哪个阶段堆积。Muster 的全局看板横跨工作区，先帮用户找到自己必须接手的事更有用。
2. **同一个失败，下一步可能完全不同。** 有代理在修，显示它在做什么。需要人决定，展示问题和动作。只有失败事实、没有接手凭据，明确标出断点。三个场景都显示「出错」会让用户反复点开会话。
3. **回合、交付、验收、合入分别有自己的证据。** 进程空闲、读过通知、审查完毕或工作区已收起，都不能单凭这一项证明承诺的工作已交付。

## 同一组问题看七款产品

| 产品与核对入口 | 用户第一眼看到什么 | 哪一步会改变显示 | 对 Muster 的取舍 |
| --- | --- | --- | --- |
| [Agent Orchestrator · 项目看板](https://github.com/OrchestratorInc/agent-orchestrator/blob/2d10efb007aa6ca1386fd59ac94fd727be6b6e68/frontend/src/docs/content/dashboard.mdx#L12-L22) | 按构建、自动验证、人工审查、就绪四个阶段分列，卡内补充 CI 和评论处理情况 | 开启自动修 CI 时，失败的 PR 可留在验证中。已批准的 PR 遇到冲突或 CI 失败且没有修复流程时会进审查。依赖未合入的上游 PR 也会影响归属 | 最接近 Muster 的调度场景。借用「谁能继续」，保留报告、研究等没有 PR 的交付。不要把可合入、已合入和仅关闭合并成成功 |
| [Claude Code · Agent view](https://code.claude.com/docs/en/agent-view) | 置顶和需要输入的会话优先。行内给出当前问题、进度或结果，预览可回答 | 运行、等待人、空闲、成功、失败、停止各有含义。PR 另有可点击标签，再次追问时保留 PR 关联 | 用户需要知道问了什么。保留简短原因和入口。Muster 可用现有结构化事实，无须为刷新摘要新增模型调用 |
| [VS Code · Agents window 的 Inbox 模式](https://code.visualstudio.com/docs/agents/run/sessions/organize-sessions) | 可选的收件箱聚合跨项目问题、审批、异常、待看结果、PR 等，可切回原组织方式 | 查看、确认当前活动、稍后处理、挂起和归档分开。新活动会解除针对上一次活动的确认，手动挂起有不同规则 | 借用「看过和解决分开」。Muster 的待处理数只计人能做的事，避免每条新回复都要清零 |
| [Google Antigravity CLI · Agent View](https://antigravity.google/docs/cli/agent-view/) | 置顶、需要你、运行中、未读、最近、更早。行内说明批准、选择或输入，支持只看等人的会话 | 阅读未读项不会立即重排列表，等焦点离开或折叠等节点再移动。归档默认收起 | 保留用户正在看的位置。子代理请求可以指向父会话，但不要为了提醒再造一张子任务卡。未解决的审批不因天数而消失 |
| [Vibe Kanban · 项目](https://vibekanban.com/docs/cloud/projects)和[工作区](https://vibekanban.com/docs/workspaces/index) | 自托管 Cloud 项目的六个默认状态中，四列常显，积压和取消默认隐藏。工作区另有运行、空闲和需要关注的提示 | 任务进入评审、完成与代理运行结束分开，[隐藏的列仍可访问](https://vibekanban.com/docs/cloud/customisation) | 可以收起代办与归档，让正在做的事有空间。运行时状态保留在详情，空闲不计入执行数 |
| [Linear · AgentSession](https://linear.app/developers/agent-interaction)和[GitHub 联动](https://linear.app/docs/github) | 代理会话按活动推导，任务进度另按团队规则更新 | PR 建立、请求评审、可合入和合入有不同触发条件。一个任务关联多份 PR 时，部分完成不会自动代表全部完成 | 多仓合入按实际逐仓结果显示。一个仓库已合入、另一个结果未知时，用户首先应核对未知部分 |
| [Conductor · 工作区交付](https://www.conductor.build/docs/concepts/workflow) | 每个工作区可独立审查改动，检查栏集中查看 CI、评论、冲突和未决事项 | 评审意见能送回代理继续改。检查、合并、归档有不同操作 | 点「验收」直达证据，点「需补做」看缺项。归档服务于整理，结果要继续可查 |

[手机端补充案例 · Codex Remote](https://developers.openai.com/blog/mastering-codex-remote-for-engineering)展示从完成回合的改动摘要进入文件差异、附精确评论再交回处理。它提供的是手机审查路径参考。Muster 可以先让手机看到同一版的结论和下一步，在已有权限内深链到会话，无须为对齐桌面状态而开放新的 Git 写操作。

## 哪些分歧值得保留

| 设计问题 | 可借用的两种办法 | 推荐取舍 |
| --- | --- | --- |
| 「等你」要不要包括所有新产物 | VS Code 的收件箱范围较宽。Antigravity 把「未读」和「需要你」拆开 | 新产物有独立去处。只在需要人回答、批准、恢复或验收时增加待处理计数 |
| 是否把自动核验单独做一列 | Agent Orchestrator 把验证阶段展开。Claude Code 将当前情况带在每行 | 全局先合并到进行中并注明「等调度核验」或「正在核验」。若实际大量工作堆在核验，再评估阶段视图 |
| 结果页要不要只留绿勾 | 工程类工作看 PR 与合入进度，普通会话也有有用的文本产物 | 允许普通回复、调度已核验、已验收、已合入共存。给出文字结论，绿勾只用于有对应验收或合入凭据的结果 |
| 能否完全靠模型上报 | [Agent Orchestrator 的会话推导](https://github.com/OrchestratorInc/agent-orchestrator/blob/2d10efb007aa6ca1386fd59ac94fd727be6b6e68/frontend/src/docs/content/dashboard.mdx#L45-L59)使用运行和 PR 等事实。Linear 分开追踪执行和任务进度 | 模型可描述进度。版本归属、授权、必需检查、责任人和结果由宿主已有记录推导 |

## 如何判断是否真有改善

给同一位用户两组不同名称但同样结构的任务，交替两种布局的先后，让用户找出现在要回答的事、需要验收的交付、已经有人在修的失败，以及无法确认收到通知的更正。记录第一次正确操作用时、误点会话数、错误结案数和遗漏数。再让他找出一项已经验收且归档的报告。原型能验证分类和可操作性，不能代替这轮实际使用观察。
