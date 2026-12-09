#!/usr/bin/env node
/**
 * Regression guard for host tool *root* schema shape.
 *
 * Strict model providers (e.g. opencode-go / grok) reject a tool whose parameter
 * schema root is a union with a non-object branch:
 *   [invalid_client_tool_schema] host_sessions_update: tool parameter root must be
 *   an object type (root schema is an anyOf/oneOf union with a non-object branch)
 *
 * Contract: every schema actually sent to a model has
 *   - root `type: 'object'`
 *   - no root `oneOf` / `allOf`
 *   - every root `anyOf` branch explicitly typed as an object
 *
 * Property-level unions (e.g. facts.kinds: string | array) remain legal JSON
 * Schema and are not flagged.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const tmp = await mkdtemp(path.join(tmpdir(), 'host-schema-shape-'));
const { createSharedCompiler } = await import('./helpers/shared-compile.mjs');
const compile = createSharedCompiler(root, tmp);
const load = rel => import(pathToFileURL(compile(rel)).href);

const problems = [];
const seenSurfaces = new Map();
let checked = 0;

function checkTool(surface, name, parameters) {
  checked += 1;
  seenSurfaces.set(surface, (seenSurfaces.get(surface) ?? 0) + 1);
  const at = `${surface} :: ${name}`;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) {
    problems.push(`${at}: parameters is not an object schema`);
    return;
  }
  if (parameters.type !== 'object') {
    problems.push(`${at}: root type is ${JSON.stringify(parameters.type)}, expected 'object'`);
  }
  for (const keyword of ['oneOf', 'allOf']) {
    if (parameters[keyword] !== undefined) problems.push(`${at}: root has '${keyword}'`);
  }
  if (parameters.anyOf !== undefined) {
    if (!Array.isArray(parameters.anyOf) || parameters.anyOf.length === 0) {
      problems.push(`${at}: root anyOf is not a non-empty array`);
    } else {
      parameters.anyOf.forEach((branch, index) => {
        if (!branch || typeof branch !== 'object' || branch.type !== 'object') {
          problems.push(`${at}: root anyOf[${index}] is not typed 'object'`);
        }
      });
    }
  }
}

function checkNamed(entries, surface, names) {
  const byName = new Map(entries.map((entry, index) => [entry?.name ?? `#${index}`, entry]));
  for (const name of names) {
    const entry = byName.get(name);
    if (!entry) {
      problems.push(`${surface}: expected tool '${name}' is missing`);
      continue;
    }
    if (!(entry.parameters ?? entry.def?.parameters)) {
      problems.push(`${surface}: expected tool '${name}' has no parameter schema`);
    }
  }
}

try {
  const catalog = await load('main/capabilities/catalog/projectedCatalog.ts');
  const { getToolDef } = await load('main/capabilities/catalog/api.ts');
  const { listResidentWorkerToolMetas } = await load('shared/hostTools/meta.ts');
  const { residentHostToolIds } = await load('shared/toolDiscovery.ts');

  const surfaces = new Map();
  surfaces.set('scheduler', catalog.schedulerProjectedCatalog());

  const metas = listResidentWorkerToolMetas();
  const workerTools = metas.map(meta => {
    const def = getToolDef(meta.id);
    return { id: meta.id, description: def?.description ?? meta.id,
      parameters: meta.schema ?? def?.parameters ?? { type: 'object', properties: {} } };
  });
  surfaces.set('worker-gui', catalog.workerProjectedCatalog(workerTools, true));

  for (const preset of new Set(metas.flatMap(meta => meta.presets ?? []))) {
    try {
      surfaces.set(`worker-preset:${preset}`, catalog.workerPresetProjectedCatalog(preset, true));
    } catch (error) {
      problems.push(`worker-preset:${preset}: projection failed: ${error.message}`);
    }
  }

  try {
    surfaces.set('pty', catalog.ptyProjectedCatalog(true, true));
  } catch (error) {
    problems.push(`pty: projection failed: ${error.message}`);
  }
  try {
    surfaces.set('extension-worker', catalog.extensionWorkerProjectedCatalog());
  } catch (error) {
    problems.push(`extension-worker: projection failed: ${error.message}`);
  }

  const GUI_EXCLUSIONS = new Set(['terminal.create', 'intent', 'bgtasks.shell', 'bgtasks.wait', 'bgtasks.list', 'bgtasks.kill', 'node_repl.js']);
  surfaces.set('gui-catalog-legacy', residentHostToolIds('worker')
    .filter(id => !GUI_EXCLUSIONS.has(id))
    .map(id => ({ name: id, def: getToolDef(id) ?? { parameters: {} } })));

  for (const [surface, entries] of surfaces) {
    if (!Array.isArray(entries) || entries.length === 0) {
      problems.push(`${surface}: projected catalog is empty`);
      continue;
    }
    for (const entry of entries) checkTool(surface, entry.name, entry.def?.parameters);
  }

  checkNamed(surfaces.get('scheduler') ?? [], 'scheduler', [
    'host.sessions.update',
    'host.sessions.review',
    'host.ask',
    'host.terminal.capture',
  ]);

  const update = (surfaces.get('scheduler') ?? []).find(entry => entry.name === 'host.sessions.update');
  const model = update?.def?.parameters?.properties?.model;
  if (!model) {
    problems.push('host.sessions.update: model property is missing');
  } else {
    const branches = model.anyOf ?? model.oneOf;
    if (!Array.isArray(branches) || branches.length !== 2) {
      problems.push('host.sessions.update: model must be a two-branch nullable union');
    } else {
      const types = branches.map(branch => branch?.type).sort();
      if (JSON.stringify(types) !== JSON.stringify(['null', 'object'])) {
        problems.push(`host.sessions.update: model branches must be typed object+null, got ${JSON.stringify(types)}`);
      }
    }
  }

  const capture = (surfaces.get('scheduler') ?? []).find(entry => entry.name === 'host.terminal.capture');
  if (!capture) {
    problems.push('scheduler: host.terminal.capture is missing');
  } else {
    const waitFor = capture.def?.parameters?.properties?.waitFor;
    if (!waitFor) {
      problems.push('host.terminal.capture: waitFor property is missing');
    } else {
      for (const keyword of ['anyOf', 'oneOf']) {
        const branches = waitFor[keyword];
        if (!Array.isArray(branches)) continue;
        branches.forEach((branch, index) => {
          if (!branch || typeof branch !== 'object' || branch.type !== 'object') {
            problems.push(`host.terminal.capture: waitFor.${keyword}[${index}] is not typed 'object'`);
          }
        });
      }
    }
  }

  if (checked === 0) problems.push('no host tool schemas were checked');
  if (problems.length > 0) {
    console.error(`host tool schema shape: ${problems.length} problem(s)`);
    for (const problem of problems) console.error(` - ${problem}`);
    process.exitCode = 1;
  } else {
    const surfaces = [...seenSurfaces].map(([name, count]) => `${name}=${count}`).join(', ');
    console.log(`host tool schema shape OK (${checked} schemas; ${surfaces})`);
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}
