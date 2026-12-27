import fs from 'node:fs';
import { transformSync } from 'esbuild';
import { createSharedCompiler } from './shared-compile.mjs';

function transform(source, file, format) {
  return transformSync(source, {
    loader: 'ts', format, platform: 'node', target: 'es2022', sourcefile: file,
    supported: { 'dynamic-import': format === 'esm' }
  }).code;
}

// For large behavior fixtures, reuse the same module graph and package shims
// as createSharedCompiler. Only the per-file TypeScript transform differs.
export function createEsbuildCompiler(root, tmpDir) {
  return createSharedCompiler(root, tmpDir, (source, file) => transform(source, file, 'esm'));
}

// Keep each real module in Node's require cache. Fixtures replace selected
// dependencies at load time, including those reached through import().
export function compileFixtureTs(mod, file) {
  mod._compile(transform(fs.readFileSync(file, 'utf8'), file, 'cjs'), file);
}
