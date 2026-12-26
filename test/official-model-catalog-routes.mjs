import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import * as pi from '@earendil-works/pi-ai/providers/all';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'official-model-routes-'));
const compile = createSharedCompiler(process.cwd(), path.join(root, 'compiled'));
const load = file => import(pathToFileURL(compile(file)).href);
const originalFetch = globalThis.fetch;

try {
  const { CoreReasoningCatalogStore } = await load('main/agent/coreReasoningCatalog.ts');
  const { getPiCatalogForUi, primePiCatalogSnapshot, piPublicCatalogSource, piReasoningSources,
    setLivePiCatalog, syncPiConfigFromApp } = await load('main/agent/piConfigSync.ts');
  const { resolveLlmConfig } = await load('main/config.ts');
  const { llmConnectionIdentity } = await load('main/agent/llmConnectionIdentity.ts');
  const existingId = 'gpt-4o';
  await primePiCatalogSnapshot({ ...pi, getBuiltinModels: id => pi.getBuiltinModels(id).map(model =>
    id === 'openai' && model.id === existingId ? { ...model, api: 'openai-completions' } : model) });

  const modelId = 'gpt-6.2-sol-official-fixture';
  const endpoint = 'https://api.openai.com/v1';
  const provider = { id: 'openai', name: 'OpenAI', baseUrl: endpoint, apiKey: 'official-test-key',
    api: 'openai-completions', models: [{ id: modelId }, { id: existingId }] };
  const relay = { ...provider, id: 'openai_1', baseUrl: 'https://custom.example.invalid/v1' };
  const cfg = { llm: { activeProviderId: provider.id, activeModelId: modelId, providers: [provider, relay] } };
  const read = id => resolveLlmConfig(cfg, { providerId: id, modelId });
  const officialBefore = llmConnectionIdentity(read(provider.id));
  const relayBefore = llmConnectionIdentity(read(relay.id));
  const draftSource = piPublicCatalogSource(provider);
  assert.equal(draftSource.providerId, 'openai');
  assert.equal(piPublicCatalogSource(relay), undefined);
  assert.ok((await piReasoningSources(() => ({ llm: { providers: [] } }))).providers.includes('openai'));

  const online = { id: modelId, name: 'GPT-6.2 Sol fixture', api: 'openai-responses', baseUrl: endpoint, reasoning: true,
    contextWindow: 272000, maxTokens: 128000, input: ['text', 'image'], thinkingLevelMap: { off: null, high: 'high' } };
  const store = new CoreReasoningCatalogStore(path.join(root, 'core-catalog.json'), () => setLivePiCatalog(store.snapshot.pi),
    async (url, options) => {
      assert.equal(url, 'https://pi.dev/api/models/providers/openai?types=chat');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.Authorization, undefined);
      return new Response(JSON.stringify([online, { ...online, id: existingId, name: 'Existing GPT model' },
        { ...online, id: 'unexpected-endpoint', baseUrl: 'https://mismatch.example.invalid/v1' },
        { ...online, id: 'unknown-adapter', api: 'unregistered-fixture-adapter' },
        { ...online, id: 'non-chat-fixture', type: 'decision' }
      ]), { headers: { 'last-modified': new Date(draftSource.generatedAt + 86400000).toUTCString() } });
    });
  await store.refreshPiProvider(draftSource.providerId, draftSource.generatedAt, new AbortController().signal);
  const directory = getPiCatalogForUi().providers.find(item => item.id === 'openai');
  const visible = directory.models.find(model => model.id === modelId);
  assert.equal(visible.api, 'openai-responses');
  assert.equal(visible.name, online.name);
  assert.equal(visible.maxTokens, online.maxTokens);
  assert.equal(directory.models.find(model => model.id === existingId).api, 'openai-responses', 'a bundled model can switch protocols');
  assert.ok(directory.models.some(model => model.id === 'gpt-4o-mini'), 'a partial shard keeps bundled entries');
  assert.ok(!directory.models.some(model => ['unexpected-endpoint', 'unknown-adapter', 'non-chat-fixture'].includes(model.id)));
  const resolved = read(provider.id);
  assert.equal(resolved.catalogRoute.api, 'openai-responses');
  assert.equal(resolved.model.contextWindow, online.contextWindow);
  assert.ok(resolved.model.reasoning);
  assert.notEqual(llmConnectionIdentity(resolved), officialBefore);
  assert.equal(llmConnectionIdentity(read(relay.id)), relayBefore, 'a same-name relay does not inherit an official route');

  const agentDir = path.join(root, 'agent');
  const { runtimeCredentials } = await load('main/agent/piRuntimeCredentials.ts');
  const { providerDigests } = syncPiConfigFromApp(cfg, agentDir);
  const synced = JSON.parse(await fs.readFile(path.join(agentDir, 'models.json'), 'utf8'));
  assert.equal(synced.providers.openai.models.find(model => model.id === existingId).api, 'openai-responses');
  const credentials = runtimeCredentials(provider.id, { key: provider.apiKey, providerDigest: providerDigests[provider.id] }, path.join(agentDir, 'models.json'));
  assert.equal(await credentials.read(relay.id), undefined);
  const runtime = await ModelRuntime.create({ credentials,
    modelsPath: path.join(agentDir, 'models.json'), modelsStorePath: path.join(root, 'model-store'),
    allowModelNetwork: false, refreshOnCreate: false });
  const active = runtime.getModel('openai', modelId);
  assert.ok(active, runtime.getError() || 'the SDK resolves the new official model');
  assert.equal(active.api, 'openai-responses');
  assert.equal(runtime.getModel(relay.id, modelId).api, 'openai-completions');
  let request;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response('{"error":{"message":"fixture captured the request"}}', { status: 400 });
  };
  await runtime.completeSimple(active, { messages: [{ role: 'user', content: 'Fixture', timestamp: Date.now() }],
    tools: [{ name: 'lookup', description: 'Fixture lookup', parameters: { type: 'object', properties: {} } }]
  }, { reasoning: 'high', maxRetries: 0, timeoutMs: 3000 });
  assert.equal(request?.url, endpoint + '/responses');
  assert.equal(request.headers.get('authorization'), 'Bearer official-test-key');
  const payload = await request.json();
  assert.equal(payload.model, modelId);
  assert.equal(payload.reasoning.effort, 'high');
  assert.ok(payload.tools.some(tool => tool.type === 'function'));
  console.log('official Pi catalog routes: trusted live entries, endpoint isolation, connection invalidation and SDK Responses payload passed');
} finally {
  globalThis.fetch = originalFetch;
  await fs.rm(root, { recursive: true, force: true });
}
