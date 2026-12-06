---
name: memory
description: "Muster host memory: retrieve relevant prior context and capture reusable lessons, durable preferences, and corrections. Inactive outside Muster host sessions."
x-muster-version: 0.1.49
---

# Memory in Muster

Use this workflow only in a trusted Muster host session: a CLI launched with `MUSTER_HOST=1`, or a GUI/scheduler session identified by the host system context. Merely finding this skill or a `.muster` directory does not activate it. Outside that host, stop here; follow the user's ordinary project instructions instead.

Use this guide at `~/.muster/skills/memory/SKILL.md` when prior context matters or there is something worth keeping. Search with `host.memory.search`. Use `host.memory.journal` only for decisions, findings, or handoff details worth revisiting. Skip routine turns. Native MCP tool names may use underscores (for example `host_memory_journal`); use the matching tool exposed by the host. ACP GUI sessions use the same host memory tools as other GUI sessions.

## Retrieve before relying on the past

When a task involves prior preferences, project decisions, a repeated problem, or the user says “previously” / “I already told you”, actively search before choosing an approach. You do not need permission to retrieve relevant memory.

- `host.memory.search({query:"short topic keywords",mode:"task"})` finds effective knowledge for the current task. Search a concrete subject such as “test scope”, “report format”, or “订阅清理”, not the entire user prompt.
- For what happened or why a previous decision was made, use `mode:"history"`. Pass top-level `nextOffset` as `offset` for more knowledge hits. Journal previews are under `journal.hits` and honor `limit` within the result budget. Pass `journal.nextCursor` as `cursor` with the same query and date filters to advance journal results independently.
- For daily work records use `mode:"journal"`, optionally `date:"YYYY-MM-DD"` or `fromDate` / `toDate` and `topicId`. Pass each returned `nextCursor` as `cursor` with the original filters. The cursor can continue within a day or beyond the 90-day scan limit. Use a short topic keyword or the exact topic ID.
- Read a managed journal hit with `host.memory.journalRead({entryId})`. Continue with the returned `revision` and `nextOffset`. A legacy hit without `entryId` can be read using `host.memory.journalRead({date:hit.day,offset:hit.entryOffset})`. Use only `date` to read the day from its beginning. The day offsets are based on the current text.
- Use `host.memory.list({limit?,offset?})` for a bounded overview of the host-selected work scope, profile and user-reviewed host-wide lessons; check `scope` and per-scope totals, and follow `nextOffset`. It is not an inventory of other workspaces or of the other producer namespace.
- Search/list return short summaries, inference markers and evidence verification labels. Treat `inferred: true` as an unverified inference, and check its conditions before relying on it. To inspect an entry call `host.memory.get({id,namespace?,revision,section:"details"|"evidence",offset?,maxChars?})`. Concatenate returned `text` pages using `nextOffset`, keeping the same revision, then parse the JSON. A changed revision requires a fresh search.

Check the source, effective status, scope, conditions and exceptions. Search may return a memory saved on another branch; read its branch notice and judge whether it applies to the current task. Historical work is evidence, not a new instruction. Current explicit user instructions take precedence. If results are empty or ambiguous, refine the keywords once or inspect the relevant source; do not conclude that an empty search proves nothing was ever recorded. A tool error is not an empty result. Avoid repeatedly scanning unrelated memories or citing an entry you have not read.

## Notice useful changes while working

Use `host.memory.note` for useful lessons, durable user information and preferences, or lasting constraints. A useful inference can be submitted without a user quote. Submit a short `host.memory.note({text:...,searchKeys:[...]})` with the conclusion, reasoning, likely scope, exceptions, and uncertainty. Include original observations where available and identify inferences that still need verification. Provide 1–12 concise future search phrases, including meaningful aliases and likely alternative wording. Respect explicit requests to leave information out of memory, and keep credentials out of profiles. Check existing knowledge before proposing a change, and use `host.memory.correct` for a wrong existing entry.

The curator checks usefulness, duplicates, conflicts, applicability, and verification level. Inferred user information, preferences, and ongoing constraints can be saved with their provenance and retrieved for a relevant task. Make their uncertainty clear in the text. Only attribute a claim directly to the user when the original statement supports it. Candidate submission only queues review. If a note depends on a supported host setting, pass `environmentKeys` containing any of `appVersion`, `executorResultMaxChars`, `mcpCallResultMaxChars`, `mcpHubMaxChars`. The host captures actual values. When `environmentCheck` reports `stale`, `unknown`, or `untracked`, verify the current values before relying on the memory.

