#!/usr/bin/env node
/**
 * Regression guard for host tool *root* schema shape.
 *
 * Strict model providers (e.g. opencode-go / grok) reject a tool whose parameter
 * schema root is a union with a non-object branch:
 *   [invalid_client_tool_schema] host_sessions_update: tool parameter root must be
 *   an object type (root schema is an anyOf/oneOf union with a non-object branch)
 *
 * Contract for every schema actually sent to a model:
 *   - root `type: 'object'`
 *   - no root `oneOf` / `allOf` / `anyOf`
 *   - no union branch that is `{type:'null'}` or a scalar
 * "At least one field" style constraints live in the description and the
 * executor, so strict providers only ever see a plain object header.
 *
 * Legacy/internal catalog definitions may keep server-side assertion unions;
 * they are not the model surface, but any union branch that remains must still
 * be explicitly object-typed.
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

function checkTool(surface, name, parameters, { modelSurface }) {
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
  if (modelSurface) {
    for (const keyword of ['oneOf', 'allOf', 'anyOf']) {
      if (parameters[keyword] !== undefined) problems.push(`${at}: model-facing root has '${keyword}'`);
    }
    return;
  }
  for (const keyword of ['oneOf', 'allOf', 'anyOf']) {
    const branches = parameters[keyword];
    if (branches === undefined) continue;
    if (!Array.isArray(branches) || branches.length === 0) {
      problems.push(`${at}: root ${keyword} is not a non-empty array`);
      continue;
    }
    branches.forEach((branch, index) => {
      if (!branch || typeof branch !== 'object' || branch.type !== 'object') {
        problems.push(`${at}: root ${keyword}[${index}] is not typed 'object'`);
      }
    });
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

  const LEGACY_SURFACES = new Set(['gui-catalog-legacy']);
  for (const [surface, entries] of surfaces) {
    if (!Array.isArray(entries) || entries.length === 0) {
      problems.push(`${surface}: projected catalog is empty`);
      continue;
    }
    const modelSurface = !LEGACY_SURFACES.has(surface);
    for (const entry of entries) checkTool(surface, entry.name, entry.def?.parameters, { modelSurface });
  }

  checkNamed(surfaces.get('scheduler') ?? [], 'scheduler', [
    'host.sessions.update',
    'host.sessions.review',
    'host.ask',
    'host.terminal.capture',
  ]);

  const update = (surfaces.get('scheduler') ?? []).find(entry => entry.name === 'host.sessions.update');
  const updateProperties = update?.def?.parameters?.properties;
  const model = updateProperties?.model;
  if (!model) {
    problems.push('host.sessions.update: model property is missing');
  } else {
    if (model.type !== 'object') problems.push(`host.sessions.update: model must be an object, got ${JSON.stringify(model.type)}`);
    for (const keyword of ['anyOf', 'oneOf', 'type']) {
      if (keyword === 'type') continue;
      if (model[keyword] !== undefined) problems.push(`host.sessions.update: model must not use ${keyword}`);
    }
  }
  if (updateProperties?.clearModel?.type !== 'boolean') {
    problems.push('host.sessions.update: clearModel boolean is missing');
  }
  const workerUpdate = (surfaces.get('worker-gui') ?? []).find(entry => entry.name === 'host.sessions.update');
  for (const field of ['model', 'clearModel']) {
    if (workerUpdate?.def?.parameters?.properties?.[field] !== undefined) {
      problems.push(`worker-gui: host.sessions.update must not expose ${field}`);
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
