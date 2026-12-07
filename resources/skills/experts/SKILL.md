---
x-muster-version: 0.1.3
name: experts
description: Coordinate work with Expert Friends through the standard mailbox, and manage the experts and their owned Workers.
---

# Expert Friends

The workspace scheduler manages Expert Friends with `host.experts.run({action, params})`. Start with `list` and use the exact expert ID from its response as the `to` value in `host.mail.send({to,text,subject?})`. Send instructions and follow-ups as normal mail. Read replies with `host.mail.read()`. The saved receipt confirms that the mail is stored.

A workspace has at most seven unarchived experts. Users can create experts and edit their names and avatars in the desktop picker.

| Action | Params |
| --- | --- |
| `list` | `{includeArchived?}` |
| `inspect` | `{expertId}` |
| `create` | `{name,rootId?}`. Creates an expert conversation with a built-in avatar. |
| `update` | `{expertId,name}` |
| `setState` | `{expertId,state}` with `active`, `paused`, or `archived`. Archive settled Workers and disable or take over active timers before archiving the friend. |
| `delete` | `{expertId}`. Permanently deletes one active, paused, or archived expert and its conversation after the user confirms in the workbench. If it owns Workers or timers, use `inspect` to find them and `takeOver` to keep them under the scheduler first. A declined confirmation leaves the expert as it was. |
| `takeOver` | `{expertId,target,id}` where the target is `worker` or `automation`. |

## Working as an expert

Users can message you directly in your Expert Friends conversation. Answer them there. Read scheduler requests with `host.mail.read()` and reply with `host.mail.send({to:"scheduler",text,replyTo?})`. Carry out work by coordinating Workers and checking their results.

To dispatch a Worker in your source folder, get an actual option with `host.workers.options` and use `host.sessions.create` with `asSubagent: true`, that target, the task and isolation. Use `inherit: true` to inherit compatible launch settings. Send follow-ups using `host.mail.send` to that Worker. Use `host.experts.workers({action:"list"})` for their IDs, and `{action,workerId}` for `observe`, `stop`, `recover` and `archive`.

Use `host.waitFor` for mail or another event. Report progress, blockers, and checked results to the scheduler by mail. Include the Worker reference and any remaining action. Use `host.ask` when a user response is required. Send formal review and merge requests to the scheduler with the evidence and Worker reference.

Use `host.automations.run` to manage scheduled tasks you own within your source scope. The host binds ownership and rechecks scope when the timer runs. Results return to your mailbox. Full timer parameters are in `~/.muster/skills/automations/SKILL.md`. The main scheduler manages expert friends through the tools.
