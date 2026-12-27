---
x-muster-version: 0.1.36.3
name: llm
description: Configure model providers with host.llm.run, edit Google and relay request fields, and test thinking levels. Read this before passing params to any host.llm.run action.
---

# host.llm.run — model provider configuration

`host.llm.run` manages the app's model provider configs and provides the `quota` action for failure-rate preflight. Workers can use the `quota` action only.

## Actions

Required params are marked `*`.

| Action | params | Purpose |
|---|---|---|
| quota | providerId? | Read local provider 401/429 failures for the configured quota window. `remaining` is always null. This does not query vendor billing. |
| listProviders | {} | List configured providers (baseUrl / API protocol / model list / thinking mapping) and the current default provider+model. `apiKey` is always masked, never plaintext. Call this first when debugging connectivity or thinking levels. |
| readConfigJson | offset?, revision? | Read the model configuration as JSON, with saved API keys replaced by `***configured***`. If `nextOffset` is returned, pass it as `offset` with the same `revision` and join the JSON pieces in order. |
| writeConfigJson | json*, revision* | Replace all model providers, models, and defaults using the JSON string and the revision from `readConfigJson`. Omitted providers and models are removed. A stale revision rejects the write. Keep existing API key masks and enter new credentials in Settings. |
| upsertProvider | id*, name?, baseUrl?, apiKey?, api?, models?, enabled?, thinking?, compat? | Add or update a provider config. Unspecified fields and empty or masked keys preserve existing values. `api` accepts openai-responses (default for new providers), openai-completions, anthropic-messages, google-generative-ai, mistral-conversations and azure-openai-responses. A new provider may have an empty model list. Providing usable `models[]` entries replaces the entire list. For an existing model prefer the revision-checked edit below. Each entry accepts `{id*, name?, reasoning?, googleThinkingModel?, requestFields?, thinkingFields?, multimodal?, attachments?, contextWindow?, maxTokens}`. `thinking` accepts `{levels, reasoningEffortField, thinkingFormat, disableAtOff}`. Omit `compat` to keep it, or use `{supportsDeveloperRole: null}` to clear the override. |
| setDefault | providerId*, modelId? | Switch the app's default provider and model. Choose a configured model ID or omit it to use the provider's first usable configured model. |
| testConnection | providerId? \| baseUrl?+apiKey?+api?, model?, thinkingProbe? | Send a small request to a saved provider or a draft. Supply the exact model ID. A saved provider otherwise uses its active or first usable model. A model-free OpenAI Chat, Responses or Google Generative AI draft can list models. Optional `thinkingProbe` accepts `effort`, `thinking` (enabled or disabled) and `prompt`. Usage fields depend on the reply. |

## Edit one existing model

Use the scheduler's `host.llm.run({ action, params })`. Each JSON tool example below is one call. Substitute the real IDs. Unknown parameters are rejected.

1. Call `{"action":"listProviders","params":{}}` to identify the provider, model ID, protocol and current default. Check the provider's accepted field names and values. A relay alias can differ from the upstream model ID.
2. Call `{"action":"readConfigJson","params":{}}`. While `nextOffset` exists, repeat with `params.offset = nextOffset` and the same `params.revision`. Join the returned `json` strings in order, then parse once.
3. Find exactly one provider by `providers[].id` and one model by `models[].id`. Retain its previous field values, including which keys were absent. Merge only the requested changes into that model. Preserve all other keys, siblings, defaults and `***configured***` masks. A populated default model must belong to the selected provider. New credentials and changes to a credentialed provider's HTTP origin belong in Settings.
4. Call `host.llm.run({action:"writeConfigJson", params:{revision, json:JSON.stringify(config)}})` using the complete edited document and its original revision. Validation failures leave the configuration intact. On a stale revision, reread and reconcile the change. Never retry with an old document and a fresh revision.
5. Read back the model and check the values before testing. To undo, reread the current configuration, verify the target fields still match your edit, restore only their earlier values, delete keys originally absent and write with the fresh revision. Preserve intervening edits.

## Choose the request fields

- **Automatic Google controls.** Use `google-generative-ai` and the versioned endpoint including any relay path. Keep the deployed model ID. Standard Gemini IDs use catalog controls. For a renamed deployment set `googleThinkingModel` to the upstream catalog ID, e.g. `"gemini-2.5-flash"`. This changes only the available controls. Probe a supported level. Gemini 2.5 accepts `dynamic`, `minimal`, `low`, `medium`, `high` and, on Flash or Flash-Lite, `off`. Other models may support a subset of `minimal`, `low`, `medium`, `high`, `xhigh`.
- **Fixed parameters.** Set `models[].requestFields` to a JSON object for every inference request. Used alone, it preserves automatic thinking controls. Use the final HTTP field names. Dotted strings are literal keys.
- **Custom levels.** Set `models[].thinkingFields` to a map of level IDs to JSON objects. The IDs become the selectable levels in order, replacing automatic controls, the Google template and legacy mappings. Core applies the SDK body, then fixed fields, then the effective level. Without a selected or inherited level only the fixed patch applies. Clearing the map restores the earlier controls.
- **Merge rules.** Objects merge recursively. Arrays and scalars replace values. A nested `null` removes a request field. To clear an entire option, delete its key in `writeConfigJson`. In `upsertProvider`, pass `null` to clear an option or omit it to preserve it for the same model ID. Supplying `models` replaces the whole list.
- **Limits.** Use 1–32 level IDs matching `^[a-z][a-z0-9_-]{0,127}$`, up to 32,768 serialized characters per object and at most 24 levels of nesting per patch. Never include credentials. Patches are visible in configuration and request logs. The host owns headers, model routing, messages, system instructions, tools and streaming. Prototype keys are rejected.

