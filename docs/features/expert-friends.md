# 专家朋友

主调度可以为工作区创建长期负责某块功能的专家朋友。专家有名称、专长、负责功能、资料路径、独立会话和固定头像。调度优先根据用户指名、已登记的功能归属和专长选择专家。同一事项的补充说明交给已有专家。单个工作区可以保有 7 位未归档专家，创建时从子代理头像中随机选取尚未被同区其他专家使用的头像。

## 调度与权限

- 主调度通过 `host.experts.run` 查看、创建、更新和委派专家，控制暂停、恢复、归档及接管。创建专家只保存资料，实际委派以持久邮箱投递启动会话。专家完成回报后可接新事项，后续指令附在尚未完成的原委派上。
- 本区调度也可通过 `host.sessions.observe` 按名称或短 ID 找到专家。目录和详情带专长与状态，完整资料从专家名册读取。
- 专家可按档位派普通子代理，并查看、停止、恢复和归档自己负责的 Worker。回信按可信父会话路由。主调度接管时收到尚未处理的 Worker 邮件全文和原主题，接管期间的来信按已确认的归属投递。专家可用现有的提问、审批和等待工具，或通过 `host.experts.status` 保存状态和汇报。正式验收、直接合入、工作区配置和创建专家朋友由主调度发起。
- 工具目录根据持久会话身份裁剪，执行时复核真实动作、来源目录及目标。Expert 角色保存在会话登记中，由创建服务写入。归档后停止唤醒并保留会话。专家有未归档的 Worker 或已启用定时任务时，主调度可先处理或接管它们。

## 定时任务与会话接续

专家的 `host.automations.run` 可以创建和管理自己工作区、自己来源目录内的定时任务。管理器在触发时检查所有者、目录和运行权限，将新 Worker 绑定到该专家。立即执行直接返回本次运行 ID 和已创建的 Worker 会话 ID。暂停会挂起专家的定时触发和模型接收，来信仍然落盘。恢复重新排定定时任务并由既有邮箱机制检查待处理来信。

会话记录用 GUI Runtime 和宿主范围读取。上报及委派用确定的邮箱幂等键，宿主据真实回执区分已保存、已处理与已完成。里程碑、阻塞和验收结论以邮件送达调度，主题带专家名称和阶段，正文为专家的报告。 [会话邮箱](session-mailbox.md) · [定时任务](prompt-tasks.md)

## 桌面入口

单窗调度在记忆图标旁显示叠放的专家头像，并排列在当前列标题栏显示同一入口。悬停或点开后横排头像，聚焦或悬停显示专长及状态，点击头像打开同一正文区域内的详情。读详情和切换头像只读取资料和会话，审批卡保持可操作。关闭详情回到原调度。 [调度面板](scheduler-panel-entry.md)

## 关键入口

| 位置 | 职责 |
| --- | --- |
| `src/main/expertFriends.ts`、`expertFriendPolicy.ts` | 专家资料、委派、汇报、执行范围和关系校验 |
| `src/main/capabilities/catalog/experts.ts`、`hosts/experts.ts` | 主调度及专家的工具合同 |
| `src/main/tasks/manager.ts`、`capabilities/hosts/services.ts` | 任务所有者、暂停与执行校验 |
| `src/main/ipc/expertFriends.ts`、`src/renderer/src/panels/ExpertFriends.tsx` | 按工作区读取名册、查看详情及头像切换 |
| `resources/skills/experts/SKILL.md` | 调度与专家的工具用法，由宿主安装 |

验证入口为 `test/unit/node-main/expert-friends.spec.ts`、`test/unit/expert-friends.spec.tsx` 和 `test/e2e/expert-friends.spec.ts`。分别验证身份与权限、头像交互以及真实 Electron 下的调度委派与定时 Worker 归属。
