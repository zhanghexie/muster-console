/** Check emitted local imports, including literal import() and require(), without executing app code. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = fs.readdirSync(path.join(root, 'src'), { recursive: true })
  .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file))
  .map(file => './src/' + file.split(path.sep).join('/'));

// A single synthetic entry avoids bundling the shared subgraph once per source file.
const { metafile: { inputs } } = await build({
  absWorkingDir: root,
  stdin: { contents: files.map(file => 'import ' + JSON.stringify(file)).join(';'), resolveDir: root },
  bundle: true, treeShaking: false, write: false, metafile: true, format: 'esm', platform: 'node',
  packages: 'external', external: ['*.css', '*.png', '*.webp', '*.svg', '*?raw', '*?url', '*?asset'],
  plugins: [{
    name: 'compiled-main-entries',
    setup(builder) {
      // launch.ts and demo/boot.ts require sibling bundles named by electron.vite.config.ts.
      builder.onResolve({ filter: /^\.\/(demo|workbench)\.js$/ }, ({ importer, path: specifier }) => {
        const from = path.relative(root, importer).split(path.sep).join('/');
        if (from !== 'src/main/launch.ts' && from !== 'src/main/demo/boot.ts') return;
        return { path: path.join(root, specifier === './demo.js' ? 'src/main/demo/boot.ts' : 'src/main/index.ts') };
      });
    }
  }]
});

// Tarjan's algorithm reports each strongly connected group once, including self-imports.
function cyclicGroups(graph) {
  const index = new Map(), low = new Map(), active = new Set(), stack = [], groups = [];
  function visit(file) {
    low.set(file, index.size);
    index.set(file, index.size);
    stack.push(file);
    active.add(file);
    for (const next of graph.get(file)) {
      if (!index.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file), low.get(next)));
      } else if (active.has(next)) {
        low.set(file, Math.min(low.get(file), index.get(next)));
      }
    }
    if (low.get(file) !== index.get(file)) return;
    const group = [];
    do {
      const member = stack.pop();
      active.delete(member);
      group.push(member);
    } while (group.at(-1) !== file);
    if (group.length > 1 || graph.get(file).includes(file)) groups.push(group.sort());
  }
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return groups;
}

assert.deepEqual(cyclicGroups(new Map([
  ['entry', ['a', 'b']], ['a', ['b']], ['b', ['a', 'c']], ['c', ['b']], ['self', ['self']]
])), [['a', 'b', 'c'], ['self']]);

const graph = new Map(Object.entries(inputs).map(([file, input]) =>
  [file, input.imports.filter(edge => !edge.external).map(edge => edge.path)]));
for (const file of files) assert.ok(graph.has(file.slice(2)), 'Missing source in dependency graph: ' + file);
const groups = cyclicGroups(graph);
for (const group of groups) {
  console.error('Circular imports (' + group.length + '):');
  for (const file of group) console.error('  ' + file + ' -> ' + graph.get(file).filter(next => group.includes(next)).join(', '));
}
assert.equal(groups.length, 0, 'Break the circular runtime imports listed above');
console.log('source-cycles: ' + files.length + ' source files, no circular runtime imports');
