---
x-muster-version: 0.1.36.2
name: llm
description: Parameter reference for host.llm.run — model provider configurations (read/edit JSON, list providers, upsert, set default, test connection with thinking probes). Read this before passing params to any host.llm.run action.
---

# host.llm.run — model provider configuration

`host.llm.run` manages the app's model provider configs and provides the `quota` action for failure-rate preflight. Workers can use the `quota` action only.

## Actions

Required params are marked `*`.

| Action | params | Purpose |
|---|---|---|
| quota | providerId? | Read local provider 401/429 failures for the configured quota window. `remaining` is always null; this does not query vendor billing. |
| listProviders | {} | List configured providers (baseUrl / API protocol / model list / thinking mapping) and the current default provider+model. `apiKey` is always masked, never plaintext. Call this first when debugging connectivity or thinking levels. |
| readConfigJson | offset?, revision? | Read the model configuration as JSON, with saved API keys replaced by `***configured***`. If `nextOffset` is returned, pass it as `offset` with the same `revision` and join the JSON pieces in order. |
| writeConfigJson | json*, revision* | Replace all model providers, models, and defaults using the JSON string and the revision from `readConfigJson`. Omitted providers and models are removed. A stale revision rejects the write. Keep existing API key masks and enter new credentials in Settings. |
| upsertProvider | id*, name?, baseUrl?, apiKey?, api?, models?, enabled?, thinking?, compat? | Add or update a provider config. Unspecified fields and empty or masked keys preserve existing values. `api` accepts openai-responses (default for new providers), openai-completions, anthropic-messages, google-generative-ai, mistral-conversations and azure-openai-responses. A new provider may have an empty model list. Providing usable `models[]` entries replaces the list. Each entry accepts `{id*, name?, reasoning?, multimodal?, attachments?, contextWindow?, maxTokens}`. `thinking` accepts `{levels, reasoningEffortField, thinkingFormat, disableAtOff}`. Omit `compat` to keep it, or use `{supportsDeveloperRole: null}` to clear the override. |
| setDefault | providerId*, modelId? | Switch the app's default provider and model. Choose a configured model ID or omit it to use the provider's first usable configured model. |
| testConnection | providerId? \| baseUrl?+apiKey?+api?, model?, thinkingProbe? | Test a stored config or a draft before upserting. Supply a real model ID for inference. If omitted, the stored provider's selected or first usable configured model is used. OpenAI Chat Completions and Responses drafts without a model try `GET /models`. `thinkingProbe: {effort, thinking: enabled\|disabled, prompt?}` requires a model and returns `reasoningTokens`. |

## Calling pattern

```
host.llm.run({ action, params })
```
`params` follows the chosen action’s schema. Unknown fields are rejected before execution, including fields in models, thinking levels and probes. Pass `{}` for no-argument actions.

- Inspect first: `host.llm.run({ action: "listProviders", params: {} })`
- Draft-test, then persist the chosen model:
  `host.llm.run({ action: "testConnection", params: { baseUrl: "https://open.bigmodel.cn/api/paas/v4", apiKey: "sk-...", model: "glm-4.7" } })`
  `host.llm.run({ action: "upsertProvider", params: { id: "zhipu", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "openai-completions", models: [{ id: "glm-4.7" }] } })`
- Differential thinking probe (judge whether a level is truly honored): call `testConnection` twice with `thinkingProbe.effort` `low` and `max` and compare `reasoningTokens` — a magnitude gap means genuinely effective.

## JSON editing

1. Call `readConfigJson` with `{}`. Follow `nextOffset` until the whole document is read.
2. Edit `providers`, `activeProviderId`, or `activeModelId` in the returned document. A populated default model must exist in the selected provider. The `providers[].api` value `openai-responses` selects Responses on an endpoint that serves that protocol. Models matched to an official Pi catalog route inherit that route. An omitted API on a new provider defaults to Responses. Set `api` explicitly when the endpoint uses another protocol.
3. Call `writeConfigJson` with the entire edited `json` string and the original `revision`. A validation error leaves the saved configuration intact. An edit that changes the HTTP origin of a credentialed provider is made in Settings, where the user manages the credential.

## Notes

- **Scheduler-side domain.**
- `writeConfigJson`, `upsertProvider`, and `setDefault` are scheduler-side config writes. `readConfigJson`, `listProviders`, and `testConnection` are read-only.
- `reasoning: true` on a model is the master switch for sending thinking parameters — a thinking model must be marked or no thinking params go out.
- `modelList: true` confirms model listing. A probe with a model checks a minimal inference payload. Thinking probes check the supplied fields. Instruction roles and tools are verified in a conversation.
- Chat Completions may switch the budget field once when the endpoint returns HTTP 400 with `unsupported_parameter` for `max_tokens`. A failure after that switch includes the provider diagnostics and a hint to check the model's API format and endpoint.
- For openai-completions, `compat.supportsDeveloperRole: false` keeps system instructions; `true` allows developer instructions for reasoning models. Custom endpoints, unknown endpoint metadata and unlisted models default to system; verified catalog models keep their declared capabilities. No vendor-specific gateway detection is used. Other protocols ignore this field. The non-sensitive override is returned by `listProviders`.
- `thinking.thinkingFormat` / `reasoningEffortField` only take effect on the openai-completions protocol; other protocols handle thinking natively.
- The first provider is selected when none exists. Use `setDefault` to switch the active provider or model.
