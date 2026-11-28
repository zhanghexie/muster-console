/** The current journal source must be watched and identified without consulting old layouts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-journal-watch-'));
try {
  const compile = createSharedCompiler(repo, tmp);
  const { watchMemorySources } = await import(pathToFileURL(compile('main/memory/indexer.ts')).href);
  const { assembleJournalSection } = await import(pathToFileURL(compile('main/memory/injection.ts')).href);
  const workspace = path.join(tmp, 'workspace');
  const relative = path.join('.muster', 'memory', 'journal');
  const journal = path.join(workspace, relative);
  fs.mkdirSync(journal, { recursive: true });
  let invalidated;
  const watcher = watchMemorySources(workspace, { debounceMs: 20, onInvalidate: dirs => { invalidated = dirs; } });
  assert.ok(watcher, 'the actual current journal directory must have a watcher');
  try {
    // The native subscription may finish registering after fs.watch returns.
    // Leave a full debounce window between writes during the bounded startup.
    const deadline = Date.now() + 4_000;
    for (let attempt = 1; !invalidated && Date.now() < deadline; attempt++) {
      fs.writeFileSync(path.join(journal, '2026-01-02.md'), `isolated fixture ${attempt}`);
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.ok(invalidated?.includes(relative), 'journal change was not observed');
  } finally { watcher.close(); }
  const section = assembleJournalSection('fixture entry', '2026-01-02', 1000).text;
  assert.match(section, /\.muster\/memory\/journal\/2026-01-02\.md/);
  assert.doesNotMatch(section, /docs\/journal/);
  console.log('memory-journal-watch: current isolated journal watch and source label passed');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
