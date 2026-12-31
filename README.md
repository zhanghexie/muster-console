# Muster Console

**Muster Console is an open-source platform for coordinating coding agents on Windows, macOS and Linux.**

Let Codex implement a feature while Claude Code tests it. Each workspace has its own dispatcher. Follow projects side by side, find decisions on the global board and reply from your phone when you step away.

[Website](https://muster-console.1479406235.workers.dev/en/) · [Download for desktop and Android](https://github.com/zhanghexie/muster-console/releases) · [Quick start](#quick-start) · [Pair your phone](#muster-mobile-app) · [简体中文](README.zh-CN.md)

https://github.com/user-attachments/assets/a75cf000-2dd2-43ff-b263-1c9d82d18d0e

![Workspace dispatchers respond side by side. In Stage Manager, select a live thumbnail to bring that project to the center.](docs/media/readme/en/workspaces.gif)

[Watch the full film · 2:48](https://muster-console.1479406235.workers.dev/en/#film) · [1080p original](apps/website/media/en/demo.mp4) · [English captions](apps/website/media/en/demo.vtt) · [Full screenshot](docs/media/readme/en/workspaces.png) · [Festival schedule](apps/website/example/index.html) · [Audio credits](docs/media/readme/audio-credits.md)

*Recorded with sample workspaces, scripted replies, a local CLI test program, sample workflows and an Android emulator.*

## Work across projects

Select a workspace name to switch projects, or open the chat button on its row to ask that dispatcher a question. Press **Ctrl + Shift + O** to open all workspace conversations. Each column keeps its own input and draft.

| Workspace | Ask this dispatcher | What the team is checking |
| --- | --- | --- |
| Festival schedule | Which case still fails? | Back-to-back sets flagged as conflicts |
| Venue guide | Can you mark the accessible entrance? | The East Gate route and offline map |
| Ticketing API | Can a second scan use another ticket? | Concurrent scans on two devices count as a single entry |

Use **Stage Manager** to read one conversation in depth. Switch layouts in the lower right to keep one chat in the center and the others in live thumbnails. Select a thumbnail to change focus, then return to the side-by-side layout with your drafts intact. The underlying workbench stays on the same project.

[Switch projects and delegate two tasks](docs/media/readme/en/switch-project.gif) · [Stage Manager screenshot](docs/media/readme/en/stage.png) · [Assigned sessions](docs/media/readme/en/delegate.png) · [Side-by-side chats](docs/features/scheduler-panel-entry.md) · [Layouts and shortcuts](docs/features/scheduler-stage-manager.md)

## Give several agents one goal

Each workspace has its own Dispatcher Agent. Start with a request that describes the outcome and who should work on it.

> Add a favorite button to the festival schedule. Have Codex build the interaction and Claude Code test for scheduling conflicts. Include two sets that run back to back.

**Delegate or launch a task yourself.** The dispatcher can break down a goal, open sessions and route work by difficulty. You can also choose an installed engine, a working directory and an optional isolated worktree. [See the engine settings](docs/media/readme/en/harness.jpg)

**Split a single project into panes.** Drag a session toward the top edge and pick a two- or three-pane layout. Put tests on the left and implementation on the right. Expand a pane to read it in full, then restore the layout. [Split view](docs/features/center-split.md)

**Send findings directly.** A test catches a bug. One set ends at 4 pm and the next starts at 4 pm, but the app flags a conflict. Claude Code can send the failing case and file path straight to Codex. In split view, the letter folds into an envelope in one session and unfolds in the other. The letter stays in both conversations. The sender can also check when the other agent read it. [Session mailboxes](docs/features/session-mailbox.md)

![The test agent sends a failing case. Both conversations keep a copy after the letter opens.](docs/media/readme/en/festival-mail.gif)

**Switch engines mid-conversation.** Change the engine in the dispatcher chat. The next engine gets recent excerpts and can look up earlier exchanges. Switching invalidates the previous engine’s context cache. [How the dispatcher carries history forward](docs/features/scheduler-session-storage.md)

## Find tasks that need your input

Press **Ctrl + Shift + G** to group sessions across workspaces by status on the global board. Open either card under **Needs you** to reply in the original session.

![Switch from status columns to a canvas grouped by workspace.](docs/media/readme/en/board.gif)

- **Backlog and filters.** Save an idea as a to-do before starting a session. Filter by workspace or panel. For workflow tasks, expand the workflow in the sidebar and open a run.
- **Canvas handoffs.** Use Auto layout to arrange connected sessions by workspace. Drag a connector from a session into blank space to fork, hand off work or add a note. The next agent can look up the original conversation.

[Watch a canvas handoff](docs/media/readme/en/canvas-handoff.gif) · [Global board](docs/features/global-board.md) · [Create a session from a connection](docs/features/free-canvas-create.md)

## Turn release checks into a workflow

Use `/workflow-new` in a dispatcher chat and describe what should happen on every release.

> Prepare the schedule. Run overlap tests and check the narrow phone layout in parallel. Collect failures and screenshots from both, then ask me to approve the release.

![Switch between a sequence, parallel checks and a release workflow with approval. Inspect the timing test settings and results.](docs/media/readme/en/workflow.gif)

1. **Define.** Workflows appear above work sessions in the sidebar. Use a single agent, a sequence, parallel branches, a team, conditions or a dynamic graph.
2. **Configure.** Set the name, schedule and default inputs below the graph. Select a node to edit roles, instructions, routing and worktree isolation in the side panel.
3. **Trace a run.** Open a run from the sidebar to see the graph above its execution log. Select a node to inspect its output or open the worker session. See why a branch stopped and what another branch delivered.

[Full graph](docs/media/readme/en/workflow.png) · [Node settings](docs/media/readme/en/workflow-settings.png) · [Workflow guide](docs/features/workflow-graphs.md)

## Give experts ongoing responsibilities

Think of an expert as a dedicated AI bot for your project. Give it a standing assignment, such as reviewing favorites after every schedule update. The dispatcher coordinates the project while each expert follows up in a separate conversation.

1. **Assign the work.** Talk to an expert directly or ask the dispatcher to send a brief. Add requirements as the project evolves.
2. **Delegate and schedule.** An expert can assign regression tests to its own workers and schedule a weekly summary. Scheduled tasks run while the workbench is open.
3. **Verify and report.** Workers send their findings to the expert, who checks the results and reports decisions and blockers to the dispatcher.

![The design expert receives a brief, delegates regression checks, reviews three results and replies to the dispatcher.](docs/media/readme/en/expert.gif)

[View the expert’s reply](docs/media/readme/en/expert.png) · [Experts](docs/features/expert-friends.md) · [Scheduled tasks](docs/features/prompt-tasks.md)

## Project memory

A week later, an agent is building an export for the favorites list. How will it know why two overlapping sets are still on the schedule?

> Remember this project decision. Fans can save overlapping sets. Show how many minutes overlap. Back-to-back sets never conflict.

Agent harnesses with access to the memory tools can retrieve saved decisions in the same workspace. Record the rule in a chat, then look it up from a CLI session while building calendar export. You can review the details in **Memory Center**.

- Search **Long-term knowledge** for “conflict” and trace the rule to its source. If the requirements change, edit the rule, disable it, or restore a previous version.
- Find the original conversation in the task history and follow how the memory system processed the decision. Task history and long-term knowledge are separate records.

![The calendar export plan beside a Memory Center search for “conflict” showing both the favorites rule and the overlap calculation.](docs/media/readme/en/festival-memory.png)

[Memory Center](docs/features/memory-panel.md) · [How storage and recall work](docs/features/memory-system.md)

## Read the diff without losing your place

**The horizontal virtual screen** keeps your place as you move between a conversation and the browser. Click the adjacent page to switch, or enable switching on hover. Each page keeps its width, so paragraphs keep their line breaks.

![Switch from the festival preview to the two sessions and back. Both saved sets and the overlap warning stay in place.](docs/media/readme/en/festival-screen.gif)

- **Review a line.** Click a line in the diff to send feedback with its file path, line number, and original text. Give parallel tasks separate Git worktrees. Review and merge an isolated task from the board, or authorize GitHub and open a pull request from **Git → PR**.
- **Restore your layout.** Expand one pane to read it, then restore the split. [Panel history](docs/features/panel-history.md) lets you return to an earlier arrangement of sessions.

### Terminal and files

Choose **Scan screen** to open a path or URL in terminal output. Paste a multiline request into the shared CLI composer, preview a screenshot and send them together. Read Markdown, PDFs and design images beside the conversation. [Watch terminal scanning and image input](apps/website/media/en/terminal.mp4)

### While an agent is working

Use **Hold for confirmation** to queue text or image drafts. Drag them into order or bring one back to the editor. Right-click a message you sent to browse the session by question and bookmark a decision. Keep your own follow-ups under **My reminders**.

Agents can build interactive answers. Filter a table to find the failing test, then switch between two timelines to see which sets actually overlap. Pan and zoom Mermaid diagrams in a reply. [See drafts, interactive reports, and history](docs/media/readme/en/little-things.gif)

![An interactive test report filtered to a false alarm for back-to-back sets.](docs/media/readme/en/details.jpg)

## Built-in browser

### Browse bookmarks like files

Each project has its own bookmark home page. The ranger-style columns show the parent folder, current directory and a preview side by side. Navigate with the arrow keys or `hjkl` and press `Enter` to open a page. Use `/` to search, `Space` to select multiple items and `e` to organize them. You can also search several engines at once.

![Navigate between festival folders with the keyboard, preview a bookmark and open the schedule.](docs/media/readme/en/browser-home.gif)

### You write the code. Your agent tests the page.

> Save the first two sets and check the overlap warning.

The agent reads the schedule, selects both stars and checks the 15-minute warning against the set times. You can inspect the page or take over at any point. Agents can also read docs, fill out forms and capture screenshots in the background. Several agents can work on different pages in parallel. Each tab an agent opens stays with its session.

![An agent saves two sets in the browser, reads the overlap warning and reports the result in chat.](docs/media/readme/en/agent-browser.gif)

[Bookmark home screenshot](docs/media/readme/en/browser-home.png) · [Browser check screenshot](docs/media/readme/en/agent-browser.png) · [Built-in browser](docs/features/builtin-browser.md)

## Continue on another computer over SSH

Keep Muster running on the remote computer with web access and SSH discovery enabled. Sign in with the same operating system account that runs Muster. The SSH service needs SFTP and local port forwarding. Only the SSH port needs to be reachable from your computer.

1. In the local desktop app, click **+** next to **Workspace**, then **Open remote workspace** in the **New workspace** dialog. Enter the SSH host, port and username. Choose a password, private key file or SSH agent.
2. Select **Find workspaces**. On first use, verify the SSH host fingerprint through a trusted channel.
3. Pick an open workspace by name and path. A separate window opens its existing sessions and tasks. Switching workspaces also changes the active workspace on the remote desktop.

Files and commands stay on the remote computer. Disconnecting leaves its tasks running. Manage discovery in **Settings → Devices & connections → This computer**. Older hosts can still connect with a private web URL. [Connection management and troubleshooting](docs/features/ssh-workspaces.md)

## Share local tasks with another computer

Open the same Git repository on both computers. The other computer needs your current commit and the selected model. In its **Settings → Devices & connections**, turn on **Accept tasks** for that project. On your computer, open **Execution devices** in the scheduler, add or select an SSH device, turn on **Share local tasks** and set the concurrency limit.

The first task runs locally. Additional eligible tasks can run in isolated worktrees using the other computer's model account. Commits return to the local task branch for review on your board. Under **This computer**, you can also set a local concurrency limit. [Dispatch rules and reconnection](docs/features/device-dispatch.md)

## Muster mobile app

Tasks keep running on your computers. Open **Recent chats** to catch up across devices, or filter the **Global board** by device, workspace, or status. Open a session to answer a question, review an approval request, or inspect images and diagrams. Supported chats also let you switch models and attach photos or files.

<p align="center">
  <a href="docs/media/readme/en/mobile-recent.png"><img src="docs/media/readme/en/mobile-recent.png" width="32%" alt="Recent chats with a pinned workspace"></a>
  <a href="docs/media/readme/en/mobile-board.png"><img src="docs/media/readme/en/mobile-board.png" width="32%" alt="Global board showing a question from Codex and conflict tests in progress with Claude Code"></a>
  <a href="docs/media/readme/en/mobile-answer.png"><img src="docs/media/readme/en/mobile-answer.png" width="32%" alt="A 15-minute overlap between two sets, with the option to keep both selected"></a>
</p>

*Captured with sample data on an Android emulator. Select any screenshot to see it at full size. The current source supports English and Simplified Chinese under **Recent chats → Settings → Language**.*

1. Open **Settings → Remote access → Muster mobile app** on the desktop and generate a pairing code.
2. Scan it from **Workspaces → Add device** on your phone and approve the pairing on your computer.
3. Devices on the same local network can pair directly. Across networks, installed desktop builds use Muster’s signaling service by default. You can also host your own.

Get the Android APK from [GitHub Releases](https://github.com/zhanghexie/muster-console/releases). Build iOS from source and sign it for a physical device. [Mobile builds](apps/mobile/README.md) · [Self-hosting](apps/mobile-signaling/SELF-HOSTING.md) · [How pairing works](docs/features/muster-mobile-app.md) · [Browser access](docs/features/web-access.md)

## Build tools for your workspace

- **My apps in the dispatcher panel.** Select the phone icon in the upper right to open tasks, reminders, Channel, and Reading. Connect a project inbox or Feishu group, give the dispatcher permission to reply in selected conversations, or subscribe to RSS and Atom feeds. Check off a task the dispatcher created in chat. [Watch the task update](docs/media/readme/en/shared-todo.gif)
- **Custom apps.** Ask the dispatcher to build an equipment checkout log. Record returns in the app or ask “Which devices are still on loan?” Share the app with other workspaces on the same machine. Each keeps its own data. [Dispatcher apps](docs/features/agent-apps.md)
- **Skills and extensions.** Save your review process as a project skill. Install an extension from the [Extension Center](docs/features/extension-center.md) or load a local one, then choose where to enable it. Extensions can add panels, toolbar actions, or tools via MCP.

![Daily reports, cube practice, code animation and the media studio.](docs/media/readme/en/extensions.jpg)

## Quick start

1. [Download a build](https://github.com/zhanghexie/muster-console/releases). Follow the [setup guide](docs/features/first-run.md) to check your tools and open a project folder as a workspace.
2. Under **Settings → Harness integrations**, check which coding agents you’ve installed and signed in to. The catalog includes Codex, Claude Code, Cursor, OpenCode, Gemini CLI, GitHub Copilot CLI, Kimi Code, and Qwen Code. Each task can use its own engine and working directory.
3. Set up the dispatcher’s model. To use **Muster Core**, connect a provider under **Settings → Models & input**. Try this first request. “Have one agent check the project’s startup instructions and another verify the test commands. Summarize what needs updating. Leave the files unchanged.”

### Run from source

Install Git, npm, and Node.js 24 LTS, then run the following commands.

```bash
git clone https://github.com/zhanghexie/muster-console.git
cd muster-console
npm ci
npm run dev
```

[Feature documentation](docs/README.md) · [Agent integrations](docs/features/gui-harness-integration.md) · [Packaging guide](docs/features/packaging.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

## License

Muster Console’s own source code is licensed under [MIT](LICENSE). Third-party components and media follow their respective licenses and attribution notices.
