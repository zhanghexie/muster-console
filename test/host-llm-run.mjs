import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-llm-'));
try {
  const compile = createSharedCompiler(process.cwd(), path.join(temp, 'compiled'));
  const { buildHostLlmRun } = await import(pathToFileURL(compile('main/capabilities/catalog/hostLlmRun.ts')));
  const { resolveRunToolCall, executeRunToolCall } = await import(pathToFileURL(compile('main/capabilities/catalog/runFactory.ts')));
  const worker = buildHostLlmRun('worker'), scheduler = buildHostLlmRun('scheduler');
  const { llmHost } = await import(pathToFileURL(compile('main/capabilities/hosts/llm.ts')));
  assert.throws(() => buildHostLlmRun('unknown'), /Invalid/);
  assert.equal(worker.runName, 'host.llm.run');
  assert.deepEqual(worker.actions.map(action => action.action), ['quota']);
  assert.ok(scheduler.actions.some(action => action.action === 'quota'));
  assert.ok(scheduler.actions.some(action => action.action === 'upsertProvider'));
  assert.deepEqual(resolveRunToolCall(worker, { action: 'quota', params: { providerId: 'p' } }),
    { action: 'quota', targetTool: 'llm.quota', args: { providerId: 'p' } });
  for (const domain of [worker, scheduler]) {
    assert.throws(() => resolveRunToolCall(domain, { action: 'quota', params: { action: 'listProviders' } }),
      /quota.*additional properties.*"action".*providerId/);
  }
  for (const [action, params] of [
    ['listProviders', { providerId: 'p' }],
    ['setDefault', { providerId: 'p', model: 'ignored' }],
    ['upsertProvider', { id: 'p', models: [{ id: 'm', reasonning: true }] }],
    ['upsertProvider', { id: 'p', thinking: { levels: { hgh: 'high' } } }],
    ['testConnection', { providerId: 'p', thinkingProbe: { effrot: 'high' } }]
  ]) assert.throws(() => resolveRunToolCall(scheduler, { action, params }), /additional properties/);
  for (const googleThinkingModel of ['gemini-helium', null]) {
    const draft = { id: 'relay', api: 'google-generative-ai', models: [{ id: 'deployment', googleThinkingModel,
      requestFields: { relay: { trace: false } }, thinkingFields: { ultra: { reasoning: { effort: 'custom' } } } }] };
    assert.deepEqual(resolveRunToolCall(scheduler, { action: 'upsertProvider', params: draft }).args, draft);
  }
  const params = { id: 'p', thinking: { levels: { high: 'high', off: null }, thinkingFormat: null } };
  assert.deepEqual(resolveRunToolCall(scheduler, { action: 'upsertProvider', params }).args, params);
  assert.throws(() => resolveRunToolCall(worker, { action: 'upsertProvider', params: {} }), /Unknown action/);
  let called = false;
  await assert.rejects(executeRunToolCall(worker, { action: 'quota', params: {} }, {}, {
    checkPermission: () => ({ allowed: false, reason: 'blocked' }), execute: () => { called = true; }
  }), /blocked/);
  assert.equal(called, false);
  const credential = 'fixture-secret-key';
  let llm = {
    activeProviderId: 'relay',
    activeModelId: 'gpt-6.2-sol',
    providers: [{
      id: 'relay', name: 'Relay', apiKey: credential, api: 'openai-completions',
      baseUrl: 'https://relay.example.test/v1',
      models: [{ id: 'gpt-6.2-sol', reasoning: true }, ...Array.from({ length: 150 }, (_, i) => ({ id: 'fixture-' + i }))]
    }]
  };
  let writes = 0;
  const ctx = {
    getWindow: () => undefined,
    config: {
      get: () => ({ llm }),
      update: patch => { writes++; llm = patch.llm; return { llm }; }
    }
  };
  const call = (action, params = {}) => {
    const { targetTool, args } = resolveRunToolCall(scheduler, { action, params });
    return llmHost[targetTool](ctx, args);
  };
  for (const action of ['readConfigJson', 'writeConfigJson']) {
    assert.throws(() => resolveRunToolCall(worker, { action, params: {} }), /Unknown action/);
  }
  const first = call('readConfigJson');
  const revision = first.revision;
  assert.ok(first.nextOffset);
  assert.throws(() => call('readConfigJson', { offset: first.nextOffset }), /模型配置已更新/);
  let json = first.json;
  for (let offset = first.nextOffset; offset !== undefined;) {
    const page = call('readConfigJson', { offset, revision });
    assert.ok(JSON.stringify({ ok: true, result: page }).length < 12_000);
    json += page.json;
    offset = page.nextOffset;
  }
  const next = JSON.parse(json);
  assert.equal(next.providers[0].models.length, 151);
  assert.equal(next.providers[0].apiKey, '***configured***');
  assert.ok(!json.includes(credential));
  const write = value => call('writeConfigJson', { revision, json: JSON.stringify(value) });
  assert.throws(() => write({ ...next, activeModelId: 'missing' }), /activeModelId/);
  assert.throws(() => write({ ...next, providers: [...next.providers, next.providers[0]] }), /ID 重复/);
  assert.throws(() => write({ ...next, providers: [{ ...next.providers[0], api: 'openai-response' }] }), /providers.0.api/);
  assert.throws(() => write({ ...next, providers: [{ ...next.providers[0], baseUrl: 'https://other.example.test/v1' }] }), /API Key/);
  assert.throws(() => write({ ...next, providers: [{ ...next.providers[0], apiKey: 'other-secret' }] }), /API Key/);
  assert.throws(() => call('writeConfigJson', { revision, json: '{ "apiKey": "sensitive-fragment" @' }),
    error => /JSON 语法错误/.test(error.message) && !error.message.includes('sensitive-fragment'));
  assert.equal(writes, 0);

  next.providers.push({ id: 'new-relay', name: 'New relay', baseUrl: 'https://new.example.test/v1', models: [] });
  next.providers[0].api = 'openai-responses';
  next.providers[0].models = [{ id: 'gpt-6.2-sol', reasoning: true, attachments: { nativeFiles: true } }];
  const receipt = write(next);
  assert.ok(receipt.revision !== revision);
  assert.equal(llm.providers[0].apiKey, credential);
  assert.equal(llm.providers[0].api, 'openai-responses');
  assert.equal(llm.providers[1].api, 'openai-responses', 'new JSON entries default to Responses');
  assert.deepEqual(llm.providers[0].models, next.providers[0].models);
  assert.throws(() => write(next), /模型配置已更新/);
  assert.equal(writes, 1);

  // Exercise the examples a scheduler actually receives on upgrade, with no live config or traffic.
  const { provisionHostDomainSkills } = await import(pathToFileURL(compile('main/metaAgent/hostSkillProvision.ts')));
  const skillRootDir = path.join(temp, 'skills');
  const skillFile = path.join(skillRootDir, 'llm', 'SKILL.md');
  fs.mkdirSync(path.dirname(skillFile), { recursive: true });
  fs.writeFileSync(skillFile, '---\nname: llm\nx-muster-version: 0.1.36.2\n---\nOld skill\n');
  const result = provisionHostDomainSkills({ bundledRootDir: path.resolve('resources/skills'), skillRootDir, domains: ['llm'] });
  assert.deepEqual(result.updated, ['llm'], 'upgrade the skill installed before custom request fields');
  const skill = fs.readFileSync(skillFile, 'utf8');
  const examples = [...skill.matchAll(/^```json\r?\n([\s\S]*?)^```/gm)].map(match => JSON.parse(match[1]));
  const example = examples.find(row => row.requestFields && row.thinkingFields);
  assert.ok(example, 'include a model example with both fixed and per-effort fields');
  const probes = examples.filter(row => row.action === 'testConnection');
  assert.deepEqual(probes.map(row => row.params.thinkingProbe?.effort), [undefined, 'fast', 'deep']);
  const sibling = { id: 'other', contextWindow: 64000 };
  llm = { activeProviderId: 'relay', activeModelId: sibling.id, providers: [{
    id: 'relay', name: 'Relay', baseUrl: 'https://relay.invalid/v1beta', api: 'google-generative-ai',
    apiKey: credential, models: [{ id: 'deployment', name: 'Alias' }, sibling]
  }] };
  const before = call('readConfigJson');
  const config = JSON.parse(before.json);
  const target = config.providers[0].models.find(model => model.id === example.id);
  Object.assign(target, example);
  call('writeConfigJson', { revision: before.revision, json: JSON.stringify(config) });
  const saved = call('readConfigJson');
  assert.deepEqual(JSON.parse(saved.json), config);
  const bodies = [];
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'https://relay.invalid/v1beta/models/deployment:generateContent');
      bodies.push(JSON.parse(init.body));
      return Response.json({ usageMetadata: { thoughtsTokenCount: 37, candidatesTokenCount: 8 } });
    };
    for (const { action, params } of probes) {
      const response = await call(action, params);
      assert.equal(response.ok, true, response.error);
      if (params.thinkingProbe) assert.equal(response.reasoningTokens, 37);
    }
  } finally { globalThis.fetch = originalFetch; }
  assert.deepEqual(bodies.map(body => body.generationConfig.thinkingConfig), [
    { includeThoughts: true }, { includeThoughts: true, thinkingBudget: 128 }, { includeThoughts: true, thinkingBudget: 768 }
  ]);
  assert.deepEqual(bodies[1].contents, bodies[2].contents);
  const rollback = JSON.parse(saved.json);
  delete rollback.providers[0].models[0].requestFields;
  delete rollback.providers[0].models[0].thinkingFields;
  call('writeConfigJson', { revision: saved.revision, json: JSON.stringify(rollback) });
  assert.deepEqual(JSON.parse(call('readConfigJson').json), JSON.parse(before.json));
  assert.equal(llm.providers[0].apiKey, credential);
  console.log('host llm skill: upgrade, documented config, fixed and per-level probes, rollback passed');
  console.log('host llm run: quota, role routing, paged JSON edits, stale writes and credentials passed');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
