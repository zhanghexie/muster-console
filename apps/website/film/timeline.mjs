// Seconds are on the half-second pulse of the original score. The same cut
// drives both edits, the captions and the chapter links on the site.
export const chapters = [
  ['brand', '多工作区并行', 'Parallel workspaces'],
  ['switch', '派发与分屏', 'Delegation and split view'],
  ['mail', '寄信与交接', 'Mail and handoffs'],
  ['flow', '工作流与专家', 'Workflows and experts'],
  ['workbench', '编程工作台', 'Coding workbench'],
  ['phone', '手机与应用', 'Mobile and apps'],
];
const rows = [
  ['brand', 3.5, 'title', '集序', 'Muster Console', '开源的多 Agent 协作与调度平台', 'Open-source multi-agent orchestration', 'slide:0.35'],
  ['parallel', 6, 'wide', '多工作区，并行推进。', 'Run projects in parallel.', '音乐节排期、场地导览和票务服务，各有一位调度在跟进。', 'Each project has its own dispatcher for scheduling, venue maps or ticketing.', 'slide:0.38 click:1.38 click:1.61 click:1.86'],
  ['stage', 5, 'wide', '台前调度，专注一个项目，兼顾全局。', 'Focus on one project. Keep the rest in sight.', '把排期切到台前，左边还能看到导览和票务的进展。', 'Bring the schedule forward. Maps and ticketing stay live on the left.', 'click:0.33 slide:1.82 slide:3.28'],
  ['switch', 5.5, 'wide', '工作区随时切换，对话接着聊。', 'Switch workspaces. Pick up where you left off.', '看完导览和票务，回到排期，找调度聊聊收藏功能。', 'After checking maps and tickets, return to the schedule to plan favorites.', 'click:0.66 click:1.91 click:3.24'],
  ['delegate', 6, 'side', '说出目标，|调度来分工。', 'Set the goal.|Let agents|share the work.', '一位 Agent 做收藏交互，另一位检查时间冲突。', 'One agent builds favorites. Another checks for conflicts.', 'click:0.5 double:1.64'],
  ['harness', 4, 'wide', '你熟悉的 Agent，可能都支持了。', 'Your favorite agents may already be here.', '做收藏用 Codex，测冲突用 Claude Code。', 'Use Codex for favorites and Claude Code for the overlap tests.', 'click:1.55'],
  ['manual', 4, 'side', '也可以|手动指定。', 'Or choose|for yourself.', '再加一项窄屏验收，自己选引擎和工作目录。', 'Choose the agent and folder for a narrow-screen check.', 'click:1.1 click:2.58'],
  ['split', 4.5, 'wide', '多种组合，自由分屏。', 'Mix and match split layouts.', '左边看冲突测试，右边对照收藏交互。', 'Compare the overlap tests on the left with the favorites UI on the right.', 'click:0.84 slide:1.98'],
  ['mail', 9, 'wide', '多个会话，自由对话。', 'Let sessions talk to each other.', '测试会话发来一个误报。两场演出在 16:00 首尾相接。', 'The test agent sends a false alarm. One set ends at 16:00, just as the next begins.', 'mail-out:2.05 mail-in:3.51'],
  ['board', 4.5, 'wide', '全局看板，会话状态一目了然。', 'Every session’s status, at a glance.', '排期和导览都有问题等你答复，票务测试还在跑。', 'Scheduling and maps need answers. Ticketing tests are still running.', 'click:1.08 slide:1.37'],
  ['canvas', 5, 'wide', '自由视图，看清会话关系，轻松交接。', 'See how sessions connect. Hand off on the canvas.', '从「收藏演出」拉出一条线，把日程导出交给新会话。', 'Drag from Saved sets to hand calendar export off to a new session.', 'slide:0.81 click:2.34'],
  ['flow', 6, 'wide', '多种工作流，支持串行、并行与审批。', 'Build workflows with sequences, branches and approvals.', '先整理排期，再并行检查冲突和布局，汇总后由你确认发布。', 'Prepare the schedule, check timing and layout in parallel, then approve the release.', 'click:0.99 click:2.44 click:3.89'],
  ['flowrun', 5.5, 'wide', '运行工作台，进度和结果一起看。', 'Track progress and inspect results in one view.', '打开发布前的检查记录，核对冲突测试结果，再决定是否发布。', 'Open the run and review the timing checks before deciding whether to publish.', 'click:0.6 slide:0.88 click:1.58 click:2.82'],
  ['friends', 12.5, 'wide', '调度管全局，专家盯长线。', 'The dispatcher coordinates. Experts follow through.', '把音乐节的交互设计交给专家，持续跟进体验与验收。', 'The design expert delegates regression checks and reports back after each update.', 'click:0.62 slide:2.5 click:4.17 click:8.55 slide:9.94'],
  ['remember', 3.5, 'wide', '长期记忆，记住项目约定。', 'Give project decisions a lasting home.', '请记住，即使时间冲突，也保留两场收藏。', 'Save the rule for this project. Keep both favorites even when they overlap.', 'click:0.46'],
  ['lookup', 5, 'reverse', '跨 Harness |共享记忆。', 'Shared memory|across agent|harnesses.', '换到 CLI 做日程导出，也能查到保留两场的约定。', 'The CLI session finds the same rule and keeps both sets on export.', 'slide:0.5 click:2.03'],
  ['memory', 3.5, 'wide', '记忆中心，追溯每条约定。', 'Trace decisions in Memory Center.', '搜「冲突」，回看哪些场次该提醒，哪些可以直接收藏。', 'Search for “conflict” to review when fans should see a warning.', 'click:0.36 slide:1.16'],
  ['workbench', 3.5, 'bridge', '也是一个精心打磨的', 'And a thoughtfully crafted', 'AI 编程工作台。', 'AI coding workspace.', 'slide:0.42'],
  ['details', 7, 'wide', '交互式 UI，展示更直观，操作更方便。', 'Interactive answers you can explore.', '先筛出误报，再切换时间轴，对比首尾相接和重叠 15 分钟的两种情况。', 'Filter the false alarm, then compare back-to-back sets with a 15-minute overlap.', 'click:1.01 slide:3.37 click:4.56'],
  ['terminal', 4.5, 'reverse', '终端|智能识屏。', 'Smart links|in terminal|output.', '点一下测试输出里的路径，直达冲突判断的第 7 行。', 'Open the file from the test output, right at line 7.', 'click:0.78 click:1.86 click:2.5'],
  ['composer', 6.5, 'wide', 'CLI 统一输入框，粘贴文字、发送图片。', 'Paste text and send images to CLI agents.', '把验收要求和演出表截图一起发过去，核对重叠提示。', 'Send the checklist with a screenshot so the agent can check the warning.', 'click:0.35 click:1.48 click:2.71 click:4.68'],
  ['virtual', 4.5, 'wide', '虚拟屏常驻，切换时布局不变。', 'Keep your layout with a virtual screen.', '滑到 Git 核对修改，切回来时，测试结果还在原来的位置。', 'Slide over to the Git diff and back. The test results stay right where you left them.', 'slide:1.08 slide:3.32'],
  ['browser', 6.5, 'wide', '收藏首页，指尖畅游。', 'Navigate bookmarks from your keyboard.', '用方向键穿梭收藏目录，回车打开音乐节演出表。', 'Browse folders with the arrow keys and press Enter to open the festival schedule.', 'click:0.80 click:1.47 click:2.14 click:2.90 click:3.73 double:4.74'],
  ['result', 7.5, 'wide', '浏览器，AI 也能用。', 'Let your agent use the browser.', '让 Agent 试着收藏两场演出，检查冲突提示是否正确。', 'Ask the agent to save both sets and check the 15-minute overlap warning.', 'click:0.62 click:1.87 click:2.80'],
  ['reminder', 2.5, 'wide', '会话提醒。', 'Session reminders.', '别忘了在手机上验收重叠提示。', 'Remember to check the warning on mobile.', 'click:0.36'],
  ['queue', 3.5, 'wide', '消息排队，手动发送。', 'Queue messages. Send when ready.', '先核对 16:00 的边界，再试试取消收藏。', 'Check the 16:00 boundary, then try removing a favorite.', 'click:0.66 click:1.62'],
  ['diagram', 2.5, 'wide', '对话里直接看 Mermaid 图表。', 'Read Mermaid diagrams in chat.', '把收藏时的判断逻辑画出来。', 'Map out when a saved set triggers a warning.', 'slide:0.44'],
  ['bookmark', 3, 'wide', '历史书签，快速回看。', 'Jump back with bookmarks.', '给这段讨论加个书签，验收时再回来看。', 'Bookmark the decision for the final review.', 'click:0.68 click:1.8'],
  ['phone', 7.5, 'phone', '离开电脑，|手机接着做。', 'Away from your desk?|Pick up on mobile.', '从全局看板打开提问，选中「保留两场，提示重叠时长」。', 'Open the question on the board and choose to keep both sets.', 'slide:0.28 click:1.47 click:3.62 click:5.4'],
  ['todo', 5, 'reverse', '给调度配了|一部手机，|你也能操作。', 'Your dispatcher|has a phone.|You can use it too.', '调度把验收任务加入待办，你确认收藏提示后勾选完成。', 'Your dispatcher adds a task. You test favorites on mobile and check it off.', 'slide:0.55 click:3.75'],
  ['extensions', 7, 'quad', '扩展应用，把常用工具带进工作台。', 'Extend your workspace with apps.', '工作日报、魔方练习室、代码动画、媒体创作台。', 'Daily reports, cube practice, code animation and a media studio.', 'slide:0.34 double:3.08'],
  ['end', 4, 'end', '集序', 'Muster Console', '开源的多 Agent 协作与调度平台', 'Open-source multi-agent orchestration', ''],
];
let cursor = 0;
export const timeline = rows.map(([id,duration,layout,zh,en,subZh,subEn,audio]) => {
  const start = cursor;
  cursor += duration;
  const cues = audio ? audio.split(' ').map(cue => {
    const [kind, time] = cue.split(':');
    return { kind, at: Number(time) };
  }) : [];
  return { id, duration, start, layout, zh, en, subZh, subEn, cues };
});
export const duration = cursor;
export const timecode = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':');
