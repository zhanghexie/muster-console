/** Check the final Google REST body, including renamed gateway deployments. No remote requests. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pi from '@earendil-works/pi-ai/providers/all';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = createFixtureDirectory(process.cwd(), 'google-reasoning-');
const compile = createSharedCompiler(process.cwd(), path.join(root, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
const { getConfiguredCoreReasoning, primePiCatalogSnapshot, piReasoningSources, syncPiConfigFromApp, setLivePiCatalog } = await load('main/agent/piConfigSync.ts');
const { configurePiReasoning, describeCoreReasoning } = await load('main/agent/piReasoning.ts');
const { parsePiReasoningShard } = await load('main/agent/piReasoningCatalog.ts');
const { formatLlmConfigJson, parseLlmConfigJson } = await load('shared/llmConfigJson.ts');
const { resolveModelParameters } = await load('shared/modelParameters.ts');
const { useProviderOutputDefaults } = await load('main/agent/piOutputLimit.ts');
await primePiCatalogSnapshot(pi);
const api = 'google-generative-ai';
const baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
const future = { id: 'gemini-new-alias', api, baseUrl, reasoning: true, compat: { thinkingConfig: 'level', other: 'ignored' },
  thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: null, high: 'high' } };
const shard = parsePiReasoningShard([future], 'google');
assert.deepEqual(shard[future.id].compat, { thinkingConfig: 'level' });
assert.equal(parsePiReasoningShard([{ ...future, compat: { thinkingConfig: 'unknown' } }])[future.id].compat, undefined);
const catalog = { revision: '1', models: [], pi: { google: shard } };
setLivePiCatalog(catalog.pi);
const models = [...pi.getBuiltinModels('google').filter(m => m.id.startsWith('gemini-')).map(({ id }) => ({ id })), { id: future.id }];
const official = { id: 'google', name: 'Google', api, baseUrl, apiKey: 'fixture-key', models };
const relay = { ...official, id: 'custom', baseUrl: 'http://127.0.0.1:8888/relay/v1beta/', models: [
  { id: 'gemini-helium' }, { id: 'pro-alias', googleThinkingModel: 'gemini-3.1-pro-preview' },
  { id: 'lite-alias', googleThinkingModel: 'gemini-2.5-flash-lite' },
  { id: 'gemini-2.5-pro' }, { id: 'gemini-pro-latest' }, { id: future.id }
] };
const llm = { providers: [official, relay], activeProviderId: relay.id, activeModelId: 'pro-alias' };
assert.deepEqual(parseLlmConfigJson(formatLlmConfigJson(llm), llm, 'settings').providers[1].models, relay.models);
const bindingFor = (provider, model) => getConfiguredCoreReasoning(catalog, provider, model);
assert.ok((await piReasoningSources(() => ({ llm: { ...llm, providers: [relay] } }))).providers.includes('google'));
assert.deepEqual(bindingFor(relay, { id: 'gemini-3-pro-preview' }).reasoning.effort, ['low', 'high']);
assert.deepEqual(bindingFor(relay, { id: 'google/gemini-3.1-pro-preview' }).reasoning.effort, ['low', 'medium', 'high']);
const manual = { ...relay, thinking: { levels: { off: 'disabled', low: 'minimal', high: 'HIGH', max: 'xhigh' } } };
assert.deepEqual(bindingFor(manual, { id: 'gemini-3.1-pro-preview' }).reasoning, { canDisable: false, effort: ['high'] });
assert.deepEqual(bindingFor(manual, relay.models[1]).reasoning.effort, ['low', 'medium', 'high']);
assert.equal(bindingFor({ ...relay, api: 'openai-completions' }, relay.models[0]), undefined);
assert.equal(bindingFor(relay, { id: 'unknown', reasoning: true }), undefined);
assert.equal(bindingFor(relay, { id: 'unknown', googleThinkingModel: 'gemini-unknown' }), undefined);
assert.deepEqual(bindingFor({ ...relay, baseUrl: 'https://generativelanguage.googleapis.com' }, relay.models[0]).reasoning.effort,
  ['minimal', 'low', 'medium', 'high', 'xhigh']);
const { providerDefaultOutput } = syncPiConfigFromApp(llm, root);
const runtime = await ModelRuntime.create({ authPath: path.join(root, 'auth.json'), modelsPath: path.join(root, 'models.json'),
  modelsStorePath: path.join(root, 'cache'), allowModelNetwork: false, refreshOnCreate: false });
useProviderOutputDefaults(runtime, providerDefaultOutput);
let calls = 0;
const original = globalThis.fetch;
try {
  for (const provider of llm.providers) for (const model of provider.models) {
    const id = model.googleThinkingModel ?? model.id;
    const binding = bindingFor(provider, model);
    assert.ok(binding, model.id);
    const registered = runtime.getModel(provider.id, model.id);
    assert.ok(registered, runtime.getError() || model.id);
    assert.throws(() => configurePiReasoning(runtime, { ...registered, baseUrl: 'https://another.invalid' }, binding), /endpoint/);
    const control = configurePiReasoning(runtime, registered, binding);
    const descriptor = describeCoreReasoning(binding);
    assert.equal(control.setLevel(null, 'high'), 'high');
    assert.equal(control.setLevel('low', 'high'), 'low');
    const context = { runtimeId: 'pi', providerId: provider.id, modelId: model.id, parameters: [descriptor] };
    assert.equal(resolveModelParameters(context, []).values.reasoning, undefined);
    const levels = descriptor.options.map(o => o.value);
    const budget = id.startsWith('gemini-2.5-');
    const pro = id === 'gemini-2.5-pro';
    if (budget) assert.deepEqual(levels, [...(pro ? [] : ['off']), 'dynamic', 'minimal', 'low', 'medium', 'high']);
    else assert.ok(!levels.includes('off') && levels.includes('high'), id);
    if (id === 'gemini-helium') assert.deepEqual(levels, ['minimal', 'low', 'medium', 'high', 'xhigh']);
    if (id === 'gemini-3.1-pro-preview') assert.deepEqual(levels, ['low', 'medium', 'high']);
    if (id === future.id) assert.deepEqual(levels, ['low', 'high']);
    for (const value of [...levels, undefined, ...(pro ? ['off'] : [])]) {
      const reasoning = control.setLevel(value);
      let request;
      globalThis.fetch = async (input, init) => {
        request = new Request(input, init);
        calls++;
        return new Response('{"error":{"message":"captured"}}', { status: 400, headers: { 'content-type': 'application/json' } });
      };
      const result = await runtime.completeSimple(control.model, { messages: [{ role: 'user', content: 'fixture', timestamp: 0 }] },
        { apiKey: 'fixture-key', maxRetries: 0, timeoutMs: 2000, ...(reasoning === 'off' ? {} : { reasoning }) });
      assert.ok(request, result.errorMessage);
      assert.ok(request.url.startsWith(provider.baseUrl.replace(/\/$/, '') + '/models/' + model.id + ':streamGenerateContent'), request.url);
      assert.equal(request.headers.get('x-goog-api-key'), 'fixture-key');
      const body = await request.json();
      const config = body.generationConfig.thinkingConfig;
      assert.equal(body.reasoning_effort, undefined);
      if (model.googleThinkingModel) assert.equal(body.generationConfig.maxOutputTokens, undefined);
      if (!value || (pro && value === 'off')) assert.deepEqual(config, { includeThoughts: true }, id);
      else if (budget) {
        const tokens = { off: 0, dynamic: -1, minimal: id.includes('lite') ? 512 : 128, low: 2048, medium: 8192, high: pro ? 32768 : 24576 };
        assert.deepEqual(config, { ...(value === 'off' ? {} : { includeThoughts: true }), thinkingBudget: tokens[value] }, id + '/' + value);
      } else assert.deepEqual(config, { includeThoughts: true, thinkingLevel: value.toUpperCase() }, id + '/' + value);
    }
  }
} finally { globalThis.fetch = original; }
console.log('ok Google official + relay, SDK serialized', calls, 'requests');