### Google or Google-compatible relay example

These are fields on the **existing model** named `deployment` at provider `relay`. Merge them into the model in step 3. The sample uses a budget-capable deployment and small example budgets for the probe.

```json
{
  "id": "deployment",
  "requestFields": { "generationConfig": { "thinkingConfig": { "includeThoughts": true } } },
  "thinkingFields": {
    "fast": { "generationConfig": { "thinkingConfig": { "thinkingBudget": 128 } } },
    "deep": { "generationConfig": { "thinkingConfig": { "thinkingBudget": 768 } } }
  }
}
```

For a level-based Google model use a patch like `{"generationConfig":{"thinkingConfig":{"thinkingLevel":"HIGH"}}}`. Keep only the supported selector in the merged request. Avoid sending both `thinkingLevel` and `thinkingBudget`.

For a relay using OpenAI Responses the map can be `{"fast":{"reasoning":{"effort":"low"}},"deep":{"reasoning":{"effort":"high"}}}`. For Chat Completions a common map is `{"fast":{"reasoning_effort":"low"},"deep":{"reasoning_effort":"high"}}`. Match the actual endpoint contract.

## Test saved fields and levels

`testConnection` does not accept inline `requestFields`, `thinkingFields` or `googleThinkingModel`. A draft can check basic connectivity. To test custom fields, save and verify the configuration first, then use `providerId` and `model`. The stored key resolves internally. Probes send requests that may incur charges.

First check the fixed fields without selecting an effort. A model listing alone cannot verify request fields.

```json
{"action":"testConnection","params":{"providerId":"relay","model":"deployment"}}
```

Then call once per configured level with the same prompt. Use the map key as `thinkingProbe.effort`, even when the wire value differs. For the example above the two calls select budgets of 128 and 768 tokens.

```json
{"action":"testConnection","params":{"providerId":"relay","model":"deployment","thinkingProbe":{"effort":"fast","prompt":"How many integers from 1 to 1000 are divisible by exactly one of 3, 5 and 7?"}}}
```

```json
{"action":"testConnection","params":{"providerId":"relay","model":"deployment","thinkingProbe":{"effort":"deep","prompt":"How many integers from 1 to 1000 are divisible by exactly one of 3, 5 and 7?"}}}
```

- For a custom map, an unknown effort is rejected locally. `thinking:"disabled"` selects the `off` key. Omitting the effort inside a custom probe otherwise selects `on`. To test fixed fields alone omit the entire `thinkingProbe`.
- Thinking probes support `google-generative-ai`, `openai-completions`, `openai-responses` and `azure-openai-responses`. For Anthropic Messages, Mistral Conversations and catalog Google Vertex, check a real Core conversation at each selected level and inspect the outgoing body in the request viewer when recording is enabled.
- Report the model, level, `ok`, HTTP status or error, and any `reasoningTokens` and `outputTokens`. HTTP success establishes request acceptance. A gateway can silently ignore fields. Missing usage is unknown. One comparison cannot prove the level was honored. Probes default to a 1,024-token output limit and a 30-second timeout, so verify larger budgets in a real conversation.
- On failure, check the protocol, supported values, field nesting and conflicting fixed fields. Preserve the prior settings for rollback. Never substitute a different model or change the default to make a probe pass.

## Notes

- **Scheduler-side domain.**
- `writeConfigJson`, `upsertProvider`, and `setDefault` are scheduler-side config writes. `readConfigJson`, `listProviders`, and `testConnection` are read-only.
- For automatic controls on uncatalogued reasoning models use `reasoning: true`. An explicit `thinkingFields` map supplies its own controls.
- `modelList: true` confirms model listing. A probe with a model checks a minimal inference payload. Thinking probes check the supplied fields. Instruction roles and tools are verified in a conversation.
- Chat Completions may switch the budget field once when the endpoint returns HTTP 400 with `unsupported_parameter` for `max_tokens`. A failure after that switch includes the provider diagnostics and a hint to check the model's API format and endpoint.
- For openai-completions, `compat.supportsDeveloperRole: false` keeps system instructions. `true` allows developer instructions for reasoning models. Custom endpoints, unknown endpoint metadata and unlisted models default to system. Verified catalog models keep their declared capabilities. No vendor-specific gateway detection is used. Other protocols ignore this field. The non-sensitive override is returned by `listProviders`.
- `thinking.thinkingFormat` / `reasoningEffortField` only take effect on the openai-completions protocol. Other protocols handle thinking natively.
- The first provider is selected when none exists. Use `setDefault` to switch the active provider or model.