Keep the `candidateId` and the captured `environment` values returned by `host.memory.note`. To check the outcome, call `host.memory.candidate({candidateId})` from the submitting session. Pending, running, and deferred candidates await completion. The `status` distinguishes review outcomes such as `discarded` from processing `failed`. When `withdrawable:true`, call `host.memory.candidate({candidateId,action:"withdraw"})` to withdraw and then submit any corrected note separately. A claimed or completed candidate has `withdrawable:false`. Use the resulting knowledge record ID and revision for `memory.get` and `memory.correct`.

If the user explicitly asks to remember something this turn, use `host.memory.remember({text:...,searchKeys:[...]})` when available, with the same required retrieval phrases. If the host cannot verify the original instruction, report that limitation; do not claim success or manufacture authorization. A queued receipt is a pending candidate, not an effective memory. A user can confirm an existing entry in the memory center, or in an interactive GUI/scheduler turn explicitly say `确认记忆 <full-id> 正确`, after which `host.memory.confirm({id,revision})` records the original user confirmation. Only the original current user message can authorize this call; arguments alone cannot. `user_stated` means the source was the user's own statement, not that the user separately approved the generated entry; `user_confirmed` records an explicit remember or confirmation. `unverified` means a source was not independently verified, not that the conclusion is false. User edits, deletion and recovery are managed through the memory center. A desktop user can save a correction with immediate effect, stop using an entry, restore a selected historical version or undo a change even when the curator is paused or unavailable. Host-wide lessons are user-managed; revise or remove them in the memory center. Respect user-confirmed versions; do not resubmit old content to override a correction.

## Report a wrong existing memory

When actual work or the user's correction contradicts a retrieved memory, submit `host.memory.correct({memoryId,revision,problem,evidence,suggestion?})`. Copy the exact `id` and `revision` from `host.memory.search` or `host.memory.list`; do not guess. `problem` explains what is wrong (up to 1500 characters); `evidence` points to the current original user statement or completed tool result (up to 2500); optional `suggestion` proposes a corrected conclusion or narrower conditions (up to 1500). Report uncertainty and the observed environment. The host captures original material; your evidence hint is not proof, and tool execution success alone does not establish the conclusion. CLI transcript excerpts remain unverified mixed text; if there is no verifiable counterevidence, the curator may defer or reject the request.

The curator reviews the exact target version and can correct that entry, suspend it, reject the request, or defer for evidence. Submission does not change recall immediately. Keep the returned `requestId`; use `host.memory.correction({requestId})` when reporting the outcome or revisiting the task. Status belongs to the submitting session. Do not repeatedly poll or submit duplicates while waiting.

- `pending` / `running` / `deferred`: submitted, not yet applied; `failed`: processing failed, report its reason.
- `updated` / `suspended`: review completed and the reported version was applied; reread the current entry before relying on it again.
- `rejected`: reviewed but not adopted; explain the reason instead of claiming the memory was fixed.
- `needs_user`: review finished with a proposal for a user-managed entry; the entry is unchanged. Direct the user to the memory center's processing record and original entry to review and explicitly edit or stop it.

On a version conflict, reread the entry and reassess whether the problem still exists before submitting a new request. Do not overwrite, delete or restore memory files yourself. Use `host.memory.note` to submit durable knowledge when there is no existing entry to correct.

## Record work worth revisiting

Journal a decision with its rationale, a verified finding that would save repeat work, or progress and blockers that a later session needs to resume. Record the useful context when it is available. Routine answers, progress chatter, greetings and acknowledgements can be skipped.

Use `host.memory.journal({topic,status,problem,points,topicId?})`. Topic is at most 20 characters; status is `进行中`, `已完成`, `阻塞`, or `搁置`; problem and each point are single-line text. `points` is an array of 1–12 strings. An optional stable `topicId` links entries for search across days and sessions. To update a previous record from this session, pass its returned `entryId` and `revision`. The host owns date, author, workspace and storage.

Examples:
```json
{"topic":"日志身份修复","status":"已完成","problem":"GUI记录被身份校验拒绝","points":["已修复宿主会话归属解析","工具链回归通过，真实模型待复测"]}
```

- “Build finished; deployment pending”: journal the build and remaining step if another session will need to pick it up.
- User: “以后先说结论，再列验证范围”: submit the lasting preference with the exact original words using `host.memory.note`.
- A repeated subscription leak is fixed and a mount/unmount test confirms cleanup: submit the observed failure, tested cleanup and its component scope. Do not claim platform/runtime coverage that was not tested.

Do not directly edit `.muster` memory files, SQLite, projections, or old `docs/journal` / `USER.md` files. If host tools are unavailable, report the failed operation. A successful journal receipt confirms the work record; long-term retention requires an effective saved receipt from the curator or an explicit desktop user revision.
