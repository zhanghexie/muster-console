---
x-muster-version: 0.1.37
name: core-context
description: Use the built-in Core tool core_context to inspect, summarize, expand, or recover evidence from the current conversation branch.
---

# Core conversation history

Use `core_context` when a completed phase can free substantial space. Core may suggest a boundary while the model still has ample room. Keep exact paths, decisions, unresolved failures, changed requirements and the next action in the summary. Send at most one `fold` or `expand` in each assistant response. A history change takes effect after the tool round finishes. If a response proposes multiple changes, fix any errors and retry each change in a separate round.

| Action | Arguments and result |
|---|---|
| `status` | Lists usage, recent checkpoint IDs and available boundaries, newest first. The first page can suggest a completed text range in `suggestedFold`. Pass the returned `next` unchanged as `offset` for more boundaries, including when a small first page has room only for the suggestion. |
| `fold` | Pass `keep` and a `summary` to replace the prefix before that entry. Include any suggested `start` to fold only that range. The start is included and the keep entry stays visible. If the selection crosses an image, the tool can return alternative boundaries. Write a summary of the newly selected range before retrying. Alternatively, pass an original tool result `id` and a `summary` to distill only that result. |
| `sources` | Pass a checkpoint `id` from `status.checkpoints` or a preceding checkpoint ID from an earlier `sources` response. The tool returns original entries and the preceding checkpoint. Continue at `next` if present. |
| `search` | Pass a literal `query` to find original text on this branch. Each hit contains an entry ID, a character offset and a preview. Continue searching at the response's `next`. |
| `read` | Pass an entry `id` and optional UTF-16 `offset`. Use a hit's offset for the exact passage or start at zero. Continue at `next` until null to read all pages. |
| `expand` | Pass the active Core checkpoint `id` to restore its preceding generation or restore one active range in place. Use `status.checkpoints` to locate Core checkpoints. For evidence from an older checkpoint use `sources` and `read`. |

For example, after a summary omits a configuration key, search for its literal prefix, then read the original tool result at the returned offset. Quote the original line when its spelling matters.
