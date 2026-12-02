export const frag: Record<string,string> = {
  '管理':'Manage',
  '运行详情与操作':'Run details and actions',
  '没有运行中的工作流':'No workflows are running',
  '在对话中描述需求，让 AI 创建工作流；也可输入 /workflow-new。':'Describe your needs in chat and let AI create the workflow, or enter /workflow-new.',
  '信任工作流版本': 'Trust workflow version',
  '确认信任': 'Confirm trust',
  '信任仅对这个版本生效。已启用的定时或事件触发可自动派发 Worker，并执行定义中的步骤。': 'Trust applies only to this version. Enabled scheduled and event triggers can automatically dispatch Workers and perform the defined steps.',
  '事件触发': 'Event trigger',
  '运行时参数绑定': 'Runtime argument bindings',
  '子工作流需各自通过信任校验。': 'Each child workflow needs its own trusted version.',
  '本次审批已在别处处理。': 'This approval has been resolved elsewhere.',
  '本次审批已取消。': 'This approval was cancelled.',
  '此审批请求已失效，请在运行页查看当前状态。': 'This approval request is no longer active. Check the run page for its current status.',
  '运行记录已损坏，无法读取。': 'The run record is corrupt and could not be read.',
  '子运行 {{runId}} 的记录已损坏。': 'The record for child run {{runId}} is corrupt.',
  '子运行 {{runId}} 的记录不存在。': 'The record for child run {{runId}} is missing.'
};
