import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-scheduler-pi-storage-'));
const compile = createSharedCompiler(repo, path.join(dir, 'compiled'));
const load = entry => import(pathToFileURL(compile(entry)).href);
const { persistSchedulerConversation } = await load('main/agent/providers/schedulerPiStorage.ts');
const { nativeSchedulerDisplay } = await load('main/agent/providers/nativeSchedulerDisplay.ts');
const { SCHEDULER_PUBLISH_TOOL, SCHEDULER_TURN_SOURCE } = await load('main/agent/providers/schedulerPublication.ts');
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const thought = { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'private signature' };
const privateCall = { type: 'toolCall', id: 'private-tool-id', name: 'private-tool-name', arguments: { data: 'private args' } };
const assistant = (content, stopReason = 'stop') => ({ role: 'assistant', api: 'openai-completions', provider: 'openai', model: 'mock',
  usage, content, stopReason, timestamp: Date.now() });
const result = (call, text) => ({ role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: false,
  content: [{ type: 'text', text }], details: { secret: 'private details' }, timestamp: Date.now() });

try {
  const manager = SessionManager.create(repo, path.join(dir, 'scheduler'));
  persistSchedulerConversation(manager);
  manager.appendMessage({ role: 'user', content: '请检查进度', timestamp: Date.now() });
  const start = manager.appendMessage(assistant([thought, { type: 'text', text: '我看看。' }, privateCall], 'toolUse'));
  const toolEntry = manager.appendMessage(result(privateCall, 'private output'));
  assert.deepEqual(manager.getEntry(start).message.content, [thought, { type: 'text', text: '我看看。' }, privateCall]);
  assert.equal(manager.getEntry(toolEntry).message.content[0].text, 'private output');
  manager.appendMessage(assistant([{ type: 'text', text: '已处理。' }]));
  manager.appendCustomEntry(SCHEDULER_TURN_SOURCE, { background: true });
  manager.appendMessage({ role: 'user', content: '后台消息', timestamp: Date.now() });
  const publication = { type: 'toolCall', id: 'publication-tool-id', name: SCHEDULER_PUBLISH_TOOL, arguments: { text: '任务已交付。' } };
  manager.appendMessage(assistant([publication], 'toolUse'));
  manager.appendMessage(result(publication, JSON.stringify({ messageId: 'scheduler-public-done' })));
  const file = manager.getSessionFile();
  const [header, ...entries] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(JSON.parse(header).type, 'session');
  const json = entries.join('\n');
  assert.doesNotMatch(json, /private|publication-tool-id|scheduler_publish|"type":"toolCall"|"role":"toolResult"/);
  const reopened = SessionManager.open(file);
  assert.deepEqual(reopened.buildSessionContext().messages.filter(m => m.role === 'assistant').flatMap(m => m.content.map(p => p.text)),
    ['我看看。', '已处理。', '任务已交付。']);
  const reply = nativeSchedulerDisplay(reopened.getBranch()).find(m => m.id === 'scheduler-public-done');
  assert.equal(reply?.content, '任务已交付。');
  assert.equal(reply.schedulerBackground, undefined);
  assert.deepEqual(reopened.getBranch().map(entry => entry.id), manager.getBranch().map(entry => entry.id));

  const worker = SessionManager.create(repo, path.join(dir, 'worker'));
  worker.appendMessage({ role: 'user', content: 'test', timestamp: Date.now() });
  worker.appendMessage(assistant([thought, privateCall], 'toolUse'));
  worker.appendMessage(result(privateCall, 'private output'));
  assert.match(fs.readFileSync(worker.getSessionFile(), 'utf8'), /private output/);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
