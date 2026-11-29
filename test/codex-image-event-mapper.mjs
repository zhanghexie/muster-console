/** Codex image-generation items must reach the Host as reference-only tool events. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd(); fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.tmp', 'codex-image-event-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));
const { CodexAppServerEventMapper } = await import(pathToFileURL(compile('main/agentSession/drivers/codex/appServerEvents.ts')));
const { createCodexStreamState, mapCodexEvent } = await import(pathToFileURL(compile('main/agentSession/drivers/codex/streamMap.ts')));

const savedPath = 'C:\\Users\\admin\\.codex\\generated_images\\a.png';
const summary = '[Image omitted from host event: image/png, 1553 KB]';

// The worker already replaced the base64 payload with a summary, so the mapper
// must carry the reference through instead of dropping the item.
const delivered = (item) => {
  const mapper = new CodexAppServerEventMapper(), state = createCodexStreamState();
  const started = mapper.map('item/started', { itemId: item.id, item: { ...item, result: undefined, status: 'inProgress' } });
  const completed = mapper.map('item/completed', { itemId: item.id, item });
  return { started, completed, events: [...started, ...completed].flatMap((event) => mapCodexEvent(state, event)) };
};

const generated = delivered({ id: 'gen-1', type: 'imageGeneration', status: 'completed', result: summary,
  revisedPrompt: 'four pixel characters', savedPath, generationId: 'g-1' });
assert.equal(generated.started.length, 1);
assert.equal(generated.started[0].item.type, 'image_generation');
assert.equal(generated.started[0].item.status, 'in_progress');
assert.equal(generated.completed[0].type, 'item.completed');
assert.deepEqual(generated.completed[0].item, {
  type: 'image_generation', id: 'gen-1', status: 'completed', revisedPrompt: 'four pixel characters',
  savedPath, generationId: 'g-1', result: summary
});
const start = generated.events.find((event) => event.type === 'tool-start');
assert.equal(start.toolName, 'image_generation');
assert.deepEqual(start.input, { prompt: 'four pixel characters', savedPath });
const result = generated.events.find((event) => event.type === 'tool-result');
assert.equal(result.ok, true);
assert.match(result.output, /Image omitted from host event/);
assert.match(result.output, /savedPath: C:\\Users\\admin\\\.codex\\generated_images\\a\.png/);
assert.match(result.output, /generationId: g-1/);

// The same payload arrives as an extension item; both the `kind` field and a
// nested `extension.kind` identify it.
for (const item of [
  { id: 'gen-2', type: 'Extension', kind: 'image_gen.generation', status: 'completed', savedPath, result: summary },
  { id: 'gen-3', type: 'extension', extension: { kind: 'image_gen.generation' }, status: 'completed', savedPath, result: summary }
]) {
  const mapped = new CodexAppServerEventMapper().map('item/completed', { itemId: item.id, item });
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].item.type, 'image_generation');
  assert.equal(mapped[0].item.savedPath, savedPath);
}

// A failed generation keeps its failure; the Host must not see a success.
const failed = delivered({ id: 'gen-4', type: 'imageGeneration', status: 'failed', result: summary,
  savedPath, failure: { type: 'usageLimitExceeded', limitId: 'image' } });
assert.equal(failed.completed[0].item.status, 'failed');
const failedResult = failed.events.find((event) => event.type === 'tool-result');
assert.equal(failedResult.ok, false);
assert.match(failedResult.output, /usageLimitExceeded/);
// A completed item that reports a failure is treated as failed too.
const completedWithFailure = new CodexAppServerEventMapper().map('item/completed', { itemId: 'gen-5',
  item: { id: 'gen-5', type: 'imageGeneration', status: 'completed', savedPath, failure: { type: 'other' } } });
assert.equal(completedWithFailure[0].item.status, 'failed');

// A mapper must never forward an inline payload even if a frame slipped through.
const inline = new CodexAppServerEventMapper().map('item/completed', { itemId: 'gen-6',
  item: { id: 'gen-6', type: 'imageGeneration', status: 'completed', result: 'iVBORw0KGgo' + 'A'.repeat(200_000) } });
assert.equal(inline[0].item.result, '[Image omitted from host event]');
assert.ok(!JSON.stringify(inline).includes('iVBORw0KGgo'));

fs.rmSync(tmp, { recursive: true, force: true });
console.log('Codex image generation events: mapper and stream projection passed');