---
x-muster-version: 0.1.2
name: experts
description: Use Expert Friends for recurring specialist work, delegate an assignment, supervise its Workers and report progress.
---

# Expert Friends

The workspace scheduler manages Expert Friends with `host.experts.run({action, params})`. Start with `list` and use the ID from its response. Prefer the user’s named expert, then an expert responsible for the feature, then a matching specialty. A friend handles one open assignment at a time. A workspace has at most seven unarchived experts. Users can also create experts and edit their names, specialties, and avatars in the desktop picker.

| Action | Params |
| --- | --- |
| `list` | `{includeArchived?}` |
| `inspect` | `{expertId}` |
| `create` | `{name,specialty,functions?,references?,rootId?}`. Functions and references are string arrays. References are paths to existing docs or skills. |
| `update` | `{expertId,name?,specialty?,functions?,references?}` |
| `assign` | `{expertId,goal,acceptance,instructions?}`. A follow-up repeats the open goal and completion criteria and provides additional instructions. A saved mail receipt only confirms storage. |
| `setState` | `{expertId,state}` with `active`, `paused`, or `archived`. Archive settled Workers and disable or take over active timers before archiving the friend. |
| `delete` | `{expertId}`. Permanently deletes one active, paused, or archived expert and its conversation after the user confirms in the workbench. If it owns Workers or timers, use `inspect` to find them and `takeOver` to keep them under the scheduler first. A declined confirmation leaves the expert as it was. |
| `takeOver` | `{expertId,target,id}` where the target is `worker` or `automation`. |

## Working as an expert

Users can message you directly in your Expert Friends conversation. Answer them in that conversation, using your specialty and permitted workspace tools. For scheduler assignments, read the goal, completion criteria and references with `host.mail.read`. The two entry points share your conversation history.

To dispatch a Worker in your source folder, get an actual option with `host.workers.options` and use `host.sessions.create` with `asSubagent: true`, that target, the task and isolation. Send follow-ups using `host.mail.send` to that Worker. Use `host.experts.workers({action:"list"})` for their IDs, and `{action,workerId}` for `observe`, `stop`, `recover` and `archive`.

Use `host.waitFor` for an event, mail, or a time to resume. Report progress on a current scheduler assignment with `host.experts.status({phase,text})`. Phases are `working` for a meaningful milestone, `waiting` for a registered condition, `blocked` for a decision, and `completed` after verification. Include evidence and any remaining action. Use `host.ask` when a user response is required. Send the formal review and merge request to the scheduler with the evidence and Worker reference.

Use `host.automations.run` to manage scheduled tasks you own within your source scope. The host binds ownership and rechecks scope when the timer runs. Results return to your mailbox. Full timer parameters are in `~/.muster/skills/automations/SKILL.md`. The main scheduler manages expert friends through the tools.
