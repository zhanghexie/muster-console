/** Model-specific body patches travel through config and the real SDK, never a live provider. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import * as pi from '@earendil-works/pi-ai/providers/all';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = createFixtureDirectory(process.cwd(), 'model-fields-');
const compile = createSharedCompiler(process.cwd(), path.join(root, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
const { getConfiguredCoreReasoning, primePiCatalogSnapshot, syncPiConfigFromApp } = await load('main/agent/piConfigSync.ts');
const { configurePiReasoning, describeCoreReasoning } = await load('main/agent/piReasoning.ts');
const { isRequestFields, isThinkingFields, mergeRequestFields } = await load('shared/modelRequestFields.ts');
const { parseLlmConfigJson, formatLlmConfigJson } = await load('shared/llmConfigJson.ts');
const { llmConnectionIdentity } = await load('main/agent/llmConnectionIdentity.ts');

const requestFields = { vendor: { summary: true, mode: 'normal' }, stop: ['x', 'y'] };
const thinkingFields = {
  turbo: { vendor: { mode: 'TURBO' }, stop: ['z'] },
  slow: { vendor: { mode: null }, stop: null, reasoning: { effort: 'relay-specific' } }
};
const model = { id: 'deployment', requestFields, thinkingFields };
const providers = [
  { id: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai', model: 'gemini-helium' },
  { id: 'openai', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses', model: 'gpt-5' },
  { id: 'relay', baseUrl: 'http://127.0.0.1:8888/relay', api: 'openai-completions' },
  { id: 'proxy', baseUrl: 'http://127.0.0.1:8888/relay/v1', api: 'anthropic-messages' },
  { id: 'google-vertex', baseUrl: 'https://us-central1-aiplatform.googleapis.com', model: 'gemini-2.5-pro' }
].map(({ model: id, ...provider }) => ({ ...provider, name: provider.id, apiKey: 'fixture-key',
  models: [{ ...model, id: id ?? model.id, reasoning: true }] }));
const config = { providers, activeProviderId: 'relay', activeModelId: model.id };
const parsed = parseLlmConfigJson(formatLlmConfigJson(config), config, 'settings');
assert.deepEqual(parsed.providers[2].models, providers[2].models);
for (const bad of [
  [], 'patch', null, { messages: [] }, { stream: null }, { system_instruction: {} }, { tools: [] }, { model: 'other' },
  { nest: [{ api_key: 'secret' }] }, JSON.parse('{"nest":{"__proto__":{"oops":true}}}'), { text: 'x'.repeat(32768) }
]) {
  assert.equal(isRequestFields(bad), false);
  assert.equal(isThinkingFields({ high: bad }), false);
  const edited = structuredClone(parsed);
  edited.providers[2].models[0].requestFields = bad;
  assert.throws(() => parseLlmConfigJson(JSON.stringify(edited), parsed, 'settings'), /requestFields/);
}
for (const bad of [{}, { High: {} }, { constructor: {} }, { high: false }]) assert.equal(isThinkingFields(bad), false);
const identity = provider => llmConnectionIdentity({ provider, model });
assert.notEqual(identity(providers[2]), identity({ ...providers[2], models: [{ ...model, requestFields: {} }] }));
assert.notEqual(identity(providers[2]), identity({ ...providers[2], models: [{ ...model, thinkingFields: undefined }] }));
assert.deepEqual(mergeRequestFields({ thought: { sdk: 1 } }, { thought: { mine: true } }, { thought: { sdk: null } }),
  { thought: { mine: true } });

await primePiCatalogSnapshot(pi);
syncPiConfigFromApp(config, root);
const runtime = await ModelRuntime.create({ authPath: path.join(root, 'auth.json'), modelsPath: path.join(root, 'models.json'),
  modelsStorePath: path.join(root, 'cache'), allowModelNetwork: false, refreshOnCreate: false });
for (const provider of providers) {
  const [configured] = provider.models;
  const registered = runtime.getModel(provider.id, configured.id);
  assert.ok(registered, provider.id);
  const binding = getConfiguredCoreReasoning(undefined, provider, configured);
  assert.deepEqual(describeCoreReasoning(binding).options.map(o => o.value), ['turbo', 'slow']);
  assert.throws(() => configurePiReasoning(runtime, { ...registered, baseUrl: 'https://other.invalid' }, binding), /endpoint/);
  const control = configurePiReasoning(runtime, registered, binding, configured.requestFields);
  const send = async level => {
    control.setLevel(level);
    let body;
    const result = await runtime.completeSimple(control.model, { messages: [{ role: 'user', content: 'fixture', timestamp: 0 }] },
      { apiKey: 'fixture-key', maxRetries: 0, timeoutMs: 2000, fetch: async (input, init) => {
        body = await new Request(input, init).json();
        return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } });
      } });
    assert.ok(body, result.errorMessage);
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.generationConfig?.thinkingConfig, undefined);
    return body;
  };
  // Changing levels while the preceding stream starts must not modify its request.
  const [fast, slow, fallback] = await Promise.all([send('turbo'), send('slow'), send(null)]);
  assert.deepEqual(fast.vendor, { summary: true, mode: 'TURBO' });
  assert.deepEqual(fast.stop, ['z']);
  assert.deepEqual(slow.vendor, { summary: true });
  assert.equal(slow.stop, undefined);
  assert.deepEqual(slow.reasoning, { effort: 'relay-specific' });
  assert.deepEqual(fallback.vendor, requestFields.vendor);
  assert.deepEqual(fallback.stop, requestFields.stop);
  assert.equal(fallback.reasoning?.effort, undefined);
}
console.log('ok model-specific request fields, JSON validation, connection identity and concurrent SDK calls');
