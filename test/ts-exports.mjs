/** collectExports expands `export *` (cycle-safe) and keeps real export kinds for stub generation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectExports } from './helpers/ts-exports.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-exports-'));
const write = (name, text) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
/** name → kind, so assertions read as the stub generator sees the module. */
const kinds = (file) => Object.fromEntries(collectExports(file).map(({ name, kind }) => [name, kind]));
try {
  write('base.ts', [
    'export function fn() {}',
    'export class Cls {}',
    'export const arrow = () => 1;',
    'export const value = 42;',
    'export { arrow as alias };'
  ].join('\n'));
  assert.deepEqual(kinds(path.join(dir, 'base.ts')), {
    fn: 'function', Cls: 'class', arrow: 'function', value: 'value', alias: 'function'
  }, 'direct declarations and local re-exports keep their kinds');

  write('barrel.ts', [
    "export * from './base';",
    "export * as namespace from './base';",
    "export { arrow as renamed } from './base';"
  ].join('\n'));
  const barrel = kinds(path.join(dir, 'barrel.ts'));
  assert.deepEqual(barrel, {
    fn: 'function', Cls: 'class', arrow: 'function', value: 'value', alias: 'function',
    namespace: 'binding', renamed: 'binding'
  }, 'star re-exports arrive with their kinds; namespace/named re-exports stay bindings');

  write('type-star.ts', "export type * from './base';\n");
  assert.deepEqual(kinds(path.join(dir, 'type-star.ts')), {}, 'type-only star re-exports are erased');

  write('cycle-a.ts', "export * from './cycle-b';\nexport function fromA() {}\n");
  write('cycle-b.ts', "export * from './cycle-a';\nexport function fromB() {}\n");
  assert.deepEqual(kinds(path.join(dir, 'cycle-a.ts')), { fromB: 'function', fromA: 'function' },
    'star cycles terminate and still expose both modules');

  write('leaf.ts', 'export function leafFn() {}\n');
  write('left.ts', "export * from './leaf';\nexport function leftFn() {}\n");
  write('right.ts', "export * from './leaf';\nexport function rightFn() {}\n");
  write('diamond.ts', "export * from './left';\nexport * from './right';\n");
  assert.deepEqual(kinds(path.join(dir, 'diamond.ts')), {
    leafFn: 'function', leftFn: 'function', rightFn: 'function'
  }, 'a shared dependency is expanded through every branch, not only the first');

  write('missing.ts', "export * from './nope';\n");
  assert.throws(() => collectExports(path.join(dir, 'missing.ts')), /cannot resolve '\.\/nope'/,
    'unresolvable star re-exports fail loudly instead of silently dropping exports');
  console.log('ts-exports: star expansion, cycles, diamonds and type-only stars covered');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
