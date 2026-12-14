import { engineList, route, symbol } from './art.mjs';

// The links and panels also work as a linear tour without JavaScript.
export function features(t, action, base) {
  const photo = (name, alt, width=1620, height=900) =>
    `<a class="still" href="media/${name}"><img loading="lazy" src="media/${name}" alt="${alt}" width="${width}" height="${height}"></a>`;
  const movie = (name, alt, poster=name+'.png', wide=false) =>
    `<figure class="clip${wide?' wide':''}">
      <video controls muted playsinline preload="none" poster="media/${poster}" aria-label="${alt}" src="media/${name}.mp4"></video>
      <figcaption>
        <button type="button" class="clip-toggle" hidden data-play="${t('播放','Play')}" data-pause="${t('暂停','Pause')}"></button>
        <a href="media/${poster}">${t('查看原图','Full screenshot')}</a>
      </figcaption>
    </figure>`;
  const shortcut = key => `<span class="keys"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>${key}</kbd></span>`;
  function tour(id, label, title, items, extra='', reverse=false) {
    return `<section id="${id}" class="tour${reverse?' reverse':''}" data-tour>
      <p class="label">${symbol(id)}${label}</p>
      <div class="tour-head">
        <h2>${title}</h2>
        <div class="tabs" aria-label="${label}" style="--count:${items.length}">
          ${items.map(item => `<a id="tab-${item.id}" href="#${item.id}">${item.tab}</a>`).join('')}
        </div>
      </div>
      ${id==='workflows'?route(t):''}
      <div class="xfade-stack">
        ${items.map(item => `<div class="scene" id="${item.id}">
          <div class="copy"><h3>${item.title}</h3>${item.paragraphs.map(p=>`<p>${p}</p>`).join('')}</div>
          ${item.media}
        </div>`).join('')}
      </div>
      ${id==='mail'?engineList(base):''}
      ${extra}
    </section>`;
  }
  const projects = tour('workbench',t('多工作区','Workspaces'),
    t('项目并行，进度一目了然。','Keep every project in view.'), [
      {
        id:'parallel', tab:t('并排对话','Side by side'),
        title:t('并排看进度，分别给指令。','Follow progress. Reply in place.'),
        paragraphs:[
          t('按 '+shortcut('O')+' 展开各工作区的调度对话。回复并排更新，哪个项目需要你，就在哪一列继续问。',
            'Press '+shortcut('O')+' to open dispatcher conversations side by side. See replies as they arrive and follow up in the right column.'),
          t('每个工作区保留自己的会话和输入草稿。临时切去处理别的项目，回来可以接着写。',
            'Each workspace keeps its own conversations and drafts. Switch projects and pick up where you left off.'),
        ],
        media:movie('workspaces',t('工作区调度并排回复，随后切换到台前调度','Live dispatcher conversations side by side, then in Stage Manager'),'workspaces.png',true),
      },
      {
        id:'stage', tab:t('台前调度','Stage Manager'),
        title:t('专注当前，也能看到其他进展。','Focus on one project at a time.'),
        paragraphs:[
          t('台前调度把当前对话放在中央，其他项目缩到侧边，仍能看到最新回复。',
            'Stage Manager puts one conversation in the center. Live thumbnails keep the other projects in sight.'),
          t('点缩略图就能把对应的调度切到台前，底下的工作台仍停在原项目。',
            'Select a preview to bring its dispatcher forward. The project open in the workbench underneath stays put.'),
        ],
        media:photo('stage.png',t('台前调度的实时缩略图和当前对话','Live project previews and the focused dispatcher')),
      },
      {
        id:'delegate', tab:t('拆解与派发','Delegate'),
        title:t('说出目标，让调度来分工。','Turn a goal into assignments.'),
        paragraphs:[
          t('每个工作区都有自己的调度 Agent。它能拆解任务、创建工作会话，把可以并行的部分交给不同的 Agent。',
            'Each workspace has its own dispatcher. It breaks down a goal, opens sessions and assigns independent tasks to different agents.'),
          t('在侧栏直接找调度跟进整体进度，也可以打开具体会话补充要求、检查交付物。',
            'Check in with the dispatcher from the sidebar or open an individual session to refine the instructions and review the work.'),
        ],
        media:movie('switch-project',t('切换工作区、打开调度并派发任务','Switch workspaces and delegate tasks from the dispatcher'),'delegate.png'),
      },
    ]);

  const collaboration = tour('mail',t('多 Agent 协作','Agent collaboration'),
    t('让 Agent 直接交换进展。','Let your agents compare notes.'), [
      {
        id:'split', tab:t('分屏与寄信','Split view & mail'),
        title:t('跨会话寄信，少一次复制粘贴。','Pass findings between sessions.'),
        paragraphs:[
          t('Agent 可以把测试结果、文件位置和下一步建议寄给另一个会话。收发双方都能在原对话里回看信件，寄件方还可以查到对方何时已读。',
            'Agents can send test results, file paths and next steps directly to another session. Both conversations keep the letter, and the sender can check when it was read.'),
          t('把会话拖到窗口上沿，选择分屏布局。需要细看时可以临时放大一格，再回到原布局。',
            'Drag a session to the top edge to choose a split layout. Expand a pane to inspect a detail, then restore the split.'),
        ],
        media:movie('festival-mail',t('分屏中的会话寄出并展开信件','Two sessions exchange a letter in split view')),
      },
      {
        id:'engines', tab:t('选择引擎','Choose engines'),
        title:t('任务不同，引擎也可以不同。','Choose an engine for each task.'),
        paragraphs:[
          t('调度可以拆解目标、创建会话，按任务难度选引擎。也可以手动新建任务，指定本机的引擎、目录和独立 Git 工作树。',
            'Let the dispatcher break down a goal, start sessions and choose engines by difficulty. Or pick an installed engine, a directory and an isolated Git worktree yourself.'),
          t('调度对话中途也能换引擎。新引擎会收到近期对话摘录，可以回查早先的消息。原引擎的上下文缓存会失效。',
            'Switch engines mid-chat. The next engine receives recent excerpts and can look up earlier messages. Switching invalidates the previous engine’s context cache.'),
        ],
        media:photo('harness.jpg',t('设置中的引擎接入列表','Available coding engines in Settings'),1440,900),
      },
    ],'',true);

  const board = tour('board',t('全局看板','Global board'),
    t('所有项目，<span>一张看板。</span>','Every project. <span>One board.</span>'), [
      {
        id:'status', tab:t('按状态查看','By status'),
        title:t('先看哪些任务在等你。','See what needs you first.'),
        paragraphs:[
          t('按 '+shortcut('G')+' 汇总各工作区的会话。按状态分列后，打开「需要你」里的任务，直接回到原对话答复。',
            'Press '+shortcut('G')+' to group sessions from across workspaces by status. Open a card under Needs you to reply in the original conversation.'),
          t('按工作区和面板筛选，暂时不做的事先放进代办。工作流任务集中在各自的运行记录里。',
            'Filter by workspace or panel. Keep ideas in the backlog until you’re ready. Find workflow tasks under their runs in the sidebar.'),
        ],
        media:movie('board',t('从状态分列切换到按工作区自动布局的自由画布','Switch from status columns to a canvas grouped by workspace'),'board.png',true),
      },
      {
        id:'handoff', tab:t('画布交接','Canvas handoff'),
        title:t('拉一条线，交给下一个 Agent。','Draw a connection to hand off work.'),
        paragraphs:[
          t('从会话卡片拉一条线到空白处，选择「交接」，写下后续要求。接手的 Agent 可以回查原对话，了解之前的决定。',
            'Drag from a session card to empty space, choose Handoff and describe the next step. The new agent can look back through the original conversation.'),
          t('沿线也能分叉会话、添加便签。点「自动布局」，按工作区整理卡片，再按连线理清上下游。',
            'Fork a session or attach a note from the same menu. Auto layout groups cards by workspace and arranges connected tasks in order.'),
        ],
        media:movie('canvas-handoff',t('在自动排好的画布上拖线创建交接任务','Start a handoff from an automatically arranged canvas'),'canvas-handoff.png',true),
      },
    ]);

  const automation = tour('workflows',t('工作流','Workflows'),
    t('一次编排，<span>反复执行。</span>','Set it up once. <span>Run it again.</span>'), [
      {
        id:'flow', tab:t('流程全图','Workflow graph'),
        title:t('能并行的分头做，需要确认的等你。','Run branches in parallel. Keep approvals in your hands.'),
        paragraphs:[
          t('在调度对话里输入 <code>/workflow-new</code>，用自然语言描述一套流程。打开流程图，检查步骤的先后关系和分支。',
            'Type <code>/workflow-new</code> in a dispatcher chat and describe the process. Review the order of steps and branches in the graph.'),
          t('让互不依赖的步骤同时运行，等各分支交付后再汇总。需要你把关的地方，加一个人工确认节点。',
            'Run independent steps in parallel, collect their outputs at a join and add a human checkpoint where you want the final say.'),
        ],
        media:movie('workflow',t('切换工作流，查看节点配置、执行记录与测试结果','Compare workflows and inspect node settings, the execution log and test results'),'workflow.png',true),
      },
      {
        id:'nodes', tab:t('节点配置','Node settings'),
        title:t('逐个节点指定职责。','Assign each step a role.'),
        paragraphs:[
          t('打开工作流，在图下方设置名称、定时规则和默认参数。点选节点，在侧边浮卡中编辑职责和提示词，指定引擎和隔离工作树。',
            'Edit the name, schedule and defaults below the graph. Select a node to configure its role, instructions, agent and isolated worktree in the side panel.'),
          t('在侧栏展开工作流，打开一次运行。上面看执行图，下面看执行记录。点节点查看产出，或回到负责这一步的会话。',
            'Expand a workflow in the sidebar and open a run. See the execution log below the graph. Click a node to review its output or open the worker conversation.'),
        ],
        media:photo('workflow-settings.png',t('选中检查节点，查看职责和执行配置','A selected check with its role and worker configuration')),
      },
    ],`<div class="notes">
      <div><h3>${t('灵活组合执行方式','Compose the steps')}</h3><p>${t('可选单 Agent、顺序、并行、团队、条件图或动态图，按任务需要组织执行。','Choose a single agent, a sequence, parallel branches, a team, a conditional graph or a dynamic graph.')}</p></div>
      <div><h3>${t('回看每次运行','Review each run')}</h3><p>${t('沿执行图查看节点状态、负责的会话和交付物，定位卡住的步骤。','Trace a blocked step to its status, assigned session and output in the execution graph.')}</p></div>
      <div><h3>${t('按计划启动任务','Schedule recurring work')}</h3><p>${t('让调度设置定时任务。工作台运行时按计划触发，每次都可以回到对应会话继续问。','Schedule tasks with the dispatcher. While the workbench is running, each task starts on schedule and keeps a conversation for follow-ups.')}</p></div>
    </div>`,true);

  const knowledge = `<section id="memory" class="duo">
    <div class="feature" id="experts">
      <p class="label">${symbol('expert')}${t('专家朋友','Experts')}</p>
      <h2>${t('把长期任务交给专家朋友。','Give experts ongoing responsibilities.')}</h2>
      <p>${t('让设计专家持续打磨体验，让测试专家跟进每次回归。每位专家都有独立的对话，能派自己的 Worker、安排定时任务、核验结果，再向主调度汇报。主调度专注全局，你也可以直接找专家调整方向。',
        'Let a design expert follow the user experience and a testing expert handle regressions. Each can delegate to workers, schedule checks, verify results and report back. Talk to any expert directly while the dispatcher coordinates the project.')}</p>
      ${movie('expert',t('专家接下委托，安排 Worker 检查，核验结果后向主调度回信','An expert delegates a check, reviews the results and replies to the dispatcher'),'expert.png',true)}
    </div>
    <div class="feature">
      <p class="label">${symbol('memory')}${t('项目记忆','Project memory')}</p>
      <h2>${t('换个会话，沿用项目约定。','Carry decisions into new chats.')}</h2>
      <p>${t('在同一工作区，接入记忆工具的不同 Harness 能按需查回已保存的约定。到记忆中心查看来源、修订长期知识，或停用和恢复历史版本。任务历史和整理记录让每条决定都有迹可循。',
        'Agent harnesses with memory tools can look up saved decisions in the same workspace. In Memory Center, trace a rule to its source, edit or disable it, or restore an earlier version. Review the original task and how the memory was recorded.')}</p>
      ${photo('festival-memory.png',t('会话对照记忆中心的长期知识','A conversation alongside saved project knowledge'),1510,832)}
    </div>
  </section>`;

  const coding = tour('coding',t('编程工作台','Coding workbench'),
    t('点进预览，回到原来那一行。','Check the preview. Keep your place.'), [
      {
        id:'screens', tab:t('虚拟屏','Virtual screen'),
        title:t('切换面板，保留阅读位置。','Switch panels without reflow.'),
        paragraphs:[
          t('虚拟屏让会话、浏览器和 Git 差异视图各自保留宽度。点击或悬停切到相邻面板，回来时段落和滚动位置都没变。',
            'Virtual screens preserve the width of your chats, browser and Git diff. Click or hover to switch panels and come back to the same line.'),
          t('把常用会话排成一组，以后可以从面板历史找回整套布局。',
            'Arrange sessions side by side and bring the whole layout back from panel history.'),
        ],
        media:movie('festival-screen',t('在分屏对话和内置浏览器间往返，保持页面状态','Move between split view and the browser without losing your place'),'preview.png'),
      },
      {
        id:'terminal', tab:t('终端与文件','Terminal & files'),
        title:t('从终端输出直达源码。','Go from terminal output to source.'),
        paragraphs:[
          t('点终端的「识屏」，打开输出里提到的文件路径或网址。在 CLI 统一输入框里粘贴多行文字、预览图片，一起发送。把 Markdown、PDF 或设计图放到对话旁核对。',
            'Detect file paths and links in terminal output. Paste text, preview images and send both from the shared CLI composer. Open Markdown, a PDF or a design beside the conversation.'),
        ],
        media:movie('terminal',t('从测试输出跳到源码，在 CLI 统一输入框发送文字与图片','Open source from test output and send text with a screenshot to a CLI agent'),'terminal.jpg'),
      },
      {
        id:'reports', tab:t('交互式回答','Reports'),
        title:t('在回答里筛选、查看和追问。','Explore an answer in place.'),
        paragraphs:[
          t('让 Agent 在回答里生成交互式 UI。在表格里筛选结果，切换时间轴对比数据，再继续追问。回复里的 Mermaid 图可以放大、拖动。',
            'Filter a table or switch between timelines right inside a reply, then ask a follow-up. Pan and zoom Mermaid diagrams in replies.'),
          t('右键点自己的消息，按提问翻历史，把关键决定加到书签。需要跟进的事放进会话的「我的提醒」。',
            'Right-click your own message to browse past questions. Bookmark key decisions and leave follow-ups in My reminders.'),
        ],
        media:movie('little-things',t('筛选表格、切换时间轴、设置提醒、排列草稿、查看图表和历史书签','Filter a report, compare timelines and explore reminders, drafts, diagrams and bookmarks'),'details.jpg'),
      },
    ],`<div class="notes">
      <div><h3>${t('差异上逐行批注','Comment on a changed line')}</h3><p>${t('在差异里点一行写意见。文件路径、行号和原文会一起发给 Agent，省去复制粘贴。','Select a line in the diff. Your comment reaches the agent with the file path, line number and original text.')}</p></div>
      <div><h3>${t('独立工作树，分别验收','Review changes separately')}</h3><p>${t('并行任务各用一棵 Git 工作树。在看板上验收并合入，或授权 GitHub 后从「Git → PR」发起拉取请求。','Use a Git worktree for each task. Accept and merge from the board, or authorize GitHub and open a pull request from Git → PR.')}</p></div>
      <div><h3>${t('下一条消息，先留着','Queue the next question')}</h3><p>${t('等回复时，把文字或图片放进「留待确认」队列。拖动调整顺序，随时取回一条继续编辑。','While the agent works, queue text or images for manual sending. Drag to reorder or take a draft back for another edit.')}</p></div>
    </div>`);

  const browser = `<section class="workspace" id="browser">
    <div class="copy">
      <p class="label">${symbol('bookmarks')}${t('内置浏览器 · 收藏首页','Built-in browser · Bookmarks')}</p>
      <h2>${t('像浏览文件一样，浏览你的收藏。','Browse bookmarks like files.')}</h2>
      <p>${t('每个项目都有自己的收藏首页。像在 ranger 里一样，左栏看上一级，中栏切换目录，右栏随选择更新预览。',
        'Each project has its own bookmark home page. The ranger-style layout keeps the parent folder on the left, the current directory in the middle and a live preview on the right.')}</p>
      <p>${t('用方向键或 <kbd>hjkl</kbd> 穿梭目录，回车打开网页。按 <kbd>/</kbd> 搜索、<kbd>Space</kbd> 多选、<kbd>e</kbd> 整理，全程不用切到鼠标。',
        'Navigate with the arrow keys or <kbd>hjkl</kbd> and press Enter to open a page. Use <kbd>/</kbd> to search, <kbd>Space</kbd> to select multiple items and <kbd>e</kbd> to organize them.')}</p>
    </div>
    ${movie('browser-home',t('用键盘切换多级收藏目录、预览内容并打开网页','Browse nested bookmarks, preview a selection and open a page using the keyboard'))}
  </section>
  <section class="workspace" id="agent-browser">
    <div class="copy">
      <p class="label">${symbol('browser')}${t('内置浏览器 · AI 操作','Built-in browser · Automation')}</p>
      <h2>${t('你在写代码，AI 在操作网页。','You write the code. Your agent tests the page.')}</h2>
      <p>${t('让 Agent 在后台阅读文档、点击按钮、填写表单，或截图反馈。改完一个交互，就能让它在网页上试一遍，核对结果再回报。',
        'Ask an agent to read docs, click buttons, fill out forms or capture screenshots in the background. After a change, have it try the interaction and report what the page shows.')}</p>
      <p>${t('多个 Agent 可以并行操作不同页面。它们打开的标签跟随各自的会话，你随时可以查看进度或接手操作。',
        'Agents can work on different pages in parallel. Each tab an agent opens stays with its session. You can inspect the page or take over at any time.')}</p>
    </div>
    ${movie('agent-browser',t('Agent 读取网页、点击控件并在对话里核对页面反馈','An agent reads the page, clicks two controls and reports the result in chat'))}
  </section>`;

  const tools = tour('tools',t('应用与扩展','Apps and extensions'),
    t('把常用工具带进工作区。','Build tools for your workspace.'), [
      {
        id:'todo', tab:t('我的应用','My apps'),
        title:t('和调度共用待办与提醒。','Your dispatcher adds it. You check it off.'),
        paragraphs:[
          t('点桌面调度面板右上角的手机图标，打开「我的应用」。让调度把对话里的行动项加到待办，完成后直接勾选。',
            'Select the phone icon in the desktop dispatcher to open My apps. Share tasks and reminders with your dispatcher and check off each release item.'),
          t('在 Channel 绑定项目邮箱或飞书群聊，只授权调度在指定会话里回复。用「阅读」订阅 RSS 和 Atom。',
            'Connect an inbox or a Feishu group in Channel. Allow replies in selected conversations. Use Reading to follow RSS and Atom feeds.'),
        ],
        media:movie('shared-todo',t('在我的应用中勾掉调度创建的验收待办','Check off a release task created by the dispatcher'),'shared-todo.png'),
      },
      {
        id:'extensions', tab:t('技能与扩展','Skills & extensions'),
        title:t('让每个项目用自己的工具。','Choose tools for each project.'),
        paragraphs:[
          t('把审阅步骤写成项目 Skill。从扩展中心安装或加载本地扩展，按工作区启用。扩展能增加面板、顶栏操作，也能通过 MCP 接入工具。',
            'Save your review process as a project skill. Install extensions from the Extension Center or load them locally. Enable panels, toolbar actions and MCP tools per workspace.'),
          t('让调度按需求创建应用。你可以直接操作界面，也能在对话中调用它。应用可共享给本机其他工作区，各自保存数据。',
            'Ask the dispatcher to build a custom app. Use it through its interface or from a conversation. Share the app across workspaces on this computer. Each keeps its own data.'),
        ],
        media:photo('extensions.jpg',t('工作日报、魔方练习室、代码动画和媒体创作台','Daily reports, cube practice, code animation and a media studio'),1938,1218),
      },
    ],'',true);

  const phones = [
    ['recent', t('最近对话','Recent chats'),t('跨设备最近对话与置顶会话','Recent and pinned conversations across devices')],
    ['board', t('全局看板','Global board'),t('Codex 等待答复，Claude Code 正在测试','Codex awaits a reply while Claude Code runs tests')],
    ['answer', t('答复提问','Reply'),t('在手机会话内选择答复','Select a response on the phone')],
  ];
  const mobile = `<section class="workspace" id="mobile">
    <div class="copy"><p class="label">${symbol('mobile')}Muster · Android / iOS</p>
      <h2>${t('人离开电脑，任务还在跑。','Step away. Stay in the loop.')}</h2>
      <p>${t('在「最近对话」查看多台电脑的会话。在全局看板按设备、工作区和状态筛选，打开任务就能答复提问、处理审批、查看图片和图表。支持的会话还可以换模型、添加照片和文件。',
        'Catch up across computers in Recent chats. Filter the board by device, workspace or status. Open a task to reply, review approvals or inspect images and diagrams. Supported chats let you change models and attach photos and files.')}</p>
      <p>${t('电脑上打开「设置 → 远程访问 → Muster 手机 App」生成配对码。手机上从「工作区 → 添加设备」扫码，再在电脑上确认授权。',
        'Generate a pairing code under Settings → Remote access → Muster mobile app on desktop. Scan it from Workspaces → Add device on your phone and approve the pairing on the computer.')}</p>
      <p>${t('同一局域网直接配对。跨网时，桌面安装版默认使用官方信令，也可以自己部署。','Pair directly on a local network. Across networks, installed desktop builds use the official signaling service by default. You can also host your own.')}</p>
      <div class="related">${action('hosting.html',t('自托管指南','Self-hosting guide'))}</div>
    </div>
    <figure><div class="phones">${phones.map(([key,label,alt])=>`<a href="media/mobile-${key}.png"><img loading="lazy" width="1080" height="2400" src="media/mobile-${key}.png" alt="${alt}"><span>${label}</span></a>`).join('')}</div>
      <figcaption>${t('Android 模拟器演示。源码支持中英文，可在「最近对话 → 设置 → 语言」切换。','Android emulator with sample data. Switch between English and Simplified Chinese in Recent chats → Settings → Language in the source build.')}</figcaption>
    </figure>
  </section>`;
  return projects + collaboration + board + automation + knowledge + coding + browser + tools + mobile;
}
