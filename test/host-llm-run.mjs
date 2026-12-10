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
  console.log('host llm run: quota, role routing, paged JSON edits, stale writes and credentials passed');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
